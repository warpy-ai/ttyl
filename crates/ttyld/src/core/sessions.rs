//! Sessions: each piece of a mate's work, saved so it can be listed and
//! later cleared and resumed (docs/PROJECTS.md, "Session"). A mate works in
//! one current session, `mates.session_id`, and every message carries the
//! session it was said in. Clearing the mate sets its session aside as
//! `waiting` and starts a new one; resuming brings a waiting one back
//! ([`Core::switch_session`]). Runs group the sessions of one chain of
//! handoffs. A run's id is the `run` its handoffs and messages carry.

use super::*;
use ttyl_api::api::{ImportedFrom, ResumeHistoryReason, ResumeOutlook, SessionState, SessionView};

/// A new session's title until the owner's first chat message names it.
const NEW_TITLE: &str = "New session";
/// A migrated session's title when its mate never got an owner message.
pub(super) const UNTITLED: &str = "Untitled";
const MAX_TITLE: usize = 60;
const MAX_LAST_MESSAGE: usize = 120;
/// How long [`Core::switch_due`] waits for a mate's worker to finish
/// starting before it leaves the switch to the next tick.
const START_WAIT: std::time::Duration = std::time::Duration::from_secs(10);

/// A title from what the owner said: one line, at most 60 characters.
pub(super) fn title_of(text: &str) -> Option<String> {
    let line = text.split_whitespace().collect::<Vec<_>>().join(" ");
    (!line.is_empty()).then(|| truncate(&line, MAX_TITLE))
}

/// The columns [`row_to_session`] reads, in its order. An imported
/// session's `imports` row says where it came from. The history and
/// original-conversation checks match [`backlog::imported`].
pub(super) const SELECT_SESSIONS: &str =
    "SELECT s.id, s.title, s.state, s.agent, s.mate_id, s.run_id, s.updated_at,
            (SELECT m.text FROM messages m
             WHERE m.session_id = s.id AND m.kind NOT IN ('system', 'wrap_up', 'memory_pass')
             ORDER BY m.seq DESC LIMIT 1),
            s.outcome, s.workspace, i.agent, i.folder, i.last_active, i.gone,
            i.history != 'pending', s.agent = i.agent AND s.native_id IS i.native_id
     FROM sessions s LEFT JOIN imports i ON i.session_id = s.id";

pub(super) fn row_to_session(r: &rusqlite::Row<'_>) -> rusqlite::Result<SessionView> {
    let imported = match r.get::<_, Option<String>>(10)? {
        Some(agent) => {
            let gone: bool = r.get(13)?;
            let kept: bool = r.get(14)?;
            let untouched: bool = r.get(15)?;
            let reason = if gone {
                Some(ResumeHistoryReason::FolderGone)
            } else if !kept {
                Some(ResumeHistoryReason::HistoryPending)
            } else if !untouched {
                Some(ResumeHistoryReason::CarriedOn)
            } else {
                None
            };
            Some(ImportedFrom {
                agent,
                folder: r.get(11)?,
                last_active: r.get(12)?,
                gone,
                kept,
                untouched,
                resume: reason.map_or(ResumeOutlook::Native, |why| ResumeOutlook::History { why }),
            })
        }
        None => None,
    };
    Ok(SessionView {
        id: r.get(0)?,
        title: r.get(1)?,
        state: SessionState::parse(&r.get::<_, String>(2)?),
        agent: r.get(3)?,
        mate_id: r.get(4)?,
        run_id: r.get(5)?,
        updated_at: r.get(6)?,
        last_message: r
            .get::<_, Option<String>>(7)?
            .map(|t| truncate(&t, MAX_LAST_MESSAGE)),
        outcome: r.get(8)?,
        workspace: r.get(9)?,
        imported,
    })
}

/// The file in the worker's SDK folder that holds the agent's own id for
/// the conversation it resumes after a restart: Claude's session
/// (channel/src/sdk.ts), Codex's thread (codex.ts) or an ACP agent's
/// session (acp.ts).
pub(super) fn resume_file(agent: &str) -> String {
    match agent {
        "claude" => "session".into(),
        "codex" => "codex-thread".into(),
        acp => format!("acp-{acp}-session"),
    }
}

/// What a new session is for.
pub(super) enum Start<'a> {
    /// The caller makes it the mate's current one; the owner's first chat
    /// message there names it.
    Current,
    /// A handoff's run and task: the mate's session in that run, titled
    /// from the task. It waits for the mate to switch to it.
    Run(&'a str, &'a str),
    /// Work the router gave the mate (core/router.rs), titled from it. It
    /// waits for the mate to clear into it.
    Waiting(&'a str),
}

/// A new session of the mate's in `workspace`.
pub(super) fn start(
    db: &Connection,
    mate: &Record,
    workspace: u32,
    at: i64,
    of: Start,
) -> rusqlite::Result<String> {
    let id = new_id("se");
    let titled = |text: &str| title_of(text).unwrap_or_else(|| UNTITLED.into());
    let (run_id, title, state) = match of {
        Start::Current => (None, NEW_TITLE.to_owned(), SessionState::Active),
        Start::Run(run, task) => (Some(run), titled(task), SessionState::Waiting),
        Start::Waiting(title) => (None, titled(title), SessionState::Waiting),
    };
    db.execute(
        "INSERT INTO sessions (id, workspace, mate_id, run_id, title, state, agent, created_at,
                               updated_at, left_seq)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8, ?9)",
        params![
            id,
            workspace,
            mate.id,
            run_id,
            title,
            state.as_str(),
            crate::agents::agent_of(mate.model.as_deref()).id,
            at,
            // One that waits for the mate shows in its box once it moves in.
            (state == SessionState::Waiting).then_some(0)
        ],
    )?;
    Ok(id)
}

/// The session a handoff in `run`, whose work is in `workspace`, lands in
/// for the receiving mate: its session in the run; else its current
/// session when nobody has asked it anything yet (only ttyld's notes and
/// the mate's answers to them), it is in no run, and it is where the new
/// one would start, which joins the run; else a new one in the run
/// (docs/PROJECTS-PHASE-2.md, "2.3 Handoff on sessions and runs"). A new
/// one starts in `workspace` when the mate is in its roster, a global mate
/// invited there, and otherwise in the mate's own.
pub(super) fn of_run(
    db: &Connection,
    mate: &Record,
    run: &str,
    workspace: u32,
    task: &str,
    at: i64,
) -> rusqlite::Result<String> {
    let found: Option<String> = db
        .query_row(
            "SELECT id FROM sessions WHERE mate_id = ?1 AND run_id = ?2",
            params![mate.id, run],
            |r| r.get(0),
        )
        .optional()?;
    if let Some(id) = found {
        return Ok(id);
    }
    let workspace = mate.starts_in(workspace);
    let unused: Option<String> = db
        .query_row(
            "UPDATE sessions SET run_id = ?2, title = ?3
             WHERE id = (SELECT session_id FROM mates WHERE id = ?1) AND run_id IS NULL
               AND workspace = ?4
               AND NOT EXISTS (SELECT 1 FROM messages m
                               WHERE m.session_id = sessions.id AND m.role = 'user'
                                 AND m.kind NOT IN ('system', 'memory_pass'))
             RETURNING id",
            params![
                mate.id,
                run,
                title_of(task).as_deref().unwrap_or(UNTITLED),
                workspace
            ],
            |r| r.get(0),
        )
        .optional()?;
    match unused {
        Some(id) => Ok(id),
        None => start(db, mate, workspace, at, Start::Run(run, task)),
    }
}

