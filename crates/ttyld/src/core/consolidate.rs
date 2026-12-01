//! The consolidation pass (docs/PROJECTS-PHASE-3.md, 3.6). Once a week per
//! project, its lead gets one turn with the project memory's index, how
//! often `recall` returned each subject and when it last did, and the
//! index's cap. It works in a copy of the memory, `projects/<n>/`
//! [`STAGING`]: it merges subjects that say the same thing and drops those
//! no recall returned in 30 days. When the turn ends, ttyld compares the
//! copy with the memory it was made from, and the changes wait in the
//! lead's box for the owner. No memory file changes until the owner
//! accepts, so a rejection changes nothing. Accepting commits the memory
//! folder before and after, so its git history keeps every old version.
//!
//! A pass is a row of `memory_passes`. Its [`MemoryPassState`] goes
//! running → proposed → accepted or rejected, or ends as empty (the turn
//! proposed nothing) or skipped (nothing new since the last pass).
//!
//! The lead: phase 4 lets the owner pick one. Until then it is the
//! project's first mate (docs/PROJECTS.md, "The pieces"): the open mate
//! whose own workspace it is, helpers and invited guests aside, created
//! first.

use std::collections::{BTreeMap, BTreeSet};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use sha2::{Digest as _, Sha256};
use ttyl_api::api::{
    MemoryChange, MemoryChangeKind, MemoryPassAction, MemoryPassState, MemoryPassView,
};

use super::*;

const DAY_MS: i64 = 86_400_000;
/// A project gets at most one pass this often.
pub(super) const PASS_EVERY_MS: i64 = 7 * DAY_MS;
/// A subject no recall returned for this long, and unchanged as long, is
/// one to drop.
pub(super) const UNUSED_MS: i64 = 30 * DAY_MS;
/// A pass whose turn runs this long is ended with what its copy has.
pub(super) const RUNNING_MS: i64 = DAY_MS;
/// The lead's copy of the memory, in the project's folder: every agent can
/// write there, since it is one of its memory folders.
pub(super) const STAGING: &str = "consolidation";

/// One subject file the turn changed, as stored: what it was and what the
/// lead made of it (`None` for no file), and the diff the box shows.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
struct Change {
    file: String,
    kind: MemoryChangeKind,
    diff: String,
    before: Option<String>,
    after: Option<String>,
}

fn state_str(s: MemoryPassState) -> &'static str {
    match s {
        MemoryPassState::Running => "running",
        MemoryPassState::Proposed => "proposed",
        MemoryPassState::Accepted => "accepted",
        MemoryPassState::Rejected => "rejected",
        MemoryPassState::Empty => "empty",
        MemoryPassState::Skipped => "skipped",
    }
}

fn parse_state(s: &str) -> MemoryPassState {
    match s {
        "running" => MemoryPassState::Running,
        "proposed" => MemoryPassState::Proposed,
        "accepted" => MemoryPassState::Accepted,
        "rejected" => MemoryPassState::Rejected,
        "skipped" => MemoryPassState::Skipped,
        _ => MemoryPassState::Empty,
    }
}

/// The pass with id `id`, as the box shows it.
pub(super) fn view(db: &Connection, id: &str) -> rusqlite::Result<MemoryPassView> {
    db.query_row(
        "SELECT id, workspace, mate_id, state, changes, created_at, resolved_at
         FROM memory_passes WHERE id = ?1",
        [id],
        |r| {
            let changes: Vec<Change> = r
                .get::<_, Option<String>>(4)?
                .and_then(|c| serde_json::from_str(&c).ok())
                .unwrap_or_default();
            Ok(MemoryPassView {
                id: r.get(0)?,
                workspace: r.get(1)?,
                mate_id: r.get(2)?,
                state: parse_state(&r.get::<_, String>(3)?),
                changes: changes
                    .into_iter()
                    .map(|c| MemoryChange {
                        file: c.file,
                        kind: c.kind,
                        diff: c.diff,
                    })
                    .collect(),
                created_at: r.get(5)?,
                resolved_at: r.get(6)?,
            })
        },
    )
}

