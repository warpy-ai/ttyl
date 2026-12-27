//! Leased claims (#561): who holds a run's stage in a Crew workspace.
//!
//! A take (direct or from the queue) writes a claim: the mate's session, a
//! lease and an epoch. The epoch only goes up per run (`crew_epoch`), so a
//! worker holding an older one is stale. ttyld renews the lease itself while
//! the mate is in a turn or waiting on the owner; a mate that sits idle for
//! [`IDLE_GRACE_MS`] without handing off or completing loses a queued
//! claim and sends its work back as rework, stopping any active turn. The
//! message that brings a stage's work says it must be closed, and a mate that
//! stops with it open is reminded after [`REMIND_MS`].
//! Direct handoffs complete quietly when they expire. A claim that waits on
//! the owner, a merge, CI, other tasks or a time neither lapses nor holds its
//! mate (core/crew_waits.rs).
//!
//! The worker carries the epoch it was given (in the event's meta) and sends
//! it with `handoff`, `complete` and `request_merge`; [`fence`] refuses a
//! stale one with an error the worker sees. `git push` never passes through
//! ttyld, so a hook in the channel only blocks it on a best-effort basis.
//!
//! States: `ready`, `waiting` and `blocked` are the queue's side (`waiting`
//! and `blocked` arrive with `needs`, #562); a claim is `claimed`,
//! `completed`, `failed` or `canceled`. Only a workspace with Crew on gets
//! claims, so this ships dark.

use rusqlite::{params, Connection, OptionalExtension};

use super::crew_queue::{AFFINITY_MS, RELEASED, REWORK};
use super::crew_review_ci::{self, Parked};
use super::crew_tasks::{self, Outcome};
use super::factory::Handing;
use super::{crew, crew_events, now_ms, truncate, Core, Status};

/// How long a lease runs past the last tick that saw its mate busy.
pub(super) const LEASE_MS: i64 = 120_000;
/// How long a mate may sit idle holding a claim before it expires.
pub(super) const IDLE_GRACE_MS: i64 = 10 * 60_000;
/// How long a mate may be done with its turn, its claim still open, before
/// ttyld asks it to close it.
pub(super) const REMIND_MS: i64 = 20_000;
/// Why a claim ended when its open mate sat idle on it.
pub(super) const LAPSED: &str = "idle past the grace without a handoff or complete";
const TICK_KEY: &str = "crew_claims_tick";
/// When the last tick gap (a sleep, or ttyld down) ended.
const GAP_KEY: &str = "crew_claims_gap";

/// A claim that ends before its mate finished (`lose_claim`).
pub(super) struct Lost<'a> {
    pub id: &'a str,
    pub ws: u32,
    pub run: &'a str,
    pub stage: &'a str,
    pub role: &'a str,
    pub mate: &'a str,
    pub epoch: i64,
    pub is_live: bool,
}

/// A claim held on a run, for the owner's buttons.
struct Held {
    id: String,
    ws: u32,
    stage: String,
    role: String,
    mate: String,
    epoch: i64,
    task: String,
}

fn claimed_on(db: &Connection, run: &str) -> Vec<Held> {
    db.prepare(
        "SELECT id, workspace, stage, role, mate_id, epoch, task FROM crew_claims
         WHERE run = ?1 AND state = 'claimed' ORDER BY claimed_at, rowid",
    )
    .and_then(|mut s| {
        s.query_map([run], |r| {
            Ok(Held {
                id: r.get(0)?,
                ws: r.get(1)?,
                stage: r.get(2)?,
                role: r.get(3)?,
                mate: r.get(4)?,
                epoch: r.get(5)?,
                task: r.get(6)?,
            })
        })
        .map(|rows| rows.flatten().collect())
    })
    .unwrap_or_default()
}

/// The claim a mate works on now: `(epoch, run, stage)`. That is the one of
/// the session it is in. One that waits in another session isn't it, nor is one
/// whose task the mate hasn't been told yet: it ends its last session first, and
/// a `complete` or handoff from there is not about the next task.
pub(super) fn held(db: &Connection, mate_id: &str) -> Option<(i64, String, String)> {
    held_on(db, mate_id, None)
}

/// Whether `mate_id` holds a stage or a queued review handoff's source claim.
/// Ordinary direct handoffs (#675) leave the mate free to take queued work,
/// and so does a claim that waits (core/crew_waits.rs).
pub(super) fn holds_stage(db: &Connection, mate_id: &str) -> bool {
    db.query_row(
        "SELECT 1 FROM crew_claims src WHERE mate_id = ?1 AND state = 'claimed'
           AND wait_kind IS NULL AND (stage <> ?2 OR EXISTS (
             SELECT 1 FROM crew_review_ci WHERE claim_id = src.id AND review_task IS NULL
           ))",
        params![mate_id, DIRECT],
        |_| Ok(()),
    )
    .optional()
    .ok()
    .flatten()
    .is_some()
}

/// A claim `mate_id` holds that doesn't wait: `(run, stage)`.
pub(super) fn working(db: &Connection, mate_id: &str) -> Option<(String, String)> {
    db.query_row(
        "SELECT run, stage FROM crew_claims
         WHERE mate_id = ?1 AND state = 'claimed' AND wait_kind IS NULL
         ORDER BY (stage = 'direct'), claimed_at DESC, rowid DESC LIMIT 1",
        [mate_id],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )
    .optional()
    .ok()
    .flatten()
}

/// The stage work `mate_id` holds and could be working on: `(stage, task)`.
pub(super) fn open_task(db: &Connection, mate_id: &str) -> Option<(String, String)> {
    db.query_row(
        "SELECT stage, task FROM crew_claims
         WHERE mate_id = ?1 AND state = 'claimed' AND wait_kind IS NULL AND stage <> ?2
         ORDER BY claimed_at DESC, rowid DESC LIMIT 1",
        params![mate_id, DIRECT],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )
    .optional()
    .ok()
    .flatten()
}

