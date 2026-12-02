//! The backlog (docs/PROJECTS-PHASE-5.md, 5.0): sessions an import brought
//! in from another agent, with no mate until one picks them up. Each is a
//! `backlog` session with no `mate_id` and its history as `messages` rows
//! whose `mate_id` is `''`, which no box, unread count or inbox reads, while
//! the replay and the recall row, which read by session, find them. Its
//! `imports` row keeps the agent's own id and the transcript it came from,
//! so a second import skips it or refreshes it. `native_ids` keeps every id
//! ttyl's own workers made, so an import never takes those for the owner's.

use super::*;
use ttyl_api::api::SessionState;

/// A conversation an import puts in a project's backlog: what the scan
/// found and what the import read of it.
#[derive(Debug, Clone)]
pub struct Entry {
    /// The project it goes into.
    pub workspace: u32,
    /// `claude`, `codex`, or the ACP agent's id.
    pub agent: String,
    /// The agent's own id for it.
    pub native_id: String,
    /// The folder it resumes in.
    pub folder: String,
    /// That folder no longer exists.
    pub gone: bool,
    pub title: String,
    /// The transcript's path, or `acp`.
    pub source: String,
    /// The transcript's `size:mtime_ns:dev:ino`, or the list's `updatedAt`.
    pub stamp: String,
    /// Its last turn outside ttyl (Unix ms).
    pub last_active: i64,
}

/// What an import read of a conversation's messages.
#[derive(Debug, Clone)]
pub struct History {
    /// Oldest first.
    pub messages: Vec<Said>,
    pub state: HistoryState,
}

/// One message of a history: the owner's, or the agent's reply.
#[derive(Debug, Clone)]
pub struct Said {
    pub owner: bool,
    pub text: String,
    /// Unix ms.
    pub at: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HistoryState {
    /// Every message.
    Full,
    /// Over 200: the first owner message and the latest.
    Cut,
    /// The agent couldn't load it: no messages yet, and the next import
    /// tries again.
    Pending,
}

impl HistoryState {
    fn as_str(self) -> &'static str {
        match self {
            Self::Full => "full",
            Self::Cut => "cut",
            Self::Pending => "pending",
        }
    }
}

/// What [`put`] did with a conversation.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Put {
    /// A new backlog session.
    New,
    /// Its transcript changed while it was in the backlog: its title,
    /// outcome and history were replaced.
    Refreshed,
    /// Nothing changed.
    Unchanged,
    /// A mate has it, so it is the mate's and was left alone.
    Taken,
}

/// Puts `entry` in its project's backlog with `history`, in one transaction
/// of its own, so a crash between two puts leaves whole sessions only.
///
/// A new (agent, native id) makes a `backlog` session with no mate, its
/// history (delivered and answered at their own times, and read) and its
/// `imports` row. A known one with the same stamp is unchanged, unless its
/// history was pending and this one isn't. A changed one still in the
/// backlog has its title, outcome and history replaced; a load that failed
/// again leaves it as it was, stamp included, so the next import tries
/// again. One a mate has is never touched. The outcome is the first line of
/// the last agent reply, as a wrap-up's fallback is.
pub fn put(db: &Connection, entry: &Entry, history: &History) -> rusqlite::Result<Put> {
    db.execute_batch("SAVEPOINT backlog_put")?;
    match put_rows(db, entry, history, now_ms()) {
        Ok(put) => db.execute_batch("RELEASE backlog_put").map(|()| put),
        Err(e) => {
            let _ = db.execute_batch("ROLLBACK TO backlog_put; RELEASE backlog_put");
            Err(e)
        }
    }
}