/// Workspace `n`'s newest pass: its id, state, digest and when it began.
fn last(
    db: &Connection,
    n: u32,
) -> rusqlite::Result<Option<(String, MemoryPassState, String, i64)>> {
    db.query_row(
        "SELECT id, state, digest, created_at FROM memory_passes
         WHERE workspace = ?1 ORDER BY created_at DESC, rowid DESC LIMIT 1",
        [n],
        |r| {
            Ok((
                r.get(0)?,
                parse_state(&r.get::<_, String>(1)?),
                r.get(2)?,
                r.get(3)?,
            ))
        },
    )
    .optional()
}

/// Workspace `n`'s lead: its first open mate.
fn lead(inner: &Inner, n: u32) -> Option<&Live> {
    inner
        .live
        .values()
        .filter(|l| !l.closing && l.rec.parent.is_none() && l.rec.workspace == n)
        .min_by_key(|l| (l.rec.created_at, l.rec.number))
}

/// The subject files of a `memory/` folder (or the lead's copy) by name,
/// with their text. A file that isn't UTF-8 isn't a subject anyone can
/// merge, so it is left out, and left alone. Nor is a blank one: a lead
/// that may edit files but not run `rm` (Claude's accept-edits mode)
/// drops a subject by emptying it.
fn read_subjects(dir: &Path) -> BTreeMap<String, String> {
    memory::subjects(dir)
        .into_iter()
        .filter_map(|(name, _)| Some((name.clone(), std::fs::read_to_string(dir.join(name)).ok()?)))
        .filter(|(_, text)| !text.trim().is_empty())
        .collect()
}

/// What a pass would work from, to tell whether anything is new since the
/// last one: every subject file, and which of them are unused. Files that
/// stay the same still age into unused, and that is new too.
fn digest(base: &BTreeMap<String, String>, subjects: &[Subject], now: i64) -> String {
    let mut h = Sha256::new();
    for (name, text) in base {
        h.update(name.as_bytes());
        h.update([0]);
        h.update(text.as_bytes());
        h.update([0]);
    }
    h.update([1]);
    let unused: BTreeSet<&str> = subjects
        .iter()
        .filter(|s| s.unused(now))
        .map(|s| s.file.as_str())
        .collect();
    for file in unused {
        h.update(file.as_bytes());
        h.update([0]);
    }
    h.finalize().iter().map(|b| format!("{b:02x}")).collect()
}

/// The files that differ between `base` and `staged`, by name: what each
/// was and what it is now, `None` for no file.
fn differences(
    base: &BTreeMap<String, String>,
    staged: &BTreeMap<String, String>,
) -> Vec<(String, Option<String>, Option<String>)> {
    let names: BTreeSet<&String> = base.keys().chain(staged.keys()).collect();
    names
        .into_iter()
        .filter(|f| base.get(*f) != staged.get(*f))
        .map(|f| (f.clone(), base.get(f).cloned(), staged.get(f).cloned()))
        .collect()
}

/// A unified diff of subject `file` from `before` to `after`, its files
/// named `a/memory/<file>` and `b/memory/<file>` (`/dev/null` for none).
/// `tmp` is an empty folder to write the two sides in.
fn unified(
    tmp: &Path,
    file: &str,
    before: Option<&str>,
    after: Option<&str>,
) -> std::io::Result<String> {
    let side = |name: &str, text: Option<&str>| -> std::io::Result<String> {
        let Some(text) = text else {
            return Ok("/dev/null".into());
        };
        let dir = tmp.join(name);
        std::fs::create_dir_all(&dir)?;
        std::fs::write(dir.join(file), text)?;
        Ok(dir.join(file).display().to_string())
    };
    let (a, b) = (side("a", before)?, side("b", after)?);
    let out = factory::git_in(
        tmp,
        &[
            "diff",
            "--no-index",
            "--no-color",
            "--no-ext-diff",
            "--no-textconv",
            "--",
            &a,
            &b,
        ],
    )?;
    // 1 means they differ.
    if !matches!(out.status.code(), Some(0 | 1)) {
        return Err(std::io::Error::other(format!(
            "git diff failed: {}",
            String::from_utf8_lossy(&out.stderr).trim()
        )));
    }
    let name = |side: &str, text: Option<&str>| match text {
        Some(_) => format!("{side}/memory/{file}"),
        None => "/dev/null".into(),
    };
    let diff = String::from_utf8_lossy(&out.stdout);
    // git's header names the files where ttyld wrote them.
    Ok(match diff.find("\n@@") {
        Some(at) => format!(
            "--- {}\n+++ {}{}",
            name("a", before),
            name("b", after),
            &diff[at..]
        ),
        None => String::new(),
    })
}

