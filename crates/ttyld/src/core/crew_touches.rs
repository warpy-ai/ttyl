//! Session touches (#564): the files and branches each session worked on,
//! read off its tool steps, so the Crew can ask "who has touched this file"
//! or "what did this session change". Written only while `factory::crew_on`,
//! like the event log, and kept for the same 30 days.
//!
//! What counts: a file is the path of an `Edit`, `Write`, `MultiEdit` or
//! `NotebookEdit` step (or any step an ACP agent calls `edit`); a branch is
//! one a `git checkout/switch -b`, `git branch`, `git worktree add -b` or
//! `git push` command names. Reads and searches don't count. This reads
//! the step's line, so it is a good guess, not a record of the disk.
//!
//! Clash warnings (#585, gap 5): the first time a session touches a file,
//! [`warn_clash`] checks whether another still-active session touched it
//! recently too — another lane of the same mate, or another mate
//! entirely — and, if so, logs a `lane_clash` event for each mate's own
//! feed (core/crew_feed.rs), before the two collide on a push or a PR.
//! Both recency and the other session's own state matter: a done session
//! parked long ago can still have a touch row inside the window.

use rusqlite::{params, Connection, OptionalExtension};
use ttyl_api::api::{SessionState, SessionTouch, SessionTouches, ToolKind};

use super::{crew_events, factory, now_ms, truncate, Core, Result};

/// A clash is only worth flagging while the other side's touch is this
/// recent; an older one is probably already merged or abandoned.
const CLASH_WINDOW_MS: i64 = 6 * 3_600_000;

/// Most touches kept for one session; further new ones are dropped.
const MAX_PER_SESSION: i64 = 200;
const MAX_NAME: usize = 300;
/// Longest page one read returns.
const MAX_PAGE: u32 = 500;

const EDIT_TOOLS: [&str; 4] = ["Edit", "Write", "MultiEdit", "NotebookEdit"];

/// What a tool step touched: `("file", path)` and `("branch", name)`. An
/// edit step's `input` carries its exact path(s) (one per line) when its
/// agent gave them — an ACP `locations[].path`, or a Claude Code edit
/// tool's own path field — which beats parsing `text`, the step's display
/// line: that is clipped to 200 characters and, for ACP, is the agent's
/// free-form title.
pub(super) fn touches_of(
    text: &str,
    input: Option<&str>,
    tool_kind: Option<ToolKind>,
) -> Vec<(&'static str, String)> {
    let mut out = Vec::new();
    let line = text.trim();
    let (head, rest) = line.split_once(' ').unwrap_or((line, ""));
    let rest = rest.trim();
    if EDIT_TOOLS.contains(&head) || tool_kind == Some(ToolKind::Edit) {
        match input.map(str::trim).filter(|s| !s.is_empty()) {
            Some(paths) => {
                for p in paths
                    .lines()
                    .map(str::trim)
                    .filter(|s| !s.is_empty() && !s.ends_with('…'))
                {
                    out.push(("file", truncate(p, MAX_NAME)));
                }
            }
            None if !rest.is_empty() => out.push(("file", truncate(rest, MAX_NAME))),
            None => {}
        }
    }
    if let Some(cmd) = input {
        for b in branches_in(cmd) {
            out.push(("branch", b));
        }
    }
    out
}

fn is_branch(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 200
        && !s.starts_with(['-', '/', '.'])
        && !s.contains("..")
        && s.chars()
            .all(|c| c.is_ascii_alphanumeric() || "._/-".contains(c))
}