fn put_rows(db: &Connection, entry: &Entry, history: &History, now: i64) -> rusqlite::Result<Put> {
    let known: Option<(String, String, String, Option<String>)> = db
        .query_row(
            "SELECT i.session_id, i.stamp, i.history, s.mate_id
             FROM imports i JOIN sessions s ON s.id = i.session_id
             WHERE i.agent = ?1 AND i.native_id = ?2",
            params![entry.agent, entry.native_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .optional()?;
    let title = sessions::title_of(&entry.title).unwrap_or_else(|| sessions::UNTITLED.into());
    let outcome = history
        .messages
        .iter()
        .rev()
        .find(|m| !m.owner)
        .and_then(|m| wrap_up::first_line(&m.text));
    let (id, put) = match known {
        Some((_, _, _, Some(_))) => return Ok(Put::Taken),
        Some((_, stamp, was, None))
            if history.state == HistoryState::Pending
                || stamp == entry.stamp && was != HistoryState::Pending.as_str() =>
        {
            return Ok(Put::Unchanged)
        }
        Some((id, ..)) => {
            db.execute("DELETE FROM messages WHERE session_id = ?1", [&id])?;
            db.execute(
                "UPDATE sessions SET title = ?2, outcome = ?3, cwd = ?4, updated_at = ?5
                 WHERE id = ?1",
                params![id, title, outcome, entry.folder, entry.last_active],
            )?;
            db.execute(
                "UPDATE imports SET source = ?2, stamp = ?3, history = ?4, folder = ?5, gone = ?6,
                                    last_active = ?7
                 WHERE session_id = ?1",
                params![
                    id,
                    entry.source,
                    entry.stamp,
                    history.state.as_str(),
                    entry.folder,
                    entry.gone,
                    entry.last_active
                ],
            )?;
            (id, Put::Refreshed)
        }
        None => {
            let id = new_id("se");
            let began = history.messages.first().map_or(entry.last_active, |m| m.at);
            db.execute(
                "INSERT INTO sessions (id, workspace, mate_id, title, state, agent, native_id, cwd,
                                       outcome, created_at, updated_at)
                 VALUES (?1, ?2, NULL, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
                params![
                    id,
                    entry.workspace,
                    title,
                    SessionState::Backlog.as_str(),
                    entry.agent,
                    entry.native_id,
                    entry.folder,
                    outcome,
                    began,
                    entry.last_active
                ],
            )?;
            db.execute(
                "INSERT INTO imports (session_id, agent, native_id, source, stamp, history, folder,
                                      gone, last_active, imported_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
                params![
                    id,
                    entry.agent,
                    entry.native_id,
                    entry.source,
                    entry.stamp,
                    history.state.as_str(),
                    entry.folder,
                    entry.gone,
                    entry.last_active,
                    now
                ],
            )?;
            (id, Put::New)
        }
    };
    // Numbered within the session: no box shows them, and a pickup
    // renumbers them after the mate's own (core/sessions.rs, `move_rows`).
    let mut said = db.prepare_cached(
        "INSERT INTO messages (id, seq, mate_id, role, kind, text, created_at, delivered_at,
                               answered_at, read, session_id)
         VALUES (?1, ?2, '', ?3, 'chat', ?4, ?5, ?6, ?6, 1, ?7)",
    )?;
    for (n, m) in history.messages.iter().enumerate() {
        let (role, done) = match m.owner {
            true => ("user", Some(m.at)),
            false => ("mate", None),
        };
        said.execute(params![new_id("m"), n + 1, role, m.text, m.at, done, id])?;
    }
    Ok(put)
}

/// Keeps an id one of ttyl's own workers made or took up (a `native_id`
/// frame), which the scan never imports.
pub(super) fn note_native_id(db: &Connection, agent: &str, id: &str) -> Result<(), String> {
    let fits = |s: &str, max: usize| {
        !s.trim().is_empty() && s.len() <= max && !s.chars().any(char::is_control)
    };
    if !fits(agent, 64) || !fits(id, 256) {
        return Err("that isn't an agent's own session id".into());
    }
    db.execute(
        "INSERT OR IGNORE INTO native_ids (agent, native_id) VALUES (?1, ?2)",
        params![agent, id],
    )
    .map_err(|e| format!("couldn't keep that id: {e}"))?;
    Ok(())
}