/// A file's mtime in Unix ms.
fn ms(t: SystemTime) -> i64 {
    t.duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as i64)
}

fn date(ms: i64) -> String {
    chrono::DateTime::from_timestamp_millis(ms)
        .map(|d| {
            d.with_timezone(&chrono::Local)
                .format("%Y-%m-%d")
                .to_string()
        })
        .unwrap_or_default()
}

/// One subject in the pass's prompt.
struct Subject {
    file: String,
    summary: String,
    /// When it last changed (Unix ms).
    changed: i64,
    uses: i64,
    last_used: Option<i64>,
}

impl Subject {
    /// No recall returned it in [`UNUSED_MS`], and it is at least that old.
    fn unused(&self, now: i64) -> bool {
        now - self.changed >= UNUSED_MS && self.last_used.is_none_or(|t| now - t >= UNUSED_MS)
    }
}

/// What the lead is asked: where the copy is, what to merge and drop, and
/// each subject with how often recall returned it.
fn prompt(
    project: &str,
    copy: &Path,
    memory: &Path,
    subjects: &[Subject],
    index_bytes: usize,
    now: i64,
) -> String {
    let over = if index_bytes > memory::INDEX_BYTES {
        ", so it is over"
    } else {
        ""
    };
    let lines: String = subjects
        .iter()
        .map(|s| {
            let last = s.last_used.map_or_else(|| "never".to_owned(), date);
            let unused = if s.unused(now) { " · unused" } else { "" };
            format!(
                "- {} · {} · {} · {last}{unused}\n",
                s.file, s.summary, s.uses
            )
        })
        .collect();
    format!(
        "Tidy the memory of {project}: ttyl's weekly pass, which you lead as this project's first mate.\n\n\
         Work only in the copy at {copy}/: it holds every subject file of {memory}/, side by \
         side. When this turn ends, ttyl shows the person what you changed in the copy as a diff \
         to accept or reject. Nothing in {memory}/ changes before that, so don't edit it.\n\n\
         In the copy:\n\
         - Merge subjects that say the same thing into one file, its first line a summary, and \
         delete the others.\n\
         - Delete each subject marked unused: no recall has returned it in 30 days. Keep one only \
         if a mate would still need it.\n\
         - Leave every other file as it is.\n\
         Read and change the files with your file tools: a shell command waits for the person to \
         allow it. To delete a file, leave it empty.\n\n\
         The index lists each subject by its first line in {index_bytes} bytes. Its cap is \
         {}{over}.\n\n\
         Subjects in the copy, newest first: file · first line · times recall returned it · last \
         returned\n\
         {lines}\n\
         Then reply with one line: what you merged and what you propose to drop.",
        memory::INDEX_BYTES,
        copy = copy.display(),
        memory = memory.display(),
    )
}

/// Each project subject's recall uses and when it was last returned, by
/// file name, from the recall index.
fn usage(db: &Connection, n: u32) -> rusqlite::Result<HashMap<String, (i64, Option<i64>)>> {
    let prefix = format!("projects/{n}/memory/");
    let rows = db
        .prepare(
            "SELECT source, uses, last_used FROM recall_docs
             WHERE kind = 'memory' AND mate_id IS NULL AND workspace = ?1",
        )?
        .query_map([n], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?, r.get(2)?))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows
        .into_iter()
        .filter_map(|(source, uses, last)| {
            Some((source.strip_prefix(&prefix)?.to_owned(), (uses, last)))
        })
        .collect())
}

