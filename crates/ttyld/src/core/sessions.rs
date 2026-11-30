//! Sessions: each piece of a mate's work, saved so it can be listed and
//! later cleared and resumed (docs/PROJECTS-PHASE-2.md). For now every
//! mate has exactly one, `mates.session_id`, and every message carries the
//! session it was said in. Runs group the sessions of one chain of
//! handoffs; a run's id is the `run` its handoffs and messages carry.

use super::*;
use ttyl_api::api::SessionState;

/// A migrated session's title when its mate never got an owner message.
const UNTITLED: &str = "Untitled";
const MAX_TITLE: usize = 60;

/// A title from what the owner said: one line, at most 60 characters.
fn title_of(text: &str) -> Option<String> {
    let line = text.split_whitespace().collect::<Vec<_>>().join(" ");
    (!line.is_empty()).then(|| truncate(&line, MAX_TITLE))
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