/// Branch names the git commands in `cmd` create, switch to or push.
fn branches_in(cmd: &str) -> Vec<String> {
    let mut out = Vec::new();
    for part in cmd.split(['\n', ';', '&', '|']) {
        let words: Vec<&str> = part
            .split_whitespace()
            .map(|w| w.trim_matches(['\'', '"']))
            .collect();
        let Some(g) = words.iter().position(|w| *w == "git") else {
            continue;
        };
        let args = &words[g + 1..];
        // Skip `-C dir` and `-c k=v` before the subcommand.
        let mut i = 0;
        while i < args.len() && args[i].starts_with('-') {
            i += if matches!(args[i], "-C" | "-c") { 2 } else { 1 };
        }
        let Some(sub) = args.get(i) else { continue };
        let rest = &args[i + 1..];
        let after_flag = |flags: &[&str]| {
            rest.iter()
                .position(|w| flags.contains(w))
                .and_then(|p| rest.get(p + 1))
                .copied()
        };
        let found = match *sub {
            "checkout" | "switch" => after_flag(&["-b", "-B", "-c", "-C"]),
            "worktree" if rest.first() == Some(&"add") => after_flag(&["-b", "-B"]),
            "branch" => {
                let plain = rest.iter().all(|w| {
                    !w.starts_with('-') || ["-f", "-c", "-C", "--track", "--no-track"].contains(w)
                });
                rest.iter()
                    .find(|w| !w.starts_with('-'))
                    .filter(|_| plain)
                    .copied()
            }
            "push" => {
                // `push [flags] <remote> <branch|src:dst>`: the last word.
                let deleting = rest.iter().any(|w| *w == "--delete" || *w == "-d");
                let plain: Vec<&&str> = rest.iter().filter(|w| !w.starts_with('-')).collect();
                if plain.len() >= 2 && !deleting {
                    plain.last().map(|w| **w)
                } else {
                    None
                }
            }
            _ => None,
        };
        if let Some(name) = found {
            let name = name.rsplit(':').next().unwrap_or(name);
            if is_branch(name) && name != "HEAD" && !out.iter().any(|o| o == name) {
                out.push(name.to_owned());
            }
        }
    }
    out
}