/// What a pass of one project works from.
struct Survey {
    /// Every subject file, by name, with its text.
    base: BTreeMap<String, String>,
    /// The same files, newest first, with their recall use.
    subjects: Vec<Subject>,
    digest: String,
}

impl Core {
    /// Workspace `n`'s memory as a pass would see it now, with the recall
    /// index brought up to date first.
    fn survey(&self, db: &Connection, n: u32, now: i64) -> Result<Survey> {
        let dir = memory_of(&self.cfg.memory_dir, n);
        let base = read_subjects(&dir);
        recall::sync(db, &self.cfg.memory_dir)?;
        let used = usage(db, n)?;
        let mut subjects: Vec<Subject> = memory::subjects(&dir)
            .into_iter()
            .filter(|(name, _)| base.contains_key(name))
            .map(|(file, changed)| {
                let (uses, last_used) = used.get(&file).copied().unwrap_or((0, None));
                Subject {
                    summary: memory::summary(&dir.join(&file)),
                    file,
                    changed: ms(changed),
                    uses,
                    last_used,
                }
            })
            .collect();
        subjects.sort_by(|a, b| b.changed.cmp(&a.changed).then_with(|| a.file.cmp(&b.file)));
        let digest = digest(&base, &subjects, now);
        Ok(Survey {
            base,
            subjects,
            digest,
        })
    }

    /// Starts a pass for each project that is due: a week since its last
    /// one (with none yet, once a subject is a week old), something new in
    /// its memory since, and its lead working in it. Runs every hour.
    pub fn tick_memory_passes(&self, now: i64) {
        let projects: BTreeSet<u32> = {
            let inner = self.lock();
            inner
                .live
                .values()
                .filter(|l| !l.closing && l.rec.parent.is_none())
                .map(|l| l.rec.workspace)
                .collect()
        };
        for n in projects {
            if let Err(e) = self.start_pass(n, now, false) {
                tracing::warn!("couldn't start the memory pass of workspace {n}: {e}");
            }
        }
    }

    /// Runs a pass of workspace `n`'s memory now, whatever the week says
    /// (`POST /v1/workspaces/{n}/memory-pass`).
    pub fn consolidate_now(&self, n: u32) -> Result<MemoryPassView> {
        workspaces::check_n(n)?;
        self.start_pass(n, now_ms(), true)?
            .ok_or_else(|| CoreError::Internal(anyhow::anyhow!("the pass didn't start")))
    }

    /// Starts workspace `n`'s pass when it is due, or with `forced` now,
    /// and returns it. A pass not due, or waiting for its lead, is `None`;
    /// one with nothing new is stored as skipped. With `forced`, those are
    /// refused instead.
    fn start_pass(&self, n: u32, now: i64, forced: bool) -> Result<Option<MemoryPassView>> {
        let refuse = |why: String| match forced {
            true => Err(CoreError::Conflict(why)),
            false => Ok(None),
        };
        let mut inner = self.lock();
        self.drop_orphans(&inner, n)?;
        let project = workspaces::title(&inner.db, n);
        let last = last(&inner.db, n)?;
        if let Some((_, state, _, at)) = &last {
            if matches!(state, MemoryPassState::Running | MemoryPassState::Proposed) {
                return refuse(format!(
                    "the last pass of {project}'s memory is still open: answer it first"
                ));
            }
            if !forced && now - at < PASS_EVERY_MS {
                return Ok(None);
            }
        }
        let folder = self.cfg.memory_dir.join("projects").join(n.to_string());
        let dir = folder.join("memory");
        // A project's first pass waits until a subject is a week old.
        let oldest = memory::subjects(&dir).iter().map(|(_, t)| ms(*t)).min();
        if last.is_none() && !forced && oldest.is_none_or(|t| now - t < PASS_EVERY_MS) {
            return Ok(None);
        }
        let Some(l) = lead(&inner, n) else {
            return refuse(format!("{project} has no mate to lead the pass"));
        };
        let lead_id = l.rec.id.clone();
        if sessions::runs_in(&inner.db, &l.rec) != n {
            return refuse(format!(
                "{}, {project}'s lead, is working in another workspace now",
                l.label()
            ));
        }
        let Survey {
            base,
            subjects,
            digest,
        } = self.survey(&inner.db, n, now)?;
        let nothing_new = last.as_ref().is_some_and(|(_, _, d, _)| *d == digest);
        if base.is_empty() || (nothing_new && !forced) {
            if forced {
                return refuse(format!("{project}'s memory has no subjects to tidy"));
            }
            inner.db.execute(
                "INSERT INTO memory_passes (id, workspace, mate_id, state, digest, created_at,
                                            resolved_at)
                 VALUES (?1, ?2, ?3, 'skipped', ?4, ?5, ?5)",
                params![new_id("mp"), n, lead_id, digest, now],
            )?;
            Self::audit(&inner, "memory_pass_skipped", Some(&lead_id), &project);
            return Ok(None);
        }

