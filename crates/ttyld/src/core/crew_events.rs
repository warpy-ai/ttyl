//! The Crew event log (#559): one ordered log per workspace of what the
//! team did (handoffs, claims, replies, statuses, pull requests, CI,
//! merges, asks), and a cursor per (workspace, mate) so a reader, a new
//! session or a pickup, continues from where the mate last read.
//!
//! Nothing is written unless `factory::crew_on`, so it ships dark with the
//! flag. Retention: an event goes once it is over 30 days old, or when it is
//! past the newest 10,000 of its workspace *and* every mate's cursor has
//! passed it. An event some cursor hasn't reached yet stays until it is 30
//! days old.

use rusqlite::{params, Connection, OptionalExtension};
use ttyl_api::api::{CrewEvent, CrewEvents, CrewToday};

use super::{factory, now_ms, truncate, Core, Result};

pub(super) const KEEP_EVENTS: i64 = 10_000;
pub(super) const KEEP_MS: i64 = 30 * 86_400_000;
/// Longest page one read returns.
const MAX_PAGE: u32 = 500;
/// Longest detail kept per event.
const MAX_DETAIL: usize = 300;

/// Appends an event to workspace `n`'s log when Crew is on there.
pub(super) fn record(
    db: &Connection,
    n: u32,
    kind: &str,
    mate_id: Option<&str>,
    run: Option<&str>,
    detail: &str,
) {
    if !factory::crew_on(db, n) {
        return;
    }
    let now = now_ms();
    let ok = db
        .execute(
            "INSERT INTO crew_event_seq (workspace, last) VALUES (?1, 1)
             ON CONFLICT(workspace) DO UPDATE SET last = last + 1",
            [n],
        )
        .and_then(|_| {
            db.execute(
                "INSERT INTO crew_events (workspace, seq, at, kind, mate_id, run, detail)
                 SELECT ?1, last, ?2, ?3, ?4, ?5, ?6 FROM crew_event_seq WHERE workspace = ?1",
                params![
                    n,
                    now,
                    kind,
                    mate_id,
                    run,
                    truncate(detail.trim(), MAX_DETAIL)
                ],
            )
        });
    if ok.is_ok() {
        prune(db, n, now);
        super::router_chat::note_event(db, n, kind, mate_id, run, detail);
    }
}

/// `record` for an event of mate `mate_id`, in the workspace it works in.
pub(super) fn record_for(
    db: &Connection,
    mate_id: &str,
    kind: &str,
    run: Option<&str>,
    detail: &str,
) {
    let n: Option<u32> = db
        .query_row(
            "SELECT workspace FROM mates WHERE id = ?1",
            [mate_id],
            |r| r.get(0),
        )
        .optional()
        .ok()
        .flatten();
    if let Some(n) = n {
        record(db, n, kind, Some(mate_id), run, detail);
    }
}

/// The log kind an audit entry becomes, if any. One hook in `Core::audit`
/// covers the merge cards, asks and pull-request wakes.
pub(super) fn kind_of_audit(kind: &str) -> Option<&'static str> {
    match kind {
        "merge_request" | "merge_approved" | "merged" | "merge_declined" | "merge_failed" => {
            Some("merge")
        }
        "approval_request" => Some("ask"),
        "pr_watch_wake" => Some("pr"),
        _ => None,
    }
}

/// Drops what retention allows in workspace `n`.
fn prune(db: &Connection, n: u32, now: i64) {
    let _ = db.execute(
        "DELETE FROM crew_events WHERE workspace = ?1 AND at < ?2",
        params![n, now - KEEP_MS],
    );
    // A cursor nobody has read through for as long as events are kept belongs
    // to a session or mate that is gone: it must not pin retention (#710). If
    // it comes back it starts from the oldest event left.
    let _ = db.execute(
        "DELETE FROM crew_cursors WHERE workspace = ?1 AND updated_at < ?2",
        params![n, now - KEEP_MS],
    );
    super::crew_touches::prune(db, n, now);
    // Past the newest KEEP_EVENTS, and behind every cursor.
    let last: i64 = db
        .query_row(
            "SELECT last FROM crew_event_seq WHERE workspace = ?1",
            [n],
            |r| r.get(0),
        )
        .unwrap_or(0);
    let floor = last - KEEP_EVENTS;
    if floor <= 0 {
        return;
    }
    let _ = db.execute(
        "DELETE FROM crew_events
         WHERE workspace = ?1 AND seq <= ?2
           AND seq <= COALESCE((SELECT MIN(seq) FROM crew_cursors WHERE workspace = ?1), ?2)",
        params![n, floor],
    );
}