/// The sender of a handoff: its current session joins the run when it is in
/// none and the mate has no other session there, and waits. It stays the
/// mate's current session. With `keep` the sender goes on working there.
pub(super) fn hand_over(
    db: &Connection,
    mate_id: &str,
    run: &str,
    keep: bool,
) -> rusqlite::Result<()> {
    db.execute(
        "UPDATE sessions SET state = CASE WHEN ?4 THEN state ELSE ?3 END,
                run_id = CASE WHEN run_id IS NULL AND NOT EXISTS
                                   (SELECT 1 FROM sessions s WHERE s.mate_id = ?1 AND s.run_id = ?2)
                              THEN ?2 ELSE run_id END
         WHERE id = (SELECT session_id FROM mates WHERE id = ?1)",
        params![mate_id, run, SessionState::Waiting.as_str(), keep],
    )?;
    Ok(())
}

/// The workspace a run's work is in: the one its first handoff came from.
pub(super) fn run_workspace(db: &Connection, run: &str) -> rusqlite::Result<Option<u32>> {
    db.query_row("SELECT workspace FROM runs WHERE id = ?1", [run], |r| {
        r.get(0)
    })
    .optional()
}

/// The workspace of the mate's current session, or the mate's own when it
/// has none. `None` when there is no such mate.
pub(super) fn workspace_of(db: &Connection, mate_id: &str) -> rusqlite::Result<Option<u32>> {
    db.query_row(
        "SELECT COALESCE(s.workspace, m.workspace) FROM mates m
         LEFT JOIN sessions s ON s.id = m.session_id WHERE m.id = ?1",
        [mate_id],
        |r| r.get(0),
    )
    .optional()
}

/// The workspace the mate runs in: its current session's, which decides
/// its folders, variables, worktrees, context and project memory
/// (docs/PROJECTS-PHASE-3.md, 3.2). That is the mate's own workspace
/// unless it went back to a session from before a move.
pub(super) fn runs_in(db: &Connection, rec: &Record) -> u32 {
    workspace_of(db, &rec.id)
        .ok()
        .flatten()
        .unwrap_or(rec.workspace)
}

/// A message just went into the mate's current session.
pub(super) fn touch(db: &Connection, mate_id: &str, at: i64) -> rusqlite::Result<()> {
    db.execute(
        "UPDATE sessions SET updated_at = ?2
         WHERE id = (SELECT session_id FROM mates WHERE id = ?1)",
        params![mate_id, at],
    )?;
    Ok(())
}

/// A handoff that starts a run gives the run its row: the sender's
/// workspace, titled from the task.
pub(super) fn note_run(
    db: &Connection,
    run: &str,
    workspace: u32,
    task: &str,
    at: i64,
) -> rusqlite::Result<()> {
    db.execute(
        "INSERT OR IGNORE INTO runs (id, workspace, title, state, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5)",
        params![
            run,
            workspace,
            title_of(task).as_deref().unwrap_or(UNTITLED),
            SessionState::Active.as_str(),
            at
        ],
    )?;
    Ok(())
}

/// Where a switch takes the mate.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) enum To {
    /// One of its sessions.
    Session(String),
    /// A new session in this workspace: its own, or one whose roster it is
    /// in. When it has left that roster by the time the session starts,
    /// the session starts in its own workspace.
    New(u32),
}

/// What follows a mate into its current session.
pub(super) enum Follow {
    /// Open or closed: `active` or `done`.
    State(SessionState),
    /// The agent its model runs on.
    Agent(&'static str),
    Workspace(u32),
}

impl Core {
    /// Wraps up the mate's current session (core/wrap_up.rs), then sets it
    /// aside as `waiting`, with the agent's own id for it, and moves the
    /// mate to session `to`, or with `None` to a new one in its own
    /// workspace. The worker restarts. On the same agent, in the same
    /// folder, it resumes `to`'s own conversation; otherwise it gets `to`'s
    /// last messages, and the switch-agent brief when `to` ran on another
    /// agent. Returns the mate's current session: the one it moved to, or
    /// while it wraps up, the one it is leaving.
    pub fn switch_session(&self, mate_id: &str, to: Option<&str>) -> Result<SessionView> {
        match to {
            Some(to) => self.switch(mate_id, To::Session(to.into())),
            None => self.clear(mate_id, None),
        }
    }

    /// Clears the mate into a new session in `workspace`: its own (the
    /// default), or one whose roster it is in (`POST /v1/mates/{id}/clear`).
    pub fn clear(&self, mate_id: &str, workspace: Option<u32>) -> Result<SessionView> {
        let n = {
            let inner = self.lock();
            let l = open_live(&inner, mate_id)?;
            let n = workspace.unwrap_or(l.rec.workspace);
            workspaces::check_n(n)?;
            if !l.rec.in_roster(n) {
                return Err(CoreError::Conflict(format!(
                    "{} isn't in {}'s roster: invite it there first",
                    l.label(),
                    workspaces::title(&inner.db, n)
                )));
            }
            n
        };
        self.switch(mate_id, To::New(n))
    }