        // The lead's copy, made fresh from the memory.
        let copy = folder.join(STAGING);
        if copy.exists() {
            std::fs::remove_dir_all(&copy)?;
        }
        std::fs::create_dir_all(&copy)?;
        for (name, text) in &base {
            std::fs::write(copy.join(name), text)?;
        }
        let canonical = |p: &Path| p.canonicalize().unwrap_or_else(|_| p.to_path_buf());
        let text = prompt(
            &project,
            &canonical(&copy),
            &canonical(&dir),
            &subjects,
            memory::index_bytes(&dir),
            now,
        );

        let id = new_id("mp");
        inner.db.execute(
            "INSERT INTO memory_passes (id, workspace, mate_id, state, base, digest, created_at)
             VALUES (?1, ?2, ?3, 'running', ?4, ?5, ?6)",
            params![
                id,
                n,
                lead_id,
                serde_json::to_string(&base).map_err(anyhow::Error::from)?,
                digest,
                now
            ],
        )?;
        let sent = self.deliver(
            &mut inner,
            &lead_id,
            EventKind::System,
            &text,
            &[],
            None,
            None,
            Some(About::MemoryPass(id.clone())),
            None,
            now,
        );
        if let Err(e) = sent {
            inner
                .db
                .execute("DELETE FROM memory_passes WHERE id = ?1", [&id])?;
            let _ = std::fs::remove_dir_all(&copy);
            return Err(e);
        }
        Self::audit(
            &inner,
            "memory_pass",
            Some(&lead_id),
            &format!("{id} {project}"),
        );
        Ok(Some(view(&inner.db, &id)?))
    }

    /// Closes workspace `n`'s open pass when its lead is gone, so the next
    /// one isn't held up by a box nobody can answer in: a running one ends
    /// with nothing (`settle_memory_passes`), a proposed one is rejected.
    fn drop_orphans(&self, inner: &Inner, n: u32) -> Result<()> {
        let open: Vec<(String, String)> = inner
            .db
            .prepare(
                "SELECT id, mate_id FROM memory_passes
                 WHERE workspace = ?1 AND state = 'proposed'",
            )?
            .query_map([n], |r| Ok((r.get(0)?, r.get(1)?)))?
            .collect::<rusqlite::Result<_>>()?;
        for (id, mate) in open {
            if inner.live.get(&mate).is_some_and(|l| !l.closing) {
                continue;
            }
            inner.db.execute(
                "UPDATE memory_passes SET state = 'rejected', resolved_at = ?2 WHERE id = ?1",
                params![id, now_ms()],
            )?;
            Self::audit(
                inner,
                "memory_pass_reject",
                Some(&mate),
                &format!("{id}: its lead was archived"),
            );
        }
        Ok(())
    }

    /// Ends each running pass whose turn is over: its lead took the prompt
    /// and has finished its turn, or the lead or the prompt went away. The
    /// changes in the lead's copy become the proposal. A pass still running
    /// after [`RUNNING_MS`] stops its lead's turn and ends with what the
    /// copy has, so a turn stuck on an approval nobody answers doesn't hold
    /// the next pass up. From the watchdog.
    pub(super) fn settle_memory_passes(&self, now: i64) {
        let ended: Vec<(String, u32, Option<String>, bool)> = {
            let mut inner = self.lock();
            let running = inner
                .db
                .prepare(
                    "SELECT p.id, p.workspace, p.mate_id, p.base, p.created_at,
                            m.id IS NOT NULL, m.delivered_at IS NOT NULL
                     FROM memory_passes p LEFT JOIN messages m ON m.id = p.msg_id
                     WHERE p.state = 'running'",
                )
                .and_then(|mut st| {
                    st.query_map([], |r| {
                        Ok((
                            r.get::<_, String>(0)?,
                            r.get::<_, u32>(1)?,
                            r.get::<_, String>(2)?,
                            r.get::<_, Option<String>>(3)?,
                            r.get::<_, i64>(4)?,
                            r.get::<_, bool>(5)?,
                            r.get::<_, bool>(6)?,
                        ))
                    })?
                    .collect::<rusqlite::Result<Vec<_>>>()
                });
            let running = match running {
                Ok(r) => r,
                Err(e) => {
                    tracing::error!("memory passes: {e}");
                    return;
                }
            };
            let mut ended = Vec::new();
            for (id, n, mate, base, began, asked, delivered) in running {
                let Some(l) = inner.live.get(&mate).filter(|l| !l.closing) else {
                    // Its lead went away.
                    ended.push((id, n, base, false));
                    continue;
                };
                if !asked {
                    // The owner took the prompt back before it was sent.
                    ended.push((id, n, base, false));
                } else if delivered && !sessions::mid_turn(&inner, l) {
                    ended.push((id, n, base, true));
                } else if now - began >= RUNNING_MS {
                    if sessions::mid_turn(&inner, l) {
                        if let Err(e) = self.stop_turn(&mut inner, &mate, "Memory pass stopped") {
                            tracing::warn!("couldn't stop {mate}'s memory pass: {e}");
                        }
                    }
                    // A lead that never got the prompt did nothing to keep.
                    ended.push((id, n, base, delivered));
                }
            }
            ended
        };
        for (id, n, base, keep) in ended {
            if let Err(e) = self.end_pass(&id, n, base.as_deref(), keep) {
                tracing::warn!("couldn't end memory pass {id}: {e}");
            }
        }
    }

    /// Ends a running pass: with `keep`, what the lead changed in its copy
    /// becomes the proposal; otherwise, or with no change, it ends empty.
    /// The copy goes either way.
    fn end_pass(&self, id: &str, n: u32, base: Option<&str>, keep: bool) -> Result<()> {
        let folder = self.cfg.memory_dir.join("projects").join(n.to_string());
        let copy = folder.join(STAGING);
        let changes = match keep {
            true => {
                let base: BTreeMap<String, String> = base
                    .and_then(|b| serde_json::from_str(b).ok())
                    .unwrap_or_default();
                let tmp = self.cfg.data_dir.join("memory-passes").join(id);
                let found = self.changes(&tmp, &base, &read_subjects(&copy));
                let _ = std::fs::remove_dir_all(&tmp);
                found?
            }
            false => Vec::new(),
        };
        if copy.exists() {
            std::fs::remove_dir_all(&copy)?;
        }
        let mut inner = self.lock();
        let now = now_ms();
        let (state, resolved) = match changes.is_empty() {
            true => (MemoryPassState::Empty, Some(now)),
            false => (MemoryPassState::Proposed, None),
        };
        // A pass whose lead never got to it leaves no digest, so the next
        // one isn't skipped for having "nothing new".
        let n = inner.db.execute(
            "UPDATE memory_passes SET state = ?2, changes = ?3, base = NULL, resolved_at = ?4,
                    digest = CASE WHEN ?5 THEN digest ELSE '' END
             WHERE id = ?1 AND state = 'running'",
            params![
                id,
                state_str(state),
                serde_json::to_string(&changes).map_err(anyhow::Error::from)?,
                resolved,
                keep
            ],
        )?;
        if n == 0 {
            return Ok(());
        }
        let (mate, msg): (String, Option<String>) = inner.db.query_row(
            "SELECT mate_id, msg_id FROM memory_passes WHERE id = ?1",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;
        // Its prompt is over too: never sent again on a reconnect, and
        // taken out of the worker's queue, so the lead can't work from it
        // with no copy to work in.
        if let Some(msg) = &msg {
            inner.db.execute(
                "UPDATE messages SET delivered_at = COALESCE(delivered_at, ?2),
                                     answered_at = COALESCE(answered_at, ?2)
                 WHERE id = ?1",
                params![msg, now],
            )?;
            if let Some(l) = inner.live.get_mut(&mate) {
                if l.waiting.iter().any(|m| m == msg) {
                    l.send(DaemonFrame::Unqueue {
                        msg_id: msg.clone(),
                    });
                    l.waiting.retain(|m| m != msg);
                }
            }
        }
        Self::audit(
            &inner,
            "memory_pass_end",
            Some(&mate),
            &format!("{id}: {} with {} changes", state_str(state), changes.len()),
        );
        self.publish_pass(&mut inner, id)?;
        Ok(())
    }

    /// What differs between the memory the pass began from and the lead's
    /// copy, with a diff of each file.
    fn changes(
        &self,
        tmp: &Path,
        base: &BTreeMap<String, String>,
        staged: &BTreeMap<String, String>,
    ) -> Result<Vec<Change>> {
        differences(base, staged)
            .into_iter()
            .map(|(file, before, after)| {
                let kind = match (&before, &after) {
                    (None, _) => MemoryChangeKind::Added,
                    (_, None) => MemoryChangeKind::Dropped,
                    _ => MemoryChangeKind::Changed,
                };
                let diff = unified(tmp, &file, before.as_deref(), after.as_deref())?;
                Ok(Change {
                    file,
                    kind,
                    diff,
                    before,
                    after,
                })
            })
            .collect()
    }

    /// Sends the pass's prompt message again, with the pass as it stands.
    fn publish_pass(&self, inner: &mut Inner, id: &str) -> Result<()> {
        let msg: Option<String> = inner
            .db
            .query_row(
                "SELECT msg_id FROM memory_passes WHERE id = ?1",
                [id],
                |r| r.get(0),
            )
            .optional()?
            .flatten();
        let Some(msg) = msg else {
            return Ok(());
        };
        let message = inner
            .db
            .query_row(
                &format!("{SELECT_MESSAGES} WHERE m.id = ?1"),
                [&msg],
                row_to_message,
            )
            .optional()?;
        if let Some(message) = message {
            self.emit(StreamEvent::Message { message });
        }
        Ok(())
    }

    /// The owner's answer to a proposed pass (`POST /v1/memory-passes/{id}`).
    /// Accepting applies each change, when every file it touches is still
    /// as the pass found it, between two commits of the memory folder.
    /// Rejecting changes no file.
    pub fn answer_memory_pass(&self, id: &str, action: MemoryPassAction) -> Result<MemoryPassView> {
        if action == MemoryPassAction::Reject {
            let mut inner = self.lock();
            let open = proposed(&inner.db, id)?;
            inner.db.execute(
                "UPDATE memory_passes SET state = 'rejected', resolved_at = ?2 WHERE id = ?1",
                params![id, now_ms()],
            )?;
            Self::audit(&inner, "memory_pass_reject", Some(&open.mate), id);
            self.publish_pass(&mut inner, id)?;
            return Ok(view(&inner.db, id)?);
        }
        let root = &self.cfg.memory_dir;
        {
            let inner = self.lock();
            unchanged_since(root, &proposed(&inner.db, id)?)?;
        }
        // The memory as it is goes into git first.
        if let Err(e) = profiles::commit_all(root, &format!("Before memory pass {id}")) {
            tracing::warn!("couldn't commit the memory before pass {id}: {e:#}");
        }
        {
            let mut inner = self.lock();
            let open = proposed(&inner.db, id)?;
            unchanged_since(root, &open)?;
            let dir = memory_of(root, open.workspace);
            for c in &open.changes {
                match &c.after {
                    Some(text) => memory::write(&dir.join(&c.file), text)?,
                    None => match std::fs::remove_file(dir.join(&c.file)) {
                        Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e.into()),
                        _ => {}
                    },
                }
            }
            memory::project(root, open.workspace, &mut Vec::new())?;
            let now = now_ms();
            let left = self.survey(&inner.db, open.workspace, now)?;
            inner.db.execute(
                "UPDATE memory_passes SET state = 'accepted', digest = ?2, resolved_at = ?3
                 WHERE id = ?1",
                params![id, left.digest, now],
            )?;
            Self::audit(&inner, "memory_pass_accept", Some(&open.mate), id);
            self.publish_pass(&mut inner, id)?;
        }
        if let Err(e) = profiles::commit_all(root, &format!("Memory pass {id}, accepted")) {
            tracing::warn!("couldn't commit memory pass {id}: {e:#}");
        }
        Ok(view(&self.lock().db, id)?)
    }
}