/// What goes after the message that hands `mate_id` the stage it holds on
/// `run`: an answer alone leaves the stage with it. A handoff straight to a
/// mate closes by itself and says nothing.
pub(super) fn closing_note(db: &Connection, mate_id: &str, run: &str) -> Option<String> {
    let (_, _, stage) = held_on(db, mate_id, Some(run))?;
    (stage != DIRECT).then(|| {
        format!(
            "\n\n(From ttyl: you hold this task in crew stage `{stage}` until you close it, and \
             get no other work before that. Your answer doesn't close it. When it is done, hand \
             it on with `handoff` if a next stage or mate needs it, or else call ttyl's \
             `complete` tool, before you end your turn.)"
        )
    })
}

/// Whether a claim bound to `session` is in the session `mate_id` is in.
/// Unbound on either side (not yet bound, or no session) counts as the same.
pub(super) fn in_session(db: &Connection, mate_id: &str, session: Option<&str>) -> bool {
    let current = super::wrap_up::current_session(db, mate_id).ok().flatten();
    match (session, &current) {
        (Some(s), Some(c)) => s == c,
        _ => true,
    }
}

/// The claim a mate holds on `run`; with `None`, the one it works on now
/// (see [`held`]).
pub(super) fn held_on(
    db: &Connection,
    mate_id: &str,
    run: Option<&str>,
) -> Option<(i64, String, String)> {
    db.query_row(
        "SELECT c.epoch, c.run, c.stage FROM crew_claims c LEFT JOIN mates m ON m.id = c.mate_id
         WHERE c.mate_id = ?1 AND c.state = 'claimed' AND (?2 IS NULL OR c.run = ?2)
           AND (?2 IS NOT NULL OR c.session_id IS NULL OR c.session_id IS m.session_id
                OR (c.wait_kind IS NULL AND NOT EXISTS (
                      SELECT 1 FROM messages w WHERE w.session_id = c.session_id
                        AND w.run = c.run AND w.role = 'user' AND w.kind = 'handoff'
                        AND w.delivered_at IS NULL)))
         ORDER BY (c.session_id IS NOT NULL AND c.session_id IS m.session_id) DESC,
                  (c.wait_kind IS NOT NULL), (c.stage = 'direct'), c.claimed_at DESC, c.rowid DESC
         LIMIT 1",
        params![mate_id, run],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
    )
    .optional()
    .ok()
    .flatten()
}

/// The epoch of the claim `mate_id` holds on `run`, for the event that
/// delivers the work.
pub(super) fn epoch_for(db: &Connection, mate_id: &str, run: &str) -> Option<i64> {
    db.query_row(
        "SELECT epoch FROM crew_claims WHERE mate_id = ?1 AND run = ?2 AND state = 'claimed'",
        params![mate_id, run],
        |r| r.get(0),
    )
    .optional()
    .ok()
    .flatten()
}

/// The newest claim of the session `mate_id` is in, when it was canceled
/// (expired or superseded): `(run, epoch)`.
fn lost_in_session(db: &Connection, mate_id: &str) -> Option<(String, i64)> {
    let session = super::wrap_up::current_session(db, mate_id)
        .ok()
        .flatten()?;
    let (state, run, epoch): (String, String, i64) = db
        .query_row(
            "SELECT state, run, epoch FROM crew_claims WHERE session_id = ?1
             ORDER BY claimed_at DESC, rowid DESC LIMIT 1",
            [&session],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()
        .ok()
        .flatten()?;
    (state == "canceled").then_some((run, epoch))
}

/// The claim's session, once the work is delivered (the session of the run
/// exists then, not when the claim is written).
pub(super) fn bind_session(db: &Connection, mate_id: &str, run: &str) {
    let _ = db.execute(
        "UPDATE crew_claims SET session_id = (SELECT id FROM sessions WHERE mate_id = ?1 AND run_id = ?2)
         WHERE mate_id = ?1 AND run = ?2 AND state = 'claimed'",
        params![mate_id, run],
    );
}

/// Whether `mate_id` handed work on in `run` since it claimed (a later
/// handoff of its own): then its claim isn't lost work to redo (#921).
fn handed_on(db: &Connection, mate_id: &str, run: &str, since: i64) -> bool {
    db.query_row(
        "SELECT EXISTS (SELECT 1 FROM crew_claims WHERE from_id = ?1 AND run = ?2 AND claimed_at >= ?3)
             OR EXISTS (SELECT 1 FROM crew_queue WHERE from_id = ?1 AND run = ?2 AND handed_at >= ?3)",
        params![mate_id, run, since],
        |r| r.get(0),
    )
    .unwrap_or(false)
}

/// Whether `session` is over: gone, done or archived. A wrap-up only means the
/// session paused (every switch and idle sleep wraps up), not that the work
/// was delivered, so it doesn't end a claim.
fn session_over(db: &Connection, session: &str) -> bool {
    db.query_row(
        "SELECT state IN ('done', 'archived') FROM sessions WHERE id = ?1",
        [session],
        |r| r.get(0),
    )
    .optional()
    .ok()
    .is_some_and(|o| o.unwrap_or(true))
}

/// A claim whose work was never delivered is called off.
pub(super) fn cancel(db: &Connection, mate_id: &str, run: &str, reason: &str) {
    end(db, mate_id, Some(run), "failed", "ready", reason);
}

/// Ends the claims `mate_id` holds (all it works on, or those on `run`,
/// waiting or not) as `state`, and the tasks they held as `task_state`: their dependents move
/// on, or are blocked.
fn end(
    db: &Connection,
    mate_id: &str,
    run: Option<&str>,
    state: &str,
    task_state: &str,
    reason: &str,
) -> usize {
    let tasks: Vec<(u32, Option<String>)> = db
        .prepare(
            "SELECT workspace, task_id FROM crew_claims
             WHERE mate_id = ?1 AND state = 'claimed'
               AND (run = ?2 OR (?2 IS NULL AND wait_kind IS NULL))",
        )
        .and_then(|mut s| {
            s.query_map(params![mate_id, run], |r| Ok((r.get(0)?, r.get(1)?)))
                .map(|rows| rows.flatten().collect())
        })
        .unwrap_or_default();
    let n = db
        .execute(
            "UPDATE crew_claims SET state = ?3, ended_at = ?4, reason = ?5
             WHERE mate_id = ?1 AND state = 'claimed'
               AND (run = ?2 OR (?2 IS NULL AND wait_kind IS NULL))",
            params![mate_id, run, state, now_ms(), reason],
        )
        .unwrap_or(0);
    for (ws, task) in tasks {
        if let Some(t) = task {
            crew_tasks::ended(db, ws, &t, task_state, reason);
        }
    }
    n
}

/// `h` was taken by `mate_id` at `stage`: a new claim with the next epoch of
/// the run. A claim the mate held before is over (it is free to take work),
/// and one still held on this stage by someone else is superseded. Returns
/// the epoch, `None` when Crew is off.
pub(super) fn take(
    db: &Connection,
    h: &Handing,
    stage: &str,
    role: &str,
    mate_id: &str,
    task_id: Option<&str>,
) -> Option<i64> {
    if !super::factory::crew_on(db, h.workspace) {
        return None;
    }
    let now = now_ms();
    if end(db, mate_id, None, "completed", "completed", "took new work") > 0 {
        crew_events::record_for(db, mate_id, "claim_done", None, "moved on to new work");
    }
    // Another claim on this stage of the run is replaced, unless it holds
    // another task: slices of one run work side by side.
    let superseded: Vec<(u32, Option<String>)> = db
        .prepare(
            "SELECT workspace, task_id FROM crew_claims
             WHERE workspace = ?1 AND run = ?2 AND stage = ?3 AND state = 'claimed'
               AND (task_id IS NULL OR ?4 IS NULL OR task_id = ?4)",
        )
        .and_then(|mut s| {
            s.query_map(params![h.workspace, h.run, stage, task_id], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })
            .map(|rows| rows.flatten().collect())
        })
        .unwrap_or_default();
    let _ = db.execute(
        "UPDATE crew_claims SET state = 'canceled', ended_at = ?4, reason = 'superseded'
         WHERE workspace = ?1 AND run = ?2 AND stage = ?3 AND state = 'claimed'
           AND (task_id IS NULL OR ?5 IS NULL OR task_id = ?5)",
        params![h.workspace, h.run, stage, now, task_id],
    );
    for (ws, old) in superseded {
        // The same task taken again is not a task that ended; another one
        // that was replaced is.
        if let Some(old) = old.filter(|o| Some(o.as_str()) != task_id) {
            crew_tasks::ended(db, ws, &old, "canceled", "superseded");
        }
    }
    write(db, h, stage, role, mate_id, task_id)
}

