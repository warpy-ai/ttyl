//! Sessions: each piece of a mate's work, saved so it can be listed and
//! later cleared and resumed (docs/PROJECTS.md, "Session"). A mate works in
//! one current session, `mates.session_id`, and every message carries the
//! session it was said in. Clearing the mate sets its session aside as
//! `waiting` and starts a new one; resuming brings a waiting one back
//! ([`Core::switch_session`]). Runs group the sessions of one chain of
//! handoffs. A run's id is the `run` its handoffs and messages carry.

use super::*;
use ttyl_api::api::{SessionState, SessionView};

/// A new session's title until the owner's first chat message names it.
const NEW_TITLE: &str = "New session";
/// A migrated session's title when its mate never got an owner message.
const UNTITLED: &str = "Untitled";
const MAX_TITLE: usize = 60;
const MAX_LAST_MESSAGE: usize = 120;

/// A title from what the owner said: one line, at most 60 characters.
fn title_of(text: &str) -> Option<String> {
    let line = text.split_whitespace().collect::<Vec<_>>().join(" ");
    (!line.is_empty()).then(|| truncate(&line, MAX_TITLE))
}

/// The columns [`row_to_session`] reads, in its order.
const SELECT_SESSIONS: &str =
    "SELECT s.id, s.title, s.state, s.agent, s.mate_id, s.run_id, s.updated_at,
            (SELECT m.text FROM messages m
             WHERE m.session_id = s.id AND m.kind NOT IN ('system', 'wrap_up', 'memory_pass')
             ORDER BY m.seq DESC LIMIT 1),
            s.outcome, s.workspace
     FROM sessions s";

fn row_to_session(r: &rusqlite::Row<'_>) -> rusqlite::Result<SessionView> {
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
                               updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8)",
        params![
            id,
            workspace,
            mate.id,
            run_id,
            title,
            state.as_str(),
            crate::agents::agent_of(mate.model.as_deref()).id,
            at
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
/// mate's current session.
pub(super) fn hand_over(db: &Connection, mate_id: &str, run: &str) -> rusqlite::Result<()> {
    db.execute(
        "UPDATE sessions SET state = ?3,
                run_id = CASE WHEN run_id IS NULL AND NOT EXISTS
                                   (SELECT 1 FROM sessions s WHERE s.mate_id = ?1 AND s.run_id = ?2)
                              THEN ?2 ELSE run_id END
         WHERE id = (SELECT session_id FROM mates WHERE id = ?1)",
        params![mate_id, run, SessionState::Waiting.as_str()],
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
        open_live(&self.lock(), mate_id)?;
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
    /// workspace of the session it moves to.
    pub(super) fn swap(
        &self,
        inner: &mut Inner,
        mate_id: &str,
        to: &To,
        spec: &mut crate::engine::LaunchSpec,
    ) -> Result<Context> {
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
        let next = match to {
            To::New(n) => start(&tx, &rec, rec.starts_in(*n), now, Start::Current)?,
            To::Session(to) => to.clone(),
        };
        let workspace: u32 = tx.query_row(
            "SELECT workspace FROM sessions WHERE id = ?1",
            [&next],
            |r| r.get(0),
        )?;
        let launch = self.launch_in(inner, &rec, workspace)?;
        let context = match to {
            To::New(_) => Context::Native,
            To::Session(to) => {
                let (was_on, id, ran_in): (String, Option<String>, Option<String>) = tx.query_row(
                    "SELECT agent, native_id, cwd FROM sessions WHERE id = ?1",
                    [to],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )?;
                tx.execute(
                    "UPDATE sessions SET state = ?2, agent = ?3 WHERE id = ?1",
                    params![to, SessionState::Active.as_str(), agent],
                )?;
                match id {
                    Some(id)
                        if was_on == agent && ran_in == Some(launch.cwd.display().to_string()) =>
                    {
                        std::fs::create_dir_all(&spec.sdk_home)?;
                        std::fs::write(&file, &id)?;
                        Context::Native
                    }
                    _ if was_on != agent => {
                        let label = |a: &str| {
                            crate::agents::by_id(a).map_or(a.to_owned(), |x| x.label.into())
                        };
                        Context::Replay {
                            brief: Some(super::switch::brief(
                                &label(&was_on),
                                &label(agent),
                                &launch,
                                &Self::prs_of(inner, mate_id),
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
        for id in &moved {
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
    pub(super) fn switch_due(&self, only: Option<&str>) {
        let due: Vec<(String, String)> = {
            let inner = self.lock();
            let now = now_ms();
            inner
                .live
                .values()
                .filter(|l| !l.closing && l.wrap_up.is_none() && only.is_none_or(|m| m == l.rec.id))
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
        workspaces::check_n(n)?;
        let inner = self.lock();
        let mut stmt = inner.db.prepare(&format!(
            "{SELECT_SESSIONS} WHERE s.workspace = ?1 AND s.updated_at < ?2
             ORDER BY s.updated_at DESC, s.id LIMIT ?3"
        ))?;
        let out = stmt
            .query_map(
                params![n, before.unwrap_or(i64::MAX), limit.min(500)],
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