    fn switch(&self, mate_id: &str, to: To) -> Result<SessionView> {
        {
            let inner = self.lock();
            open_live(&inner, mate_id)?;
            if super::captain_coding::is_coder(&inner.db, mate_id) {
                return Err(CoreError::Conflict(
                    "the Captain keeps its coding session in this workspace".into(),
                ));
            }
        }
        if let To::Session(to) = &to {
            let inner = self.lock();
            let row: Option<(Option<String>, bool)> = inner
                .db
                .query_row(
                    "SELECT mate_id, id IS (SELECT session_id FROM mates WHERE id = ?2)
                     FROM sessions WHERE id = ?1",
                    params![to, mate_id],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()?;
            match row {
                Some((Some(m), current)) if m == mate_id => {
                    if current {
                        return Err(CoreError::Conflict(
                            "that is already its current session".into(),
                        ));
                    }
                }
                _ => {
                    return Err(CoreError::NotFound(format!(
                        "`{mate_id}` has no session `{to}`"
                    )))
                }
            }
        }
        self.wrap_up(mate_id, wrap_up::After::Switch(to))?;
        let inner = self.lock();
        let current = inner.db.query_row(
            &format!("{SELECT_SESSIONS} WHERE s.id = (SELECT session_id FROM mates WHERE id = ?1)"),
            [mate_id],
            row_to_session,
        )?;
        Ok(current)
    }

    /// [`Core::switch_session`] while the worker is stopped: steps 1 to 3
    /// of docs/PROJECTS-PHASE-2.md, "The data shape". `spec` is where the
    /// stopped worker ran; it becomes where the next one runs, the
    /// workspace of the session it moves to. `quiet` says whether an
    /// imported session's own transcript can be continued
    /// ([`Core::transcript_quiet`], looked at before the lock). A session
    /// that stopped being the mate's since the switch was decided (an undo
    /// or a reassign while it wrapped up, core/routes.rs) leaves the mate
    /// where it is, resuming its own conversation.
    pub(super) fn swap(
        &self,
        inner: &mut Inner,
        mate_id: &str,
        to: &To,
        quiet: bool,
        spec: &mut crate::engine::LaunchSpec,
    ) -> Result<Context> {
        if let To::Session(s) = to {
            if !holds(&inner.db, mate_id, s)? {
                return Ok(Context::Native);
            }
        }
        let rec = open_live(inner, mate_id)?.rec.clone();
        let agent = crate::agents::agent_of(rec.model.as_deref()).id;
        let file = spec.sdk_home.join(resume_file(agent));
        let native = std::fs::read_to_string(&file)
            .ok()
            .map(|s| s.trim().to_owned())
            .filter(|s| !s.is_empty());
        let cwd = spec.cwd.display().to_string();
        let now = now_ms();
        let tx = inner.db.unchecked_transaction()?;
        let saved: String = tx.query_row(
            "UPDATE sessions SET state = ?2, agent = ?3, native_id = ?4, cwd = ?5
             WHERE id = (SELECT session_id FROM mates WHERE id = ?1)
             RETURNING id",
            params![mate_id, SessionState::Waiting.as_str(), agent, native, cwd],
            |r| r.get(0),
        )?;
        // Where the box left it: what lands in it from here on waits for
        // the mate to come back, and shows then (see `arrived` below).
        tx.execute(
            "UPDATE sessions SET left_seq = ?2 WHERE id = ?1",
            params![saved, inner.seq],
        )?;
        let next = match to {
            To::New(n) => start(&tx, &rec, rec.starts_in(*n), now, Start::Current)?,
            To::Session(to) => to.clone(),
        };
        let workspace: u32 = tx.query_row(
            "SELECT workspace FROM sessions WHERE id = ?1",
            [&next],
            |r| r.get(0),
        )?;
        let launch = self.launch_in(inner, &rec, workspace, Some(&next))?;
        let context = match to {
            To::New(_) => Context::Native,
            To::Session(to) => {
                let (was_on, id, ran_in, ran_by): (
                    String,
                    Option<String>,
                    Option<String>,
                    Option<String>,
                ) = tx.query_row(
                    "SELECT agent, native_id, cwd, ran_by FROM sessions WHERE id = ?1",
                    [to],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
                )?;
                // The conversation an import found, until a mate carries
                // it on in one of its own.
                let outside = super::backlog::imported(&tx, to)?.filter(|i| i.untouched);
                tx.execute(
                    "UPDATE sessions SET state = ?2, agent = ?3, ran_by = NULL WHERE id = ?1",
                    params![to, SessionState::Active.as_str(), agent],
                )?;
                // The mate the owner took the session from, whose worker
                // last held its conversation.
                let other = match ran_by.filter(|m| m != mate_id) {
                    Some(m) => Some(holder(&tx, &m)?),
                    None => None,
                };
                let reachable = other.as_ref().is_none_or(|o| {
                    shares_history(agent, &self.cfg.profiles_dir, &o.profile, &rec.profile)
                });
                let label = super::backlog::agent_label;
                match (outside, id) {
                    // It resumes where the owner left it, or gets its
                    // history and where its folder stands.
                    (Some(i), _) => {
                        let shares = shares_history(
                            agent,
                            &self.cfg.profiles_dir,
                            &rec.profile,
                            &rec.profile,
                        );
                        if i.resumes(agent, &launch.cwd, shares, quiet) {
                            std::fs::create_dir_all(&spec.sdk_home)?;
                            std::fs::write(&file, &i.native_id)?;
                            Context::Native
                        } else {
                            Context::Replay {
                                brief: Some(super::switch::imported_brief(
                                    &label(&i.agent),
                                    &i.folder,
                                    i.kept,
                                    &launch,
                                )),
                            }
                        }
                    }
                    (None, Some(id))
                        if was_on == agent
                            && ran_in == Some(launch.cwd.display().to_string())
                            && reachable =>
                    {
                        std::fs::create_dir_all(&spec.sdk_home)?;
                        std::fs::write(&file, &id)?;
                        Context::Native
                    }
                    _ if was_on != agent => {
                        let by = other.as_ref().map(|o| o.label.as_str());
                        let ran = other.as_ref().map_or(mate_id, |o| o.id.as_str());
                        Context::Replay {
                            brief: Some(super::switch::brief(
                                &label(&was_on),
                                &label(agent),
                                by,
                                &self.cfg.data_dir.join("mates").join(ran).join("sdk"),
                                &launch,
                                &Self::prs_of(inner, ran),
                            )),
                        }
                    }
                    _ => Context::Replay { brief: None },
                }
            }
        };
        if matches!(context, Context::Replay { .. }) || matches!(to, To::New(_)) {
            match std::fs::remove_file(&file) {
                Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e.into()),
                _ => {}
            }
        }
        tx.execute(
            "UPDATE mates SET session_id = ?2 WHERE id = ?1",
            params![mate_id, next],
        )?;
        let arrived = arrive(&tx, &mut inner.seq, mate_id, &next)?;
        // What the owner sent that the old session never got (some of it
        // while the mate wrapped up) goes to the new one, after everything
        // said there. Messages tied to a session stay where they are: one
        // waiting for another session, a handoff, a message about an
        // artifact.
        let moved: Vec<String> = tx
            .prepare(
                "SELECT id FROM messages
                 WHERE mate_id = ?1 AND role = 'user' AND delivered_at IS NULL
                   AND artifact_id IS NULL AND kind NOT IN ('handoff', 'wrap_up')
                   AND (session_id IS NULL OR session_id = ?2)
                 ORDER BY seq",
            )?
            .query_map(params![mate_id, saved], |r| r.get(0))?
            .collect::<rusqlite::Result<_>>()?;
        for id in &moved {
            inner.seq += 1;
            tx.execute(
                "UPDATE messages SET session_id = ?2, seq = ?3 WHERE id = ?1",
                params![id, next, inner.seq],
            )?;
        }
        tx.commit()?;
        *spec = launch;
        Self::audit(
            inner,
            "session_switch",
            Some(mate_id),
            &format!("{saved} → {next}"),
        );
        self.publish_session_id(inner, &saved)?;
        self.publish_session(inner, mate_id)?;
        for id in arrived.iter().chain(&moved) {
            let message = inner.db.query_row(
                &format!("{SELECT_MESSAGES} WHERE m.id = ?1"),
                [id],
                row_to_message,
            )?;
            self.emit(StreamEvent::Message { message });
        }
        // The journal says where each session stands now.
        if let Err(e) = self.memory_of(inner, &rec, runs_in(&inner.db, &rec)) {
            tracing::warn!("couldn't write {mate_id}'s journal: {e}");
        }
        let view = Self::view(inner, open_live(inner, mate_id)?);
        self.emit(StreamEvent::Mate { mate: view });
        Ok(context)
    }