/// The stage of a claim opened for work handed straight to a mate (#675):
/// no stage of the map, no task.
pub(super) const DIRECT: &str = "direct";

/// `h` was handed straight to `mate_id` (by name or number, or to a stage
/// with one live mate): a claim without a task, so `complete` and the next
/// handoff end it like any other and the run can finish (#675). What the
/// mate holds on other runs stays, and a mate already holding this run keeps
/// that claim. Returns the epoch, `None` when Crew is off or nothing opened.
pub(super) fn take_direct(db: &Connection, h: &Handing, role: &str, mate_id: &str) -> Option<i64> {
    if !super::factory::crew_on(db, h.workspace) || held_on(db, mate_id, Some(&h.run)).is_some() {
        return None;
    }
    write(db, h, DIRECT, role, mate_id, None)
}

/// The claim row itself, with the next epoch of the run. The epoch only
/// counts once the claim is in: a failed insert rolls the bump back and is
/// logged, not dropped (#919).
pub(super) fn write(
    db: &Connection,
    h: &Handing,
    stage: &str,
    role: &str,
    mate_id: &str,
    task_id: Option<&str>,
) -> Option<i64> {
    db.execute_batch("SAVEPOINT claim_write").ok()?;
    let epoch = write_in(db, h, stage, role, mate_id, task_id);
    let end = if epoch.is_some() {
        "RELEASE claim_write"
    } else {
        "ROLLBACK TO claim_write; RELEASE claim_write"
    };
    let _ = db.execute_batch(end);
    epoch
}

fn write_in(
    db: &Connection,
    h: &Handing,
    stage: &str,
    role: &str,
    mate_id: &str,
    task_id: Option<&str>,
) -> Option<i64> {
    let now = now_ms();
    db.execute(
        "INSERT INTO crew_epoch (workspace, run, last) VALUES (?1, ?2, 1)
         ON CONFLICT(workspace, run) DO UPDATE SET last = last + 1",
        params![h.workspace, h.run],
    )
    .ok()?;
    let epoch: i64 = db
        .query_row(
            "SELECT last FROM crew_epoch WHERE workspace = ?1 AND run = ?2",
            params![h.workspace, h.run],
            |r| r.get(0),
        )
        .ok()?;
    let session: Option<String> = db
        .query_row(
            "SELECT id FROM sessions WHERE mate_id = ?1 AND run_id = ?2",
            params![mate_id, h.run],
            |r| r.get(0),
        )
        .optional()
        .ok()
        .flatten();
    db.execute(
        "INSERT INTO crew_claims (id, workspace, run, stage, role, session_id, mate_id, state,
                                  epoch, lease_until, claimed_at, renewed_at, from_id,
                                  from_label, task, context, handed_at, task_id)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 'claimed', ?8, ?9, ?10, ?10, ?11, ?12, ?13, ?14, ?15,
                 ?16)",
        params![
            super::new_id("cl"),
            h.workspace,
            h.run,
            stage,
            role,
            session,
            mate_id,
            epoch,
            now + LEASE_MS,
            now,
            h.from,
            h.from_label,
            h.task,
            h.context,
            h.at,
            task_id
        ],
    )
    .map_err(|e| {
        tracing::warn!(
            "claim for {mate_id} on run {} stage {stage} not written: {e}",
            h.run
        )
    })
    .ok()?;
    if let Some(t) = task_id {
        crew_tasks::set_state(db, t, "claimed");
    }
    crew_events::record(
        db,
        h.workspace,
        "claim",
        Some(mate_id),
        Some(&h.run),
        &format!("took stage {stage}, epoch {epoch}"),
    );
    Some(epoch)
}