/// A pass doesn't outlive ttyld, like a wrap-up: its lead's turn went with
/// it, and the copy may be half done. One still running ends with nothing
/// and no digest, its prompt closed and its copy gone.
pub(super) fn end_at_start(db: &Connection, root: &Path, now: i64) -> rusqlite::Result<()> {
    let running: Vec<(String, u32, Option<String>)> = db
        .prepare("SELECT id, workspace, msg_id FROM memory_passes WHERE state = 'running'")?
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
        .collect::<rusqlite::Result<_>>()?;
    for (id, n, msg) in running {
        db.execute(
            "UPDATE memory_passes SET state = 'empty', base = NULL, changes = '[]', digest = '',
                    resolved_at = ?2
             WHERE id = ?1",
            params![id, now],
        )?;
        db.execute(
            "UPDATE messages SET delivered_at = COALESCE(delivered_at, ?2),
                                 answered_at = COALESCE(answered_at, ?2)
             WHERE id = ?1",
            params![msg, now],
        )?;
        let _ = std::fs::remove_dir_all(root.join("projects").join(n.to_string()).join(STAGING));
    }
    Ok(())
}

/// Workspace `n`'s `memory/` folder under `root`.
fn memory_of(root: &Path, n: u32) -> PathBuf {
    root.join("projects").join(n.to_string()).join("memory")
}