/// Notes that `session` of `mate_id` touched `items`, in the workspace the
/// mate works in, when Crew is on there.
pub(super) fn record(db: &Connection, mate_id: &str, items: &[(&'static str, String)]) {
    if items.is_empty() {
        return;
    }
    let Ok((n, session)) = db.query_row(
        "SELECT workspace, session_id FROM mates WHERE id = ?1",
        [mate_id],
        |r| Ok((r.get::<_, u32>(0)?, r.get::<_, Option<String>>(1)?)),
    ) else {
        return;
    };
    let Some(session) = session.filter(|s| !s.is_empty()) else {
        return;
    };
    if !factory::crew_on(db, n) {
        return;
    }
    let now = now_ms();
    for (kind, name) in items {
        let bumped = db
            .execute(
                "UPDATE session_touches SET n = n + 1, last_at = ?4
                 WHERE session_id = ?1 AND kind = ?2 AND name = ?3",
                params![session, kind, name, now],
            )
            .unwrap_or(0);
        if bumped > 0 {
            continue;
        }
        let inserted = db
            .execute(
                "INSERT INTO session_touches
                   (workspace, session_id, mate_id, kind, name, first_at, last_at, n)
                 SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?6, 1
                 WHERE (SELECT COUNT(*) FROM session_touches WHERE session_id = ?2) < ?7",
                params![n, session, mate_id, kind, name, now, MAX_PER_SESSION],
            )
            .unwrap_or(0);
        if inserted > 0 && *kind == "file" {
            warn_clash(db, n, mate_id, &session, name, now);
        }
    }
}

/// The first time `session` touches `file`, flags it to both mates' feeds
/// when another still-active session touched it recently too (within
/// [`CLASH_WINDOW_MS`]): one of the mate's own other lanes, or another
/// mate altogether. A session long done, even if its touch row is still
/// inside the window, is past colliding with anyone.
fn warn_clash(db: &Connection, n: u32, mate_id: &str, session: &str, file: &str, now: i64) {
    let found: Option<(String, String)> = db
        .query_row(
            "SELECT st.session_id, st.mate_id FROM session_touches st
             JOIN sessions s ON s.id = st.session_id
             WHERE st.workspace = ?1 AND st.kind = 'file' AND st.name = ?2
               AND st.session_id != ?3 AND st.last_at > ?4 AND s.state = ?5
             ORDER BY st.last_at DESC LIMIT 1",
            params![
                n,
                file,
                session,
                now - CLASH_WINDOW_MS,
                SessionState::Active.as_str()
            ],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .unwrap_or(None);
    let Some((_, other_mate)) = found else {
        return;
    };
    let name_of = |id: &str| -> String {
        db.query_row("SELECT name FROM mates WHERE id = ?1", [id], |r| r.get(0))
            .optional()
            .ok()
            .flatten()
            .unwrap_or_else(|| id.to_owned())
    };
    if other_mate == mate_id {
        crew_events::record(
            db,
            n,
            "lane_clash",
            Some(mate_id),
            None,
            &format!("two of your lanes both touch {file}"),
        );
        return;
    }
    let acting_name = name_of(mate_id);
    let other_name = name_of(&other_mate);
    crew_events::record(
        db,
        n,
        "lane_clash",
        Some(mate_id),
        None,
        &format!("{other_name}'s lane also touches {file}"),
    );
    crew_events::record(
        db,
        n,
        "lane_clash",
        Some(&other_mate),
        None,
        &format!("{acting_name}'s lane also touches {file}"),
    );
}

/// Drops touches older than retention in workspace `n`.
pub(super) fn prune(db: &Connection, n: u32, now: i64) {
    let _ = db.execute(
        "DELETE FROM session_touches WHERE workspace = ?1 AND last_at < ?2",
        params![n, now - crew_events::KEEP_MS],
    );
}

/// Filters of [`Core::session_touches`]; each given one narrows the result.
#[derive(Debug, Default, Clone)]
pub struct TouchFilter {
    pub session: Option<String>,
    pub mate: Option<String>,
    /// `file` or `branch`.
    pub kind: Option<String>,
    /// A branch name or file path; a file also matches by its name alone.
    pub name: Option<String>,
}

impl Core {
    /// What sessions of workspace `n` touched, most recent first.
    pub fn session_touches(
        &self,
        n: u32,
        filter: &TouchFilter,
        limit: u32,
    ) -> Result<SessionTouches> {
        let inner = self.lock();
        let name = filter.name.as_deref().map(|s| s.trim().to_owned());
        let suffix = name.as_deref().map(|s| format!("%/{}", like_escape(s)));
        let touches = inner
            .db
            .prepare(
                "SELECT session_id, mate_id, kind, name, first_at, last_at, n
                 FROM session_touches
                 WHERE workspace = ?1
                   AND (?2 IS NULL OR session_id = ?2)
                   AND (?3 IS NULL OR mate_id = ?3)
                   AND (?4 IS NULL OR kind = ?4)
                   AND (?5 IS NULL OR name = ?5 OR (kind = 'file' AND name LIKE ?6 ESCAPE '\\'))
                 ORDER BY last_at DESC, rowid DESC LIMIT ?7",
            )?
            .query_map(
                params![
                    n,
                    filter.session,
                    filter.mate,
                    filter.kind,
                    name,
                    suffix,
                    i64::from(limit.clamp(1, MAX_PAGE))
                ],
                |r| {
                    Ok(SessionTouch {
                        session: r.get(0)?,
                        mate_id: r.get(1)?,
                        kind: r.get(2)?,
                        name: r.get(3)?,
                        first_at: r.get(4)?,
                        last_at: r.get(5)?,
                        count: r.get(6)?,
                    })
                },
            )?
            .collect::<rusqlite::Result<_>>()?;
        Ok(SessionTouches {
            workspace: n,
            touches,
        })
    }
}

fn like_escape(s: &str) -> String {
    s.replace('\\', "\\\\")
        .replace('%', "\\%")
        .replace('_', "\\_")
}
