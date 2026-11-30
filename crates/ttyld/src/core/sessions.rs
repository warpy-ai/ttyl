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
            (SELECT m.text FROM messages m WHERE m.session_id = s.id AND m.kind != 'system'
             ORDER BY m.seq DESC LIMIT 1)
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

/// A new session of the mate's. The caller makes it the mate's current one.
pub(super) fn start(db: &Connection, mate: &Record, at: i64) -> rusqlite::Result<String> {
    let id = new_id("se");
    db.execute(
        "INSERT INTO sessions (id, workspace, mate_id, title, state, agent, created_at,
                               updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7)",
        params![
            id,
            mate.workspace,
            mate.id,
            NEW_TITLE,
            SessionState::Active.as_str(),
            crate::agents::agent_of(mate.model.as_deref()).id,
            at
        ],
    )?;
    Ok(id)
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

/// What follows a mate into its current session.
pub(super) enum Follow {
    /// Open or closed: `active` or `done`.
    State(SessionState),
    /// The agent its model runs on.
    Agent(&'static str),
    Workspace(u32),
}

impl Core {
    /// Sets the mate's current session aside as `waiting`, with the agent's
    /// own id for it, and moves the mate to session `to`, or to a new one.
    /// The worker restarts. On the same agent, in the same folder, it
    /// resumes `to`'s own conversation; otherwise it gets `to`'s last
    /// messages, and the switch-agent brief when `to` ran on another agent.
    pub fn switch_session(&self, mate_id: &str, to: Option<&str>) -> Result<SessionView> {
        if let Some(to) = to {
            let inner = self.lock();
            open_live(&inner, mate_id)?;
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
        self.restart_with(mate_id, |inner, spec| self.swap(inner, mate_id, to, spec))?;
        let inner = self.lock();
        let current = inner.db.query_row(
            &format!("{SELECT_SESSIONS} WHERE s.id = (SELECT session_id FROM mates WHERE id = ?1)"),
            [mate_id],
            row_to_session,
        )?;
        Ok(current)
    }

    /// [`Core::switch_session`] while the worker is stopped: steps 1 to 3
    /// of docs/PROJECTS-PHASE-2.md, "The data shape".
    fn swap(
        &self,
        inner: &mut Inner,
        mate_id: &str,
        to: Option<&str>,
        spec: &crate::engine::LaunchSpec,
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
        let (next, context) = match to {
            None => (start(&tx, &rec, now)?, Context::Native),
            Some(to) => {
                let (was_on, id, ran_in): (String, Option<String>, Option<String>) = tx.query_row(
                    "SELECT agent, native_id, cwd FROM sessions WHERE id = ?1",
                    [to],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )?;
                tx.execute(
                    "UPDATE sessions SET state = ?2, agent = ?3 WHERE id = ?1",
                    params![to, SessionState::Active.as_str(), agent],
                )?;
                let context = match id {
                    Some(id) if was_on == agent && ran_in.as_deref() == Some(cwd.as_str()) => {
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
                                spec,
                                &Self::prs_of(inner, mate_id),
                            )),
                        }
                    }
                    _ => Context::Replay { brief: None },
                };
                (to.to_owned(), context)
            }
        };
        if matches!(context, Context::Replay { .. }) || to.is_none() {
            match std::fs::remove_file(&file) {
                Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e.into()),
                _ => {}
            }
        }
        tx.execute(
            "UPDATE mates SET session_id = ?2 WHERE id = ?1",
            params![mate_id, next],
        )?;
        // What the owner sent that the old session never got goes to the new one.
        tx.execute(
            "UPDATE messages SET session_id = ?2
             WHERE mate_id = ?1 AND role = 'user' AND delivered_at IS NULL",
            params![mate_id, next],
        )?;
        tx.commit()?;
        Self::audit(
            inner,
            "session_switch",
            Some(mate_id),
            &format!("{saved} → {next}"),
        );
        self.publish_session_id(inner, &saved)?;
        self.publish_session(inner, mate_id)?;
        let view = Self::view(inner, open_live(inner, mate_id)?);
        self.emit(StreamEvent::Mate { mate: view });
        Ok(context)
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

    fn publish_session_id(&self, inner: &Inner, id: &str) -> rusqlite::Result<()> {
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
            SessionState::Done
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
    tx.commit()
}