/// A proposed pass, waiting for the owner.
struct Open {
    workspace: u32,
    /// Its lead.
    mate: String,
    changes: Vec<Change>,
}

/// Pass `id` while it waits for the owner, or why it can't be answered.
fn proposed(db: &Connection, id: &str) -> Result<Open> {
    let row: Option<(String, u32, String, Option<String>)> = db
        .query_row(
            "SELECT state, workspace, mate_id, changes FROM memory_passes WHERE id = ?1",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .optional()?;
    let (state, workspace, mate, changes) =
        row.ok_or_else(|| CoreError::NotFound(format!("no memory pass {id}")))?;
    match parse_state(&state) {
        MemoryPassState::Proposed => Ok(Open {
            workspace,
            mate,
            changes: changes
                .and_then(|c| serde_json::from_str(&c).ok())
                .unwrap_or_default(),
        }),
        MemoryPassState::Running => Err(CoreError::Conflict(
            "its lead is still working on it".into(),
        )),
        s => Err(CoreError::Conflict(format!(
            "it was already answered: {}",
            state_str(s)
        ))),
    }
}

/// Refuses when a file the pass changes is neither as the pass found it nor
/// as the pass leaves it: a mate wrote it since, and applying the pass would
/// lose that. One already as the pass leaves it is fine, so an accept that
/// stopped partway finishes when it is tried again.
fn unchanged_since(root: &Path, open: &Open) -> Result<()> {
    let dir = memory_of(root, open.workspace);
    let moved: Vec<&str> = open
        .changes
        .iter()
        .filter(|c| {
            let now = std::fs::read_to_string(dir.join(&c.file)).ok();
            now != c.before && now != c.after
        })
        .map(|c| c.file.as_str())
        .collect();
    if moved.is_empty() {
        return Ok(());
    }
    Err(CoreError::Conflict(format!(
        "{} changed since the pass: reject it, and the next pass starts from the memory as it is",
        moved.join(", ")
    )))
}