/// Whether `mate_id` may act on its claim with `epoch` (`what` names the
/// action in the refusal). A worker that never got an epoch, or a mate with
/// no claim, is not fenced; one that carries an epoch must hold exactly that
/// claim. The refusal is an error the worker sees, and is logged.
pub(super) fn fence(
    db: &Connection,
    mate_id: &str,
    run: Option<&str>,
    epoch: Option<i64>,
    what: &str,
) -> Result<(), String> {
    let now_held = held_on(db, mate_id, run);
    let Some(mine) = epoch else {
        // A worker without an epoch (restarted: an idle mate sleeps before
        // its claim lapses) is fenced here: the claim of the session it is
        // in was lost.
        if now_held.is_none() {
            if let Some((run, epoch)) = lost_in_session(db, mate_id) {
                crew_events::record_for(
                    db,
                    mate_id,
                    "claim_refused",
                    Some(&run),
                    &format!("{what} without an epoch, its claim (epoch {epoch}) was lost"),
                );
                return Err(format!(
                    "{what} refused: your claim is lost (epoch {epoch} on this run was \
                     taken from you). Stop, don't push or merge, and tell the owner"
                ));
            }
        }
        return Ok(());
    };
    if now_held.as_ref().is_some_and(|(e, _, _)| *e == mine) {
        return Ok(());
    }
    // The mate's own claim at that epoch ended by its own hand (`complete`, a
    // handoff, or it failed or blocked): nothing was taken from it, so its
    // next call is not fenced (#906). A canceled claim (expired, superseded
    // or released) stays refused.
    if now_held.is_none() && ended_by_mate(db, mate_id, run, mine) {
        return Ok(());
    }
    let (current, run) = match &now_held {
        Some((e, run, stage)) => (format!("epoch {e} on {stage}"), Some(run.clone())),
        None => ("no claim".to_owned(), None),
    };
    crew_events::record_for(
        db,
        mate_id,
        "claim_refused",
        run.as_deref(),
        &format!("{what} with epoch {mine}, now {current}"),
    );
    Err(format!(
        "{what} refused: your claim is lost (yours is epoch {mine}, now {current}). \
         Stop, don't push or merge, and tell the owner"
    ))
}

/// Whether `mate_id`'s claim at `epoch` ended as completed or failed, not
/// canceled (`run` narrows it when the call names one).
fn ended_by_mate(db: &Connection, mate_id: &str, run: Option<&str>, epoch: i64) -> bool {
    db.query_row(
        "SELECT 1 FROM crew_claims WHERE mate_id = ?1 AND epoch = ?2
           AND state IN ('completed', 'failed') AND (?3 IS NULL OR run = ?3)
         LIMIT 1",
        params![mate_id, epoch, run],
        |_| Ok(()),
    )
    .optional()
    .ok()
    .flatten()
    .is_some()
}

/// The `claim_done` detail for an automatically completed direct handoff.
pub(super) const DIRECT_ENDED: &str = "direct handoff ended with its session";

fn direct_handoff_pending(db: &Connection, session: Option<&str>) -> bool {
    session.is_some_and(|session| {
        db.query_row(
            "SELECT EXISTS (SELECT 1 FROM messages WHERE session_id = ?1
                AND role = 'user' AND kind = 'handoff'
                AND delivered_at IS NULL AND answered_at IS NULL)",
            [session],
            |r| r.get(0),
        )
        .unwrap_or(false)
    })
}

/// Whether something for the mate waits in `session`, which it isn't in: it
/// goes there once its turn ends.
fn called_back(db: &Connection, session: Option<&str>, now: i64) -> bool {
    session.is_some_and(|session| {
        db.query_row(
            "SELECT EXISTS (SELECT 1 FROM messages WHERE session_id = ?1 AND role = 'user'
                AND delivered_at IS NULL AND answered_at IS NULL
                AND (hold_until IS NULL OR hold_until <= ?2))",
            params![session, now],
            |r| r.get(0),
        )
        .unwrap_or(false)
    })
}

fn end_direct(db: &Connection, id: &str, mate: &str, run: &str, now: i64) {
    let updated = db.execute(
        "UPDATE crew_claims SET state = 'completed', ended_at = ?2, reason = 'completed'
         WHERE id = ?1 AND state = 'claimed'",
        params![id, now],
    );
    if matches!(updated, Ok(1)) {
        crew_events::record_for(db, mate, "claim_done", Some(run), DIRECT_ENDED);
    }
}

/// The mate finished with its claim: `completed` by the `complete` tool or a
/// handoff. Returns whether it held one.
pub(super) fn complete(
    db: &Connection,
    mate_id: &str,
    run: Option<&str>,
    outcome: Outcome,
    reason: &str,
) -> bool {
    let on = held_on(db, mate_id, run).map(|(_, run, _)| run);
    let (task_state, claim_state) = outcome.states();
    let n = end(db, mate_id, run, claim_state, task_state, reason);
    if n > 0 {
        crew_events::record_for(db, mate_id, "claim_done", on.as_deref(), reason);
    }
    n > 0
}