    /// Moves each open mate that isn't mid-turn to the session its oldest
    /// waiting message is in, when that isn't its current one: a handoff
    /// into the receiver's session in another run. The message reaches the
    /// worker once it starts there. Runs on every tick and after a handoff.
    /// A mate whose session is being started is left alone: a switch under
    /// way hasn't made its new session current yet, and a second one would
    /// start a second worker. A caller with one mate in mind waits for that
    /// start first; the tick leaves it for its next round.
    pub(super) fn switch_due(&self, only: Option<&str>) {
        if let Some(id) = only {
            self.wait_started(id, START_WAIT);
        }
        let due: Vec<(String, String)> = {
            let inner = self.lock();
            let now = now_ms();
            inner
                .live
                .values()
                .filter(|l| {
                    !l.closing
                        && !l.starting
                        && l.wrap_up.is_none()
                        && !inner.is_mate_budget_paused(l)
                        && only.is_none_or(|m| m == l.rec.id)
                })
                .filter_map(|l| {
                    let (next, current): (Option<String>, Option<String>) = inner
                        .db
                        .query_row(
                            "SELECT m.session_id, c.session_id
                             FROM messages m JOIN mates c ON c.id = m.mate_id
                             WHERE m.mate_id = ?1 AND m.role = 'user' AND m.delivered_at IS NULL
                               AND (m.hold_until IS NULL OR m.hold_until <= ?2)
                             ORDER BY m.seq LIMIT 1",
                            params![l.rec.id, now],
                            |r| Ok((r.get(0)?, r.get(1)?)),
                        )
                        .optional()
                        .ok()
                        .flatten()?;
                    let next = next.filter(|n| current.as_ref() != Some(n))?;
                    (!mid_turn(&inner, l)).then(|| (l.rec.id.clone(), next))
                })
                .collect()
        };
        for (mate, to) in due {
            if let Err(e) = self.switch_session(&mate, Some(&to)) {
                tracing::warn!("couldn't move {mate} to session {to}: {e}");
            }
        }
    }

    /// A mate's sessions, open or closed, newest first
    /// (`GET /v1/mates/{id}/sessions`).
    pub fn mate_sessions(&self, mate_id: &str) -> Result<Vec<SessionView>> {
        let inner = self.lock();
        let known = inner
            .db
            .query_row("SELECT 1 FROM mates WHERE id = ?1", [mate_id], |_| Ok(()))
            .optional()?;
        if known.is_none() {
            return Err(CoreError::NotFound(format!("no mate `{mate_id}`")));
        }
        let mut stmt = inner.db.prepare(&format!(
            "{SELECT_SESSIONS} WHERE s.mate_id = ?1 ORDER BY s.updated_at DESC, s.id"
        ))?;
        let out = stmt
            .query_map([mate_id], row_to_session)?
            .collect::<rusqlite::Result<_>>()?;
        Ok(out)
    }

    /// A workspace's sessions, newest first: up to `limit` that changed
    /// before `before` (Unix ms), for `GET /v1/workspaces/{n}/sessions`.
    pub fn workspace_sessions(
        &self,
        n: u32,
        before: Option<i64>,
        limit: u32,
    ) -> Result<Vec<SessionView>> {
        self.workspace_sessions_in(n, None, before, limit)
    }

    /// [`Core::workspace_sessions`] in one state only, with `?state=`: the
    /// project's backlog for ⌘K's pickup.
    pub fn workspace_sessions_in(
        &self,
        n: u32,
        state: Option<SessionState>,
        before: Option<i64>,
        limit: u32,
    ) -> Result<Vec<SessionView>> {
        workspaces::check_n(n)?;
        let inner = self.lock();
        let mut stmt = inner.db.prepare(&format!(
            "{SELECT_SESSIONS} WHERE s.workspace = ?1 AND s.updated_at < ?2
               AND (?4 IS NULL OR s.state = ?4)
             ORDER BY s.updated_at DESC, s.id LIMIT ?3"
        ))?;
        let out = stmt
            .query_map(
                params![
                    n,
                    before.unwrap_or(i64::MAX),
                    limit.min(500),
                    state.map(SessionState::as_str)
                ],
                row_to_session,
            )?
            .collect::<rusqlite::Result<_>>()?;
        Ok(out)
    }

    /// Settled sessions of the mates in the roster, newest first, for the
    /// inbox's Settled group (`GET /v1/sessions/settled`). The owner's next
    /// message to the mate, or a resume, brings one back.
    pub fn settled_sessions(&self) -> Result<Vec<SessionView>> {
        let inner = self.lock();
        let mut stmt = inner.db.prepare(&format!(
            "{SELECT_SESSIONS} JOIN mates m ON m.id = s.mate_id
             WHERE s.state = ?1 AND m.closed_at IS NULL AND m.parent_id IS NULL
             ORDER BY s.updated_at DESC, s.id LIMIT 100"
        ))?;
        let out = stmt
            .query_map([SessionState::Done.as_str()], row_to_session)?
            .collect::<rusqlite::Result<_>>()?;
        Ok(out)
    }

    /// Sends the mate's current session on the stream.
    pub(super) fn publish_session(&self, inner: &Inner, mate_id: &str) -> rusqlite::Result<()> {
        let id: Option<String> = inner
            .db
            .query_row(
                "SELECT session_id FROM mates WHERE id = ?1",
                [mate_id],
                |r| r.get(0),
            )
            .optional()?
            .flatten();
        match id {
            Some(id) => self.publish_session_id(inner, &id),
            None => Ok(()),
        }
    }

    pub(super) fn publish_session_id(&self, inner: &Inner, id: &str) -> rusqlite::Result<()> {
        let session = inner
            .db
            .query_row(
                &format!("{SELECT_SESSIONS} WHERE s.id = ?1"),
                [id],
                row_to_session,
            )
            .optional()?;
        if let Some(session) = session {
            self.emit(StreamEvent::Session { session });
        }
        Ok(())
    }

    /// Names the mate's current session after an owner chat message, unless
    /// an earlier one already did.
    pub(super) fn name_session(
        &self,
        inner: &Inner,
        mate_id: &str,
        text: &str,
    ) -> rusqlite::Result<()> {
        let Some(title) = title_of(text) else {
            return Ok(());
        };
        let named = inner.db.execute(
            "UPDATE sessions SET title = ?2
             WHERE id = (SELECT session_id FROM mates WHERE id = ?1) AND title IN (?3, ?4)",
            params![mate_id, title, NEW_TITLE, UNTITLED],
        )?;
        if named > 0 {
            self.publish_session(inner, mate_id)?;
        }
        Ok(())
    }