impl Core {
    /// What workspace `n`'s log holds since `since` (ms): runs the router
    /// queued into the map, results mates returned with `complete`, and
    /// merges.
    pub fn crew_today(&self, n: u32, since: i64) -> Result<CrewToday> {
        let inner = self.lock();
        let (routed, returned, merged) = inner.db.query_row(
            "SELECT
                 COUNT(*) FILTER (WHERE kind = 'handoff' AND mate_id IS NULL
                                    AND detail LIKE 'router to stage %'),
                 COUNT(*) FILTER (WHERE kind = 'claim_done' AND run IS NOT NULL
                                    AND detail NOT IN (?3, ?4)),
                 COUNT(*) FILTER (WHERE kind = 'merge' AND detail LIKE 'merged:%')
             FROM crew_events WHERE workspace = ?1 AND at >= ?2",
            params![
                n,
                since,
                super::crew_claims::DIRECT_ENDED,
                super::crew_tasks::PR_SETTLED
            ],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )?;
        Ok(CrewToday {
            since,
            routed,
            returned,
            merged,
        })
    }

    /// Events of workspace `n` after `after` (a peek, no cursor moves), or
    /// with `mate` and no `after` after that mate's cursor, which then moves
    /// to the last event returned. Oldest first, at most `limit`.
    pub fn crew_events(
        &self,
        n: u32,
        mate: Option<&str>,
        after: Option<i64>,
        limit: u32,
    ) -> Result<CrewEvents> {
        self.crew_events_in(n, mate, None, after, limit)
    }

    /// As [`Core::crew_events`], with the cursor of `session` of the mate
    /// (#658): each session of a mate reads on its own, so one lane doesn't
    /// consume another's events. No session is the mate's default one.
    pub fn crew_events_in(
        &self,
        n: u32,
        mate: Option<&str>,
        session: Option<&str>,
        after: Option<i64>,
        limit: u32,
    ) -> Result<CrewEvents> {
        let session = session.unwrap_or("");
        let inner = self.lock();
        let db = &inner.db;
        let from = match (after, mate) {
            (Some(a), _) => a.max(0),
            (None, Some(m)) => db
                .query_row(
                    "SELECT seq FROM crew_cursors
                     WHERE workspace = ?1 AND mate_id = ?2 AND session = ?3",
                    params![n, m, session],
                    |r| r.get(0),
                )
                .optional()?
                .unwrap_or(0),
            (None, None) => 0,
        };
        let take = i64::from(limit.clamp(1, MAX_PAGE));
        let mut events: Vec<CrewEvent> = db
            .prepare(
                "SELECT seq, at, kind, mate_id, run, detail FROM crew_events
                 WHERE workspace = ?1 AND seq > ?2 ORDER BY seq LIMIT ?3",
            )?
            .query_map(params![n, from, take + 1], |r| {
                Ok(CrewEvent {
                    seq: r.get(0)?,
                    at: r.get(1)?,
                    kind: r.get(2)?,
                    mate_id: r.get(3)?,
                    run: r.get(4)?,
                    detail: r.get(5)?,
                })
            })?
            .collect::<rusqlite::Result<_>>()?;
        let more = events.len() as i64 > take;
        events.truncate(take as usize);
        let cursor = events.last().map_or(from, |e| e.seq);
        if let (None, Some(m)) = (after, mate) {
            // Never moves back: a stale read must not undo a newer one.
            db.execute(
                "INSERT INTO crew_cursors (workspace, mate_id, session, seq, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5)
                 ON CONFLICT(workspace, mate_id, session) DO UPDATE
                   SET seq = MAX(seq, excluded.seq), updated_at = excluded.updated_at",
                params![n, m, session, cursor, now_ms()],
            )?;
        }
        Ok(CrewEvents {
            workspace: n,
            events,
            cursor,
            more,
        })
    }
}