/// Ends one claim as completed, and the task it held. Other claims of the
/// mate, even on the same run, go on.
pub(super) fn complete_claim(db: &Connection, claim_id: &str, reason: &str) -> bool {
    let row: Option<(u32, String, String, Option<String>)> = db
        .query_row(
            "SELECT workspace, mate_id, run, task_id FROM crew_claims
             WHERE id = ?1 AND state = 'claimed'",
            [claim_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .optional()
        .ok()
        .flatten();
    let Some((ws, mate, run, task_id)) = row else {
        return false;
    };
    let n = db
        .execute(
            "UPDATE crew_claims SET state = 'completed', ended_at = ?2, reason = ?3
             WHERE id = ?1 AND state = 'claimed'",
            params![claim_id, now_ms(), reason],
        )
        .unwrap_or(0);
    if n == 0 {
        return false;
    }
    crew_events::record_for(db, &mate, "claim_done", Some(&run), reason);
    if let Some(t) = task_id {
        crew_tasks::ended(db, ws, &t, "completed", reason);
    }
    true
}

impl Core {
    /// The `complete` tool: the mate's claim is done without a handoff.
    /// Answers with what to tell the mate when the claim stays: its review
    /// handoff waits for CI, and only the open claim turns it into a review.
    pub(super) fn on_complete(
        db: &Connection,
        mate_id: &str,
        run: Option<&str>,
        epoch: Option<i64>,
        note: Option<&str>,
        outcome: Option<&str>,
    ) -> Result<Option<String>, String> {
        let outcome = Outcome::parse(outcome)?;
        fence(db, mate_id, run, epoch, "complete")?;
        // `failed` and `blocked` call the handoff off with the task.
        if outcome == Outcome::Done {
            match crew_review_ci::parked(db, mate_id, run) {
                Some(Parked::Waits) => {
                    return Ok(Some(
                        "Nothing to close: your review handoff waits for required CI. Once it \
                         passes, the review starts and your task closes by itself. End your turn."
                            .into(),
                    ))
                }
                Some(Parked::Stuck(why)) => {
                    return Err(format!(
                        "your review handoff is on hold, and closing the task would lose it: \
                         {why}. Fix that: ttyl checks again and hands it on once CI is green. If \
                         you can't, call `complete` with outcome `blocked` and say why"
                    ))
                }
                Some(Parked::Over) | None => {}
            }
        }
        let reason = note
            .map(|n| truncate(n.trim(), 200))
            .filter(|n| !n.is_empty())
            .unwrap_or_else(|| "completed".into());
        if complete(db, mate_id, run, outcome, &reason) {
            Ok(None)
        } else {
            Err("you hold no claim to complete".into())
        }
    }

    /// Run from the tick: renews leases of mates that are busy, and puts
    /// back in the queue the work of those that lost theirs. After the
    /// machine slept or ttyld was down (a gap over the lease since the last
    /// tick) every lease gets a fresh one instead, so one nap doesn't make
    /// the whole team's work change hands.
    pub(super) fn tick_claims(&self, now: i64) {
        let mut inner = self.lock();
        let last: Option<i64> = inner
            .db
            .query_row("SELECT value FROM meta WHERE key = ?1", [TICK_KEY], |r| {
                r.get::<_, String>(0)
            })
            .ok()
            .and_then(|v| v.parse().ok());
        let _ = inner.db.execute(
            "INSERT INTO meta (key, value) VALUES (?1, ?2)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![TICK_KEY, now.to_string()],
        );
        crew_tasks::drop_settled_queued(&inner.db);
        let live_claims: i64 = inner
            .db
            .query_row(
                "SELECT COUNT(*) FROM crew_claims WHERE state = 'claimed'",
                [],
                |r| r.get(0),
            )
            .unwrap_or(0);
        if live_claims == 0 {
            return;
        }
        if !last.is_some_and(|l| now - l <= LEASE_MS) {
            let _ = inner.db.execute(
                "UPDATE crew_claims SET lease_until = MAX(lease_until, ?1), renewed_at = ?2
                 WHERE state = 'claimed'",
                params![now + LEASE_MS, now],
            );
            // Time asleep isn't time stuck: stuck notes count from here.
            let _ = inner.db.execute(
                "INSERT INTO meta (key, value) VALUES (?1, ?2)
                 ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                params![GAP_KEY, now.to_string()],
            );
            tracing::info!("crew claims: tick gap, leases extended");
            return;
        }
        // After the gap check: a machine that slept hasn't had work stuck.
        self.stuck_notes(&inner, now);
        type Row = (
            String,
            u32,
            String,
            String,
            String,
            String,
            i64,
            i64,
            i64,
            Option<String>,
            i64,
            bool,
        );
        let rows: Vec<Row> = {
            let Ok(mut stmt) = inner.db.prepare(
                "SELECT id, workspace, run, stage, role, mate_id, epoch, lease_until, renewed_at,
                        session_id, claimed_at, wait_kind IS NOT NULL
                 FROM crew_claims WHERE state = 'claimed'",
            ) else {
                return;
            };
            stmt.query_map([], |r| {
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    r.get(2)?,
                    r.get(3)?,
                    r.get(4)?,
                    r.get(5)?,
                    r.get(6)?,
                    r.get(7)?,
                    r.get(8)?,
                    r.get(9)?,
                    r.get(10)?,
                    r.get(11)?,
                ))
            })
            .into_iter()
            .flatten()
            .flatten()
            .collect()
        };
        for (
            id,
            ws,
            run,
            stage,
            role,
            mate,
            epoch,
            lease_until,
            renewed_at,
            session,
            claimed_at,
            waits,
        ) in rows
        {
            if waits || super::crew_review_ci::waiting(&inner.db, &id) {
                let _ = inner.db.execute(
                    "UPDATE crew_claims SET lease_until = ?2 WHERE id = ?1",
                    params![id, now + LEASE_MS],
                );
                continue;
            }
            let live = inner.live.get(&mate).filter(|l| !l.closing);
            let is_live = live.is_some();
            // In a turn, or waiting on the owner (an ask, a merge card). A
            // stalled or errored mate is not working, so its lease runs down.
            // Only in the claim's own session: a mate busy on another run, or
            // in a later session, doesn't keep this claim alive (#921).
            let same_session = in_session(&inner.db, &mate, session.as_deref());
            // An answer or an ended wait brings its mate back to it.
            let coming = is_live
                && !same_session
                && stage != DIRECT
                && called_back(&inner.db, session.as_deref(), now);
            let busy = coming
                || same_session
                    && live
                        .is_some_and(|l| matches!(l.derived.status, Status::Running | Status::Ask));
            let session_ended = session
                .as_deref()
                .is_some_and(|s| session_over(&inner.db, s));
            // A repeat handoff can wait in a done session while the mate
            // finishes a turn elsewhere. Switching in reactivates the session.
            if stage == DIRECT && (session_ended || !same_session) {
                if !is_live || !direct_handoff_pending(&inner.db, session.as_deref()) {
                    end_direct(&inner.db, &id, &mate, &run, now);
                }
                continue;
            }
            // A queued claim survives a session switch without renewing.
            if session_ended && !coming {
                self.end_done(&mut inner, &mate, &run, "its session ended");
                continue;
            }
            if busy {
                let _ = inner.db.execute(
                    "UPDATE crew_claims SET lease_until = ?2, renewed_at = ?3 WHERE id = ?1",
                    params![id, now + LEASE_MS, now],
                );
                continue;
            }
            // Idle but open: it has until the grace runs out. Gone: until
            // the lease does.
            let until = if is_live {
                renewed_at + IDLE_GRACE_MS
            } else {
                lease_until
            };
            if now < until {
                if is_live
                    && same_session
                    && stage != DIRECT
                    && now - renewed_at >= REMIND_MS
                    && !handed_on(&inner.db, &mate, &run, claimed_at)
                {
                    self.remind_to_close(&mut inner, &id, &mate, &stage);
                }
                if is_live && until != lease_until {
                    let _ = inner.db.execute(
                        "UPDATE crew_claims SET lease_until = ?2 WHERE id = ?1",
                        params![id, until],
                    );
                }
                continue;
            }
            // Direct handoffs have no queue to return to. Expiry completes
            // the claim without sending ClaimLost or counting it as a result.
            if stage == DIRECT {
                if !is_live || !direct_handoff_pending(&inner.db, session.as_deref()) {
                    end_direct(&inner.db, &id, &mate, &run, now);
                }
                continue;
            }
            let why = if is_live {
                LAPSED
            } else {
                "its session is gone and the lease ran out"
            };
            let lost = Lost {
                id: &id,
                ws,
                run: &run,
                stage: &stage,
                role: &role,
                mate: &mate,
                epoch,
                is_live,
            };
            // Work the mate already handed on in this run isn't lost.
            if handed_on(&inner.db, &mate, &run, claimed_at) {
                self.end_done(&mut inner, &mate, &run, "its work was handed on");
                continue;
            }
            self.lose_claim(&mut inner, &lost, why, REWORK, now);
        }
    }

    /// Asks `mate`, done with its turn, to close claim `id`. Once, and again
    /// only after something else was said to it.
    fn remind_to_close(&self, inner: &mut super::Inner, id: &str, mate: &str, stage: &str) {
        if !inner
            .live
            .get(mate)
            .is_some_and(|l| super::crew_waits::at_rest(inner, l))
        {
            return;
        }
        let key = format!("remind:{id}");
        let due: bool = inner
            .db
            .query_row(
                "SELECT NOT EXISTS (SELECT 1 FROM meta WHERE key = ?1)
                     OR EXISTS (SELECT 1 FROM messages m
                                WHERE m.mate_id = ?2 AND m.role = 'user'
                                  AND m.seq > (SELECT r.seq FROM messages r JOIN meta k
                                                 ON k.key = ?1 AND r.id = k.value))",
                params![key, mate],
                |r| r.get(0),
            )
            .unwrap_or(false);
        if !due {
            return;
        }
        let Some((run, task)) = inner
            .db
            .query_row(
                "SELECT run, task FROM crew_claims WHERE id = ?1",
                [id],
                |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
            )
            .ok()
        else {
            return;
        };
        let text = format!(
            "You stopped, but you still hold `{}` in crew stage `{stage}`. If it is done, close it \
             now: `handoff` if a next stage or mate needs it, or else ttyl's `complete` tool. \
             Don't repeat your answer or redo the work. If it isn't done, go on with it; if you \
             need the owner, `set_status` `blocked` with the question; if something must happen \
             first, `wait`. Left open, it goes to another mate.",
            truncate(task.lines().next().unwrap_or(""), 80).replace('`', "'"),
        );
        match self.deliver_from(inner, mate, "router", &text) {
            Ok(msg) => {
                let _ = inner.db.execute(
                    "INSERT INTO meta (key, value) VALUES (?1, ?2)
                     ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                    params![key, msg.id],
                );
                self.wake(inner, mate);
                super::Core::audit(inner, "claim_remind", Some(mate), &run);
            }
            Err(e) => tracing::warn!("couldn't remind {mate} to close its task: {e}"),
        }
    }

    /// Ends a claim as completed, with no rework: its session is over, or its
    /// work was already handed on.
    fn end_done(&self, inner: &mut super::Inner, mate: &str, run: &str, why: &str) {
        complete(&inner.db, mate, Some(run), Outcome::Done, why);
    }

    /// Ends a claim that is lost (`why`) and puts its work back at the head of
    /// its stage queue at `priority`, not offered to the mate that held it for
    /// the affinity window. The worker is told, and a turn still running stops.
    pub(super) fn lose_claim(
        &self,
        inner: &mut super::Inner,
        c: &Lost,
        why: &str,
        priority: i64,
        now: i64,
    ) {
        let Lost {
            id,
            ws,
            run,
            stage,
            role,
            mate,
            epoch,
            is_live,
        } = *c;
        // A mate that moved on to other work is left to it: its worker holds
        // that claim's epoch now, not this one's.
        let session: Option<String> = inner
            .db
            .query_row(
                "SELECT session_id FROM crew_claims WHERE id = ?1",
                [id],
                |r| r.get(0),
            )
            .ok()
            .flatten();
        let here = in_session(&inner.db, mate, session.as_deref());
        let _ = inner.db.execute(
            "UPDATE crew_claims SET state = 'canceled', ended_at = ?2, reason = ?3
             WHERE id = ?1",
            params![id, now, why],
        );
        // A claim opened for a direct handoff has no stage queue to go back
        // to: it ends, and the owner sees the run stall.
        let direct = stage == DIRECT;
        type Lapsed = (String, String, String, Option<String>, i64, Option<String>);
        let task: Option<Lapsed> = inner
            .db
            .query_row(
                "SELECT from_id, from_label, task, context, handed_at, task_id
                 FROM crew_claims WHERE id = ?1",
                [id],
                |r| {
                    Ok((
                        r.get(0)?,
                        r.get(1)?,
                        r.get(2)?,
                        r.get(3)?,
                        r.get(4)?,
                        r.get(5)?,
                    ))
                },
            )
            .ok()
            .filter(|_| !direct);
        crew_events::record(
            &inner.db,
            ws,
            "claim_lost",
            Some(mate),
            Some(run),
            &format!("{stage} epoch {epoch}: {why}"),
        );
        if let Some((from_id, from_label, task, context, handed_at, task_id)) = task {
            // Work whose pull request merged meanwhile is done, not rework.
            if crew_tasks::settled_pr(&inner.db, ws, &task, context.as_deref()).is_some() {
                if let Some(t) = &task_id {
                    crew_tasks::ended(&inner.db, ws, t, "completed", "its pull request is settled");
                }
                if let Some(l) = inner.live.get(mate).filter(|_| here) {
                    l.claim_lost(Some(epoch));
                }
                return;
            }
            if let Some(t) = &task_id {
                crew_tasks::set_state(&inner.db, t, "ready");
            }
            let queued = inner.db.execute(
                "INSERT INTO crew_queue (id, workspace, stage, role, run, from_id, from_label,
                                         task, context, priority, prefer_id, prefer_until,
                                         enqueued_at, handed_at, avoid_id, task_id)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, NULL, 0, ?11, ?12, ?13, ?14)",
                params![
                    super::new_id("q"),
                    ws,
                    stage,
                    role,
                    run,
                    from_id,
                    from_label,
                    task,
                    context,
                    priority,
                    now,
                    handed_at,
                    mate,
                    task_id
                ],
            );
            if queued.is_ok() {
                crew_events::record(
                    &inner.db,
                    ws,
                    "requeue",
                    Some(mate),
                    Some(run),
                    &format!(
                        "{stage} back in the queue {}, not offered to {mate} for {} min",
                        if priority == RELEASED {
                            "at the front"
                        } else {
                            "as rework"
                        },
                        AFFINITY_MS / 60_000
                    ),
                );
            }
        }
        // Told first: a push before its next fenced call must not go through.
        if let Some(l) = inner.live.get(mate).filter(|_| here) {
            l.claim_lost(Some(epoch));
        }
        // A turn still running is the one that lost: stop it.
        if is_live && here {
            let _ = self.stop_turn(inner, mate, "its claim was lost", false);
        }
    }

    /// The owner's Nudge on a stuck note (#659): asks each holder of `run`
    /// where it stands, as a message from the router. Returns the holders'
    /// labels. A sleeping holder wakes for it.
    pub fn nudge_run(&self, run: &str) -> super::Result<Vec<String>> {
        let mut inner = self.lock();
        let held = claimed_on(&inner.db, run);
        if held.is_empty() {
            return Err(super::CoreError::Conflict(format!(
                "run `{run}` has no claim to nudge"
            )));
        }
        let mut told = vec![];
        for c in held {
            let Some(label) = inner
                .live
                .get(&c.mate)
                .filter(|l| !l.closing)
                .map(super::Live::label)
            else {
                continue;
            };
            let text = format!(
                "The owner nudged you: `{}` has sat in {} a while. Say where it stands, hand it \
                 on, or `complete` it.",
                truncate(c.task.lines().next().unwrap_or(""), 60),
                c.stage
            );
            if let Err(e) = self.deliver_from(&mut inner, &c.mate, "router", &text) {
                tracing::warn!("couldn't nudge {}: {e}", c.mate);
                continue;
            }
            self.wake(&mut inner, &c.mate);
            super::Core::audit(&inner, "claim_nudge", Some(&c.mate), run);
            told.push(label);
        }
        if told.is_empty() {
            return Err(super::CoreError::Conflict(format!(
                "no open mate holds run `{run}`"
            )));
        }
        Ok(told)
    }

    /// The owner's Release on a stuck note (#659): ends the claims on `run`
    /// and puts the work at the front of its stage queue (ahead of rework).
    /// Returns what was released, as `(mate label, stage)`.
    pub fn release_run(&self, run: &str) -> super::Result<Vec<(String, String)>> {
        let now = now_ms();
        let mut inner = self.lock();
        let held = claimed_on(&inner.db, run);
        if held.is_empty() {
            return Err(super::CoreError::Conflict(format!(
                "run `{run}` has no claim to release"
            )));
        }
        let out = self.end_claims(&mut inner, &held, run, "released by the owner", now);
        super::router_chat::release_stuck(&inner.db, run);
        drop(inner);
        self.flush_router_chat();
        // The queue may give it to a free mate of the role at once.
        self.drain_queues();
        Ok(out)
    }

    /// Ends the claims `held` on `run`, each back at the front of its stage
    /// queue. Returns them as `(mate label, stage)`.
    fn end_claims(
        &self,
        inner: &mut super::Inner,
        held: &[Held],
        run: &str,
        why: &str,
        now: i64,
    ) -> Vec<(String, String)> {
        let mut out = vec![];
        for c in held {
            let is_live = inner.live.get(&c.mate).is_some_and(|l| !l.closing);
            let label = inner
                .live
                .get(&c.mate)
                .map_or_else(|| c.mate.clone(), super::Live::label);
            let lost = Lost {
                id: &c.id,
                ws: c.ws,
                run,
                stage: &c.stage,
                role: &c.role,
                mate: &c.mate,
                epoch: c.epoch,
                is_live,
            };
            self.lose_claim(inner, &lost, why, RELEASED, now);
            out.push((label, c.stage.clone()));
        }
        out
    }

    /// The owner's Pause on a bounce card (`held`) and its Resume. A held
    /// run is handed to no mate, from its stage queue or by a handoff (see
    /// [`super::crew_queue::held`]); pausing also ends its claims, so no mate
    /// works on it meanwhile, and their work waits at the front of the queue.
    /// Resuming lets the queue give it out at once. Returns the claims a
    /// pause ended, as `(mate label, stage)`.
    pub fn hold_run(&self, run: &str, held: bool) -> super::Result<Vec<(String, String)>> {
        let now = now_ms();
        let mut inner = self.lock();
        let n: u32 = inner
            .db
            .query_row(
                "SELECT workspace FROM crew_claims WHERE run = ?1
                 UNION ALL SELECT workspace FROM crew_tasks WHERE run = ?1 LIMIT 1",
                [run],
                |r| r.get(0),
            )
            .optional()?
            .ok_or_else(|| super::CoreError::NotFound(format!("no run `{run}` in the crew")))?;
        let mut out = vec![];
        if held {
            inner.db.execute(
                "INSERT OR IGNORE INTO crew_run_holds (workspace, run, held_at) VALUES (?1, ?2, ?3)",
                params![n, run, now],
            )?;
            let claims = claimed_on(&inner.db, run);
            out = self.end_claims(&mut inner, &claims, run, "paused by the owner", now);
            crew_events::record(
                &inner.db,
                n,
                "run_held",
                None,
                Some(run),
                "the owner paused the run",
            );
            super::router_chat::settle_bounces(&inner.db, run, "held", None);
        } else {
            let freed = inner.db.execute(
                "DELETE FROM crew_run_holds WHERE workspace = ?1 AND run = ?2",
                params![n, run],
            )?;
            if freed > 0 {
                crew_events::record(
                    &inner.db,
                    n,
                    "run_resumed",
                    None,
                    Some(run),
                    "the owner resumed the run",
                );
                super::router_chat::settle_bounces(&inner.db, run, "resumed", None);
            }
        }
        drop(inner);
        self.flush_router_chat();
        if !held {
            self.drain_queues();
        }
        Ok(out)
    }

    /// The router's note, once per claim, when a run has sat in a stage past
    /// the map's `stuck_after`, and once per extra bounce past an edge's
    /// `bounces` limit (#659).
    fn stuck_notes(&self, inner: &super::Inner, now: i64) {
        type Row = (String, u32, String, String, String, String, i64, i64);
        let rows: Vec<Row> = {
            let Ok(mut stmt) = inner.db.prepare(
                "SELECT id, workspace, run, stage, mate_id, task, claimed_at, renewed_at
                 FROM crew_claims WHERE state = 'claimed' AND wait_kind IS NULL",
            ) else {
                return;
            };
            stmt.query_map([], |r| {
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    r.get(2)?,
                    r.get(3)?,
                    r.get(4)?,
                    r.get(5)?,
                    r.get(6)?,
                    r.get(7)?,
                ))
            })
            .into_iter()
            .flatten()
            .flatten()
            .collect()
        };
        let gap: i64 = inner
            .db
            .query_row("SELECT value FROM meta WHERE key = ?1", [GAP_KEY], |r| {
                r.get::<_, String>(0)
            })
            .ok()
            .and_then(|v| v.parse().ok())
            .unwrap_or(0);
        let mut maps: std::collections::HashMap<u32, crew::CrewMap> = Default::default();
        for (id, ws, run, stage, mate, task, claimed_at, renewed_at) in rows {
            if super::crew_review_ci::waiting(&inner.db, &id) {
                continue;
            }
            let map = maps
                .entry(ws)
                .or_insert_with(|| super::factory::crew_map(&inner.db, &inner.data_dir, ws).map);
            let holder = inner
                .live
                .get(&mate)
                .map(super::Live::label)
                .unwrap_or_else(|| mate.clone());
            let what = truncate(task.lines().next().unwrap_or(""), 60);
            let mut notes: Vec<(String, String)> = vec![];
            if let Some(limit) = crew::stuck_ms(&map.stuck_after) {
                let held = now - claimed_at.max(gap);
                if held > limit {
                    notes.push((
                        format!("stuck:{id}"),
                        format!(
                            "{what} in {stage} for {} · limit {}\nheld by {holder}, last active {} ago",
                            span(held),
                            map.stuck_after,
                            span(now - renewed_at),
                        ),
                    ));
                }
            }
            let cap = map
                .stages
                .iter()
                .flat_map(|s| &s.to)
                .filter(|e| e.stage == stage)
                .filter_map(|e| e.bounces)
                .min();
            if let Some(cap) = cap {
                // Each claim on the stage that ended by handing on is one the
                // run left and came back from; a lapsed (canceled) one that was
                // taken again is not a return.
                let bounced: i64 = inner
                    .db
                    .query_row(
                        "SELECT COUNT(*) FROM crew_claims WHERE workspace = ?1 AND run = ?2
                         AND stage = ?3 AND state = 'completed'",
                        params![ws, run, stage],
                        |r| r.get(0),
                    )
                    .unwrap_or(0);
                if bounced > i64::from(cap) {
                    notes.push((
                        format!("bounce:{run}:{stage}:{bounced}"),
                        format!(
                            "{what} came back to {stage} {bounced} times · limit {cap}\nheld by {holder}"
                        ),
                    ));
                }
            }
            for (key, text) in notes {
                let fresh = inner
                    .db
                    .execute(
                        "INSERT OR IGNORE INTO meta (key, value) VALUES (?1, '1')",
                        [&key],
                    )
                    .is_ok_and(|n| n == 1);
                if fresh {
                    super::router_chat::post_stuck(&inner.db, ws, &run, &text, now);
                }
            }
        }
    }
}

/// `2h 05m`, `35m`, `4m`.
fn span(ms: i64) -> String {
    let m = (ms / 60_000).max(0);
    if m >= 60 {
        format!("{}h {:02}m", m / 60, m % 60)
    } else {
        format!("{m}m")
    }
}