    /// Applies a change of the mate's to its current session, and publishes
    /// the session when that changed it.
    pub(super) fn follow(
        &self,
        inner: &Inner,
        mate_id: &str,
        change: Follow,
    ) -> rusqlite::Result<()> {
        let (column, value): (&str, rusqlite::types::Value) = match change {
            Follow::State(s) => ("state", s.as_str().to_owned().into()),
            Follow::Agent(a) => ("agent", a.to_owned().into()),
            Follow::Workspace(n) => ("workspace", i64::from(n).into()),
        };
        let changed = inner.db.execute(
            &format!(
                "UPDATE sessions SET {column} = ?2
                 WHERE id = (SELECT session_id FROM mates WHERE id = ?1) AND {column} IS NOT ?2"
            ),
            params![mate_id, value],
        )?;
        if changed > 0 {
            self.publish_session(inner, mate_id)?;
        }
        Ok(())
    }
}

// ---- owner reassign (docs/PROJECTS-PHASE-4.md, 4.7) ---------------------
//
// The owner gives a session to another mate in its project. The session and
// its messages move (`sessions.mate_id`, `messages.mate_id`); artifacts stay
// with the mate that made them. The steps converge after a crash anywhere:
// `reassign_to` holds the owner's pick until the move, and
// [`Core::reassign_due`] carries it on from what it finds. While the session
// is its mate's current one, that mate wraps it up and clears; once it has
// left, one transaction moves the session, its messages and a waiting note
// for the new mate; [`Core::switch_due`] then moves that mate in when it is
// idle, and `swap` picks native resume, replay or the brief. A pickup from
// the backlog (core/backlog.rs, 5.4) is the same move from nobody.

/// A session as a reassign or a pickup reads it.
pub(super) struct Reassigned {
    pub id: String,
    /// `""` while it is in the backlog.
    pub mate: String,
    pub state: SessionState,
    pub workspace: u32,
    pub run: Option<String>,
    pub title: String,
}

pub(super) fn reassigned(db: &Connection, id: &str) -> rusqlite::Result<Option<Reassigned>> {
    db.query_row(
        "SELECT mate_id, state, workspace, run_id, title FROM sessions WHERE id = ?1",
        [id],
        |r| {
            Ok(Reassigned {
                id: id.into(),
                mate: r.get::<_, Option<String>>(0)?.unwrap_or_default(),
                state: SessionState::parse(&r.get::<_, String>(1)?),
                workspace: r.get(2)?,
                run: r.get(3)?,
                title: r.get(4)?,
            })
        },
    )
    .optional()
}

/// Whether session `s` is mate `mate`'s.
pub(super) fn holds(db: &Connection, mate: &str, s: &str) -> rusqlite::Result<bool> {
    db.query_row(
        "SELECT EXISTS (SELECT 1 FROM sessions WHERE id = ?1 AND mate_id = ?2)",
        params![s, mate],
        |r| r.get(0),
    )
}

/// A mate a session came from, open or archived.
pub(super) struct Holder {
    id: String,
    pub label: String,
    profile: String,
}

/// Where a moved session comes from.
pub(super) enum Source<'a> {
    /// Another mate's sessions (4.7).
    Mate(&'a Holder),
    /// The project's backlog: it ran outside ttyl (5.4).
    Backlog(&'a super::backlog::Imported),
    /// The project's backlog, where the owner wrote it (#638): nothing ran
    /// on it, and its message is the work.
    Owner,
}

pub(super) fn holder(db: &Connection, id: &str) -> rusqlite::Result<Holder> {
    db.query_row(
        "SELECT number, name, profile FROM mates WHERE id = ?1",
        [id],
        |r| {
            let number: u32 = r.get(0)?;
            Ok(Holder {
                id: id.into(),
                label: match r.get::<_, Option<String>>(1)? {
                    Some(name) => format!("#{number} {name}"),
                    None => format!("#{number}"),
                },
                profile: r.get(2)?,
            })
        },
    )
}

/// Whether a worker of profile `to` can resume a conversation `agent` kept
/// for a worker of profile `from`. Codex and ACP agents keep theirs in the
/// owner's own folders, and so does Claude, except with an API key: then
/// each mate's SDK folder has its own (channel/src/sdk.ts, `sdkEnv`).
fn shares_history(agent: &str, profiles: &Path, from: &str, to: &str) -> bool {
    let own =
        |p: &str| profiles::profile_mode(&profiles.join(p)) == ttyl_api::api::ProfileMode::ApiKey;
    agent != "claude" || !(own(from) || own(to))
}

/// The session a run's latest handoff landed in: the run's active step. A
/// handoff that waited as a proposal (4.6) keeps when it was sent, so the
/// order is when its message landed.
pub(super) fn active_step(db: &Connection, run: &str) -> rusqlite::Result<Option<String>> {
    db.query_row(
        "SELECT m.session_id FROM handoffs h JOIN messages m ON m.id = h.msg_id
         WHERE h.run = ?1 AND m.session_id IS NOT NULL
         ORDER BY m.created_at DESC, h.rowid DESC LIMIT 1",
        [run],
        |r| r.get(0),
    )
    .optional()
}

/// [`active_step`] as a view, for the run's row in the huddle.
pub(super) fn active_step_view(
    db: &Connection,
    run: &str,
) -> rusqlite::Result<Option<SessionView>> {
    match active_step(db, run)? {
        Some(id) => db
            .query_row(
                &format!("{SELECT_SESSIONS} WHERE s.id = ?1"),
                [id],
                row_to_session,
            )
            .optional(),
        None => Ok(None),
    }
}

impl Core {
    /// `POST /v1/sessions/{id}/reassign`: gives session `id` and its
    /// messages to mate `to`, an open mate in the session's project roster,
    /// not a helper and not the session's own mate. When the session is its
    /// mate's current one, that mate wraps it up and clears first, and the
    /// move waits for it. Returns the session as it stands.
    pub fn reassign_session(&self, id: &str, to: &str) -> Result<SessionView> {
        {
            let inner = self.lock();
            let s = reassigned(&inner.db, id)?
                .ok_or_else(|| CoreError::NotFound(format!("no session `{id}`")))?;
            if s.mate.is_empty() {
                return Err(CoreError::Conflict(format!(
                    "“{}” is in the project's backlog: nobody has it to give yet",
                    s.title
                )));
            }
            if open_live(&inner, &s.mate).is_err() {
                return Err(CoreError::Conflict(format!(
                    "{} is archived: reopen it to move its sessions",
                    holder(&inner.db, &s.mate)?.label
                )));
            }
            check_target(&inner, &s, to)?;
            inner.db.execute(
                "UPDATE sessions SET reassign_to = ?2 WHERE id = ?1",
                params![id, to],
            )?;
            Self::audit(
                &inner,
                "session_reassign",
                Some(&s.mate),
                &format!("{id} to {to}"),
            );
        }
        self.reassign_due();
        let inner = self.lock();
        Ok(inner.db.query_row(
            &format!("{SELECT_SESSIONS} WHERE s.id = ?1"),
            [id],
            row_to_session,
        )?)
    }

    /// `POST /v1/runs/{id}/reassign`: [`Core::reassign_session`] for the
    /// run's active step. A run the owner gives away is no longer paused,
    /// and its open bounce cards say whom it went to.
    pub fn reassign_run(&self, run: &str, to: &str) -> Result<SessionView> {
        let s = active_step(&self.lock().db, run)?
            .ok_or_else(|| CoreError::NotFound(format!("no run `{run}`")))?;
        let view = self.reassign_session(&s, to)?;
        {
            let inner = self.lock();
            inner
                .db
                .execute("DELETE FROM crew_run_holds WHERE run = ?1", [run])?;
            let label = inner.live.get(to).map(Live::label);
            super::router_chat::settle_bounces(&inner.db, run, "reassigned", label.as_deref());
        }
        self.flush_router_chat();
        Ok(view)
    }

    /// Carries each reassign on from where it stands: a session still its
    /// mate's current one has that mate wrap up and clear, and one its mate
    /// has left moves. Runs after a reassign, after a switch and on every
    /// tick, so a reassign cut short by a crash goes on after a restart.
    pub(super) fn reassign_due(&self) {
        let due: Vec<(String, Option<String>, u32)> = {
            let inner = self.lock();
            let listed = inner
                .db
                .prepare(
                    "SELECT s.id, (SELECT m.id FROM mates m WHERE m.session_id = s.id), s.workspace
                     FROM sessions s WHERE s.reassign_to IS NOT NULL",
                )
                .and_then(|mut stmt| {
                    stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
                        .collect()
                });
            match listed {
                Ok(due) => due,
                Err(e) => {
                    tracing::warn!("couldn't list reassigned sessions: {e}");
                    return;
                }
            }
        };
        for (session, current_of, workspace) in due {
            let done = match current_of {
                Some(mate) => self.leave(&mate, &session, workspace),
                None => self.move_session(&session),
            };
            if let Err(e) = done {
                tracing::warn!("couldn't reassign session {session}: {e}");
            }
        }
    }

    /// Mate `mate` wraps up session `s`, its current one, and clears into a
    /// new session in the same project, once a start under way has ended,
    /// unless a wrap-up is in flight or it has left by then. An archived
    /// mate can't leave it, so the reassign is dropped.
    fn leave(&self, mate: &str, s: &str, workspace: u32) -> Result<()> {
        self.wait_started(mate, START_WAIT);
        {
            let inner = self.lock();
            match inner.live.get(mate) {
                None => {
                    inner
                        .db
                        .execute("UPDATE sessions SET reassign_to = NULL WHERE id = ?1", [s])?;
                    Self::audit(&inner, "session_reassign_dropped", Some(mate), s);
                    return Ok(());
                }
                Some(l) if l.closing || l.starting || l.wrap_up.is_some() => return Ok(()),
                Some(_) => {}
            }
            if wrap_up::current_session(&inner.db, mate)?.as_deref() != Some(s) {
                return Ok(());
            }
        }
        self.wrap_up(mate, wrap_up::After::Switch(To::New(workspace)))
    }

    /// Moves session `s`, which its mate has left, to the mate the owner
    /// gave it: in one transaction, the session waits there, its messages
    /// follow (after everything that mate's box already has, so it reads in
    /// one piece), a line in each box says so, and a note waits there for
    /// the new mate, which [`Core::switch_due`] moves in once it is idle.
    /// When the owner's pick can't take it any more, the reassign is
    /// dropped and the first mate's box says why.
    fn move_session(&self, s: &str) -> Result<()> {
        let to = {
            let mut guard = self.lock();
            let inner = &mut *guard;
            let pick: Option<String> = inner
                .db
                .query_row(
                    "SELECT reassign_to FROM sessions WHERE id = ?1
                       AND NOT EXISTS (SELECT 1 FROM mates WHERE session_id = ?1)",
                    [s],
                    |r| r.get(0),
                )
                .optional()?
                .flatten();
            let (Some(to), Some(session)) = (pick, reassigned(&inner.db, s)?) else {
                return Ok(());
            };
            let from = holder(&inner.db, &session.mate)?;
            if let Err(why) = check_target(inner, &session, &to) {
                inner
                    .db
                    .execute("UPDATE sessions SET reassign_to = NULL WHERE id = ?1", [s])?;
                if inner.live.contains_key(&session.mate) {
                    let line = format!("Couldn't reassign “{}”: {why}", session.title);
                    let msg = insert_message(
                        inner,
                        &session.mate,
                        Role::System,
                        EventKind::Chat,
                        &line,
                        None,
                        None,
                        None,
                    )?;
                    self.emit(StreamEvent::Message { message: msg });
                }
                return Ok(());
            }
            self.move_to(inner, &session, Source::Mate(&from), &to)?;
            to
        };
        self.switch_due(Some(&to));
        Ok(())
    }

    /// Gives session `s` to mate `to` in one transaction (`move_rows`),
    /// then tells the app: the session, its messages in their new box and
    /// the lines about it, and each journal where the session now stands.
    pub(super) fn move_to(
        &self,
        inner: &mut Inner,
        s: &Reassigned,
        from: Source,
        to: &str,
    ) -> Result<()> {
        let to_label = inner.live[to].label();
        // What leaves the giver's box, read before the move adds its lines.
        let said: Vec<String> = match &from {
            Source::Mate(_) => inner
                .db
                .prepare("SELECT id FROM messages WHERE session_id = ?1 AND kind != 'system'")?
                .query_map([&s.id], |r| r.get(0))?
                .collect::<rusqlite::Result<_>>()?,
            _ => Vec::new(),
        };
        inner.db.execute_batch("BEGIN")?;
        let moved = move_rows(inner, s, &from, to, &to_label);
        let left = match moved.and_then(|l| inner.db.execute_batch("COMMIT").map(|_| l)) {
            Ok(left) => left,
            Err(e) => {
                let _ = inner.db.execute_batch("ROLLBACK");
                return Err(e.into());
            }
        };
        self.publish_session_id(inner, &s.id)?;
        // The session leaves the giver's box now. It shows in the new
        // mate's once that mate moves in (`arrive`), after what it is
        // doing now, so nothing is sent to its box yet.
        if let Source::Mate(h) = &from {
            for id in said {
                self.emit(StreamEvent::MessageDeleted {
                    id,
                    mate_id: h.id.clone(),
                });
            }
        }
        // Except what the owner or a handoff sent that no agent has got yet:
        // the new mate's box shows that at once (`WAITS_TO_SHOW`), so a live
        // box hears it now too.
        let waiting: Vec<MessageView> = inner
            .db
            .prepare(&format!(
                "{SELECT_MESSAGES} WHERE m.session_id = ?1 AND m.mate_id = ?2
                   AND m.role = 'user' AND m.delivered_at IS NULL
                   AND m.kind IN ('chat', 'handoff')
                 ORDER BY m.seq"
            ))?
            .query_map(params![&s.id, to], row_to_message)?
            .collect::<rusqlite::Result<_>>()?;
        for message in waiting.into_iter().chain(left) {
            self.emit(StreamEvent::Message { message });
        }
        let (action, detail, gave) = match from {
            Source::Mate(h) => ("session_move", h.id.clone(), Some(h.id.as_str())),
            Source::Backlog(i) => ("session_pickup", i.agent.clone(), None),
            Source::Owner => ("session_pickup", "the owner".into(), None),
        };
        Self::audit(inner, action, Some(to), &format!("{} from {detail}", s.id));
        // Both journals say where each session stands now.
        for id in gave.into_iter().chain([to]) {
            if let Some(l) = inner.live.get(id) {
                if let Err(e) = self.memory_of(inner, &l.rec, runs_in(&inner.db, &l.rec)) {
                    tracing::warn!("couldn't write {id}'s journal: {e}");
                }
                self.emit(StreamEvent::Mate {
                    mate: Self::view(inner, l),
                });
            }
        }
        Ok(())
    }
}

/// Why mate `to` can't take session `s`: it must be open, not a helper,
/// not the session's own mate, in its project's roster, and without a
/// session of its own in the session's run.
pub(super) fn check_target(inner: &Inner, s: &Reassigned, to: &str) -> Result<()> {
    if super::captain_coding::is_coder(&inner.db, &s.mate)
        || super::captain_coding::is_coder(&inner.db, to)
    {
        return Err(CoreError::Conflict(
            "Captain coding sessions cannot be reassigned".into(),
        ));
    }
    let b = open_live(inner, to)?;
    let name = b.label();
    if b.rec.parent.is_some() {
        return Err(CoreError::Conflict(format!(
            "{name} is a helper: give the session to a mate"
        )));
    }
    if to == s.mate {
        return Err(CoreError::Conflict(format!(
            "it is already {name}'s session"
        )));
    }
    if !b.rec.in_roster(s.workspace) {
        return Err(CoreError::Conflict(format!(
            "{name} isn't in {}'s roster: invite it there first",
            workspaces::title(&inner.db, s.workspace)
        )));
    }
    if let Some(run) = &s.run {
        let has: bool = inner.db.query_row(
            "SELECT EXISTS (SELECT 1 FROM sessions WHERE mate_id = ?1 AND run_id = ?2 AND id != ?3)",
            params![to, run, s.id],
            |r| r.get(0),
        )?;
        if has {
            return Err(CoreError::Conflict(format!(
                "{name} already has its own session in that run"
            )));
        }
    }
    Ok(())
}

/// The rows a move changes, inside its transaction: the session, its
/// messages (renumbered after everything else, with the wrap-up mark
/// following its message), the line and the waiting note in it for the new
/// mate, and from a mate, the line in that mate's box, which it returns.
/// From the backlog the line comes first: what follows it in the box ran
/// outside ttyl.
fn move_rows(
    inner: &mut Inner,
    s: &Reassigned,
    from: &Source,
    to: &str,
    to_label: &str,
) -> rusqlite::Result<Option<MessageView>> {
    let now = now_ms();
    let gave = match from {
        Source::Mate(h) => Some(h),
        Source::Backlog(_) | Source::Owner => None,
    };
    if let Source::Owner = from {
        // No agent ran it: it runs on the mate's, which moves in with no
        // other agent's conversation to brief it on.
        let agent = crate::agents::agent_of(inner.live[to].rec.model.as_deref()).id;
        inner.db.execute(
            "UPDATE sessions SET agent = ?2 WHERE id = ?1",
            params![s.id, agent],
        )?;
    }
    inner.db.execute(
        "UPDATE sessions SET mate_id = ?2, reassign_to = NULL, ran_by = COALESCE(ran_by, ?3),
                state = ?4, updated_at = ?5, left_seq = 0
         WHERE id = ?1",
        params![
            s.id,
            to,
            gave.map(|h| &h.id),
            SessionState::Waiting.as_str(),
            now
        ],
    )?;
    let wrapped: Option<i64> = inner.db.query_row(
        "SELECT wrapped_at FROM sessions WHERE id = ?1",
        [&s.id],
        |r| r.get(0),
    )?;
    let said: Vec<(String, i64)> = inner
        .db
        .prepare("SELECT id, seq FROM messages WHERE session_id = ?1 ORDER BY seq")?
        .query_map([&s.id], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<rusqlite::Result<_>>()?;
    let into = |inner: &mut Inner, role, kind, text: &str| -> rusqlite::Result<()> {
        let msg = insert_message(inner, to, role, kind, text, None, None, None)?;
        inner.db.execute(
            "UPDATE messages SET session_id = ?2 WHERE id = ?1",
            params![msg.id, s.id],
        )?;
        Ok(())
    };
    let (line, note) = match from {
        Source::Mate(h) => (
            format!("Reassigned from {} by the owner", h.label),
            Some(format!(
                "The owner reassigned this session, “{}”, to you from {}. It is yours now: what \
                 was said and done in it so far was {}'s. Carry the work on from where it \
                 stands; if nothing is left to do, say so in one line.",
                s.title, h.label, h.label
            )),
        ),
        Source::Backlog(i) => {
            let agent = super::backlog::agent_label(&i.agent);
            let until = day(i.last_active);
            (
                format!(
                    "Picked up “{}” from the backlog: it ran in {agent} until {until}",
                    s.title
                ),
                Some(format!(
                    "The owner gave you this session from the project's backlog. It ran in \
                     {agent}, outside ttyl, in {} until {until}. Carry the work on from where \
                     it stands; if nothing is left to do, say so in one line.",
                    i.folder.display()
                )),
            )
        }
        // The owner's message, not yet delivered, is all the mate needs:
        // it gets it once it moves in, as it would a routed one.
        Source::Owner => (format!("Picked up “{}” from the backlog", s.title), None),
    };
    if gave.is_none() {
        into(inner, Role::System, EventKind::Chat, &line)?;
    }
    let mut wrapped_now = None;
    for (id, seq) in said {
        inner.seq += 1;
        inner.db.execute(
            "UPDATE messages SET mate_id = ?2, seq = ?3 WHERE id = ?1",
            params![id, to, inner.seq],
        )?;
        if wrapped.is_some_and(|w| seq <= w) {
            wrapped_now = Some(inner.seq);
        }
    }
    inner.db.execute(
        "UPDATE sessions SET wrapped_at = ?2 WHERE id = ?1",
        params![s.id, wrapped_now],
    )?;
    let Some(from) = gave else {
        if let Some(note) = &note {
            into(inner, Role::User, EventKind::System, note)?;
        }
        return Ok(None);
    };
    into(inner, Role::System, EventKind::Chat, &line)?;
    if let Some(note) = &note {
        into(inner, Role::User, EventKind::System, note)?;
    }
    insert_message(
        inner,
        &from.id,
        Role::System,
        EventKind::Chat,
        &format!("Reassigned “{}” to {to_label}", s.title),
        None,
        None,
        None,
    )
    .map(Some)
}

/// The messages that landed in session `next` while mate `mate` worked
/// elsewhere: a routed message waiting for it, a handoff, a picked-up or
/// reassigned session's history. The box shows a mate's work in the order
/// it did it, so they are renumbered to come now, where the mate moves in,
/// after the wrap-up of the session it left, and the wrap-up mark follows
/// them. Returns the ones a box shows, in order.
fn arrive(
    tx: &Connection,
    seq_now: &mut i64,
    mate: &str,
    next: &str,
) -> rusqlite::Result<Vec<String>> {
    let (left, wrapped): (Option<i64>, Option<i64>) = tx.query_row(
        "SELECT left_seq, wrapped_at FROM sessions WHERE id = ?1",
        [next],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    tx.execute("UPDATE sessions SET left_seq = NULL WHERE id = ?1", [next])?;
    // NULL: the box has shown everything in it (a session from before
    // ttyld kept this mark).
    let Some(left) = left else {
        return Ok(Vec::new());
    };
    let rows: Vec<(String, i64, bool)> = tx
        .prepare(
            "SELECT id, seq, kind != 'system' FROM messages
             WHERE session_id = ?1 AND mate_id = ?2 AND seq > ?3 ORDER BY seq",
        )?
        .query_map(params![next, mate, left], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?))
        })?
        .collect::<rusqlite::Result<_>>()?;
    let mut wrapped_now = None;
    let mut shown = Vec::new();
    for (id, seq, box_shows) in rows {
        *seq_now += 1;
        tx.execute(
            "UPDATE messages SET seq = ?2 WHERE id = ?1",
            params![id, *seq_now],
        )?;
        if wrapped.is_some_and(|w| w > left && seq <= w) {
            wrapped_now = Some(*seq_now);
        }
        if box_shows {
            shown.push(id);
        }
    }
    if let Some(w) = wrapped_now {
        tx.execute(
            "UPDATE sessions SET wrapped_at = ?2 WHERE id = ?1",
            params![next, w],
        )?;
    }
    Ok(shown)
}

/// `12 Nov`: a day as a box's line names it.
fn day(ms: i64) -> String {
    chrono::DateTime::from_timestamp_millis(ms)
        .map(|d| d.with_timezone(&chrono::Local).format("%-d %b").to_string())
        .unwrap_or_default()
}

/// Whether the mate's worker is in a turn, or holds or was just given a
/// message it hasn't finished a turn on. A switch restarts the worker, so
/// it waits for this to clear.
pub(super) fn mid_turn(inner: &Inner, l: &Live) -> bool {
    if l.turns.last().is_some_and(|t| t.ended_at.is_none()) || !l.waiting.is_empty() {
        return true;
    }
    let since = l
        .turns
        .last()
        .and_then(|t| t.ended_at)
        .unwrap_or(l.started_at);
    inner
        .db
        .query_row(
            "SELECT EXISTS (SELECT 1 FROM messages WHERE mate_id = ?1 AND role = 'user'
                              AND delivered_at >= ?2 AND answered_at IS NULL)",
            params![l.rec.id, since],
            |r| r.get(0),
        )
        .unwrap_or(true)
}

/// Gives each mate without a session, open or closed, one session that
/// holds all its messages, and each handoff run without a row its row. It
/// fills only what is missing, so running it again changes nothing.
pub(crate) fn backfill(db: &Connection) -> rusqlite::Result<()> {
    db.execute_batch("CREATE INDEX IF NOT EXISTS messages_session ON messages(session_id, seq)")?;
    let tx = db.unchecked_transaction()?;
    let mates: Vec<(String, u32, Option<String>, i64, bool)> = tx
        .prepare(
            "SELECT id, workspace, model, created_at, closed_at IS NOT NULL
             FROM mates WHERE session_id IS NULL",
        )?
        .query_map([], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?))
        })?
        .collect::<rusqlite::Result<_>>()?;
    for (mate, workspace, model, created_at, closed) in mates {
        let mut title = None;
        let mut owner_said = tx.prepare_cached(
            "SELECT text FROM messages
             WHERE mate_id = ?1 AND role = 'user' AND kind = 'chat' ORDER BY seq",
        )?;
        for text in owner_said.query_map([&mate], |r| r.get::<_, String>(0))? {
            title = title_of(&text?);
            if title.is_some() {
                break;
            }
        }
        drop(owner_said);
        let updated_at: i64 = tx
            .query_row(
                "SELECT created_at FROM messages WHERE mate_id = ?1 ORDER BY seq DESC LIMIT 1",
                [&mate],
                |r| r.get(0),
            )
            .optional()?
            .unwrap_or(created_at);
        let state = if closed {
            SessionState::Archived
        } else {
            SessionState::Active
        };
        let id = new_id("se");
        tx.execute(
            "INSERT INTO sessions (id, workspace, mate_id, title, state, agent, created_at,
                                   updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![
                id,
                workspace,
                mate,
                title.as_deref().unwrap_or(UNTITLED),
                state.as_str(),
                crate::agents::agent_of(model.as_deref()).id,
                created_at,
                updated_at
            ],
        )?;
        tx.execute(
            "UPDATE mates SET session_id = ?2 WHERE id = ?1",
            params![mate, id],
        )?;
    }
    tx.execute(
        "UPDATE messages SET session_id = (SELECT session_id FROM mates WHERE id = mate_id)
         WHERE session_id IS NULL",
        [],
    )?;
    let runs: Vec<(String, u32, String, i64)> = tx
        .prepare(
            "SELECT h.run, COALESCE(m.workspace, 1), h.task, h.created_at
             FROM handoffs h LEFT JOIN mates m ON m.id = h.from_id
             WHERE NOT EXISTS (SELECT 1 FROM runs r WHERE r.id = h.run)
             ORDER BY h.run, h.created_at, h.id",
        )?
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))?
        .collect::<rusqlite::Result<_>>()?;
    // Oldest first, so each run keeps its first handoff's task.
    for (run, workspace, task, created_at) in runs {
        tx.execute(
            "INSERT OR IGNORE INTO runs (id, workspace, title, state, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5)",
            params![
                run,
                workspace,
                title_of(&task).as_deref().unwrap_or(UNTITLED),
                SessionState::Done.as_str(),
                created_at
            ],
        )?;
    }
    // Mates closed before closing became archiving.
    tx.execute(
        "UPDATE sessions SET state = ?1
         WHERE state = ?2 AND mate_id IN (SELECT id FROM mates WHERE closed_at IS NOT NULL)",
        params![SessionState::Archived.as_str(), SessionState::Done.as_str()],
    )?;
    tx.commit()
}
