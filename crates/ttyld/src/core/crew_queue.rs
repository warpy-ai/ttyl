//! Crew stage queues (#560): `handoff(to: <stage>)` puts work in the stage's
//! queue, or straight to a free mate of the stage's role. Any free mate of
//! the role pulls from the queue, so a role may have several mates.
//!
//! Order is priority, then age: rework (a run that comes back to a role it
//! already went through, e.g. bounced from review) beats a task another open
//! task `needs` (#654: the slices, not the step that waits on them) beats new
//! work. A bounced run is offered
//! first to the mate that last held it, for [`AFFINITY_MS`] and only while that
//! mate has a free lane; otherwise, or after that, any free mate of the role may take it. A mate that still holds a claim is not
//! free, even when idle: it completes or hands off first.
//!
//! Only a workspace with Crew on routes by stage, so this ships dark. Every
//! take, direct or from the queue, writes a `claim` event to the log.

use std::collections::HashSet;

use rusqlite::{params, OptionalExtension};

use ttyl_api::api::{
    CrewDebug, CrewEvent, CrewLease, CrewQueued, CrewStageEdge, CrewStageMate, CrewStageView,
    CrewWait,
};

use super::captain;
use super::captain_crew;
use super::captain_sense;
use super::crew_claims;
use super::crew_guard;
use super::crew_tasks::{self, Deps};
use super::crew_waits;
use super::factory::{self, first_line, Handing};
use super::*;

/// How long work waits in a stage whose mates are all busy before the router
/// proposes another mate, and (doubling) before it asks again (#660).
pub(super) const PROPOSE_AFTER_MS: i64 = 5 * 60_000;

/// How long a bounced run waits for the mate that last held it.
pub(super) const AFFINITY_MS: i64 = 10 * 60_000;
pub(super) const REWORK: i64 = 2;
/// Work the owner released from a stuck claim (#659): ahead of rework.
pub(super) const RELEASED: i64 = 3;
/// A task that waited on others (#562) and is ready now.
pub(super) const NEEDS: i64 = 1;
pub(super) const NEW: i64 = 0;

/// A handoff aimed at a stage of the crew map.
#[derive(Debug, Clone, serde::Deserialize, serde::Serialize)]
pub(super) struct StageTarget {
    pub stage: String,
    pub role: String,
}

/// What became of a handoff to a stage. Each carries the task's id.
pub(super) enum Routed {
    /// A free mate took it now.
    Taken(String, String),
    /// Waiting in the queue, at this place (1 is next).
    Queued(usize, String),
    /// Waiting on the tasks it needs.
    Waiting(String),
    /// A task it needs already failed: the owner decides.
    Blocked(String, String),
}

/// Whether mate `mate_id` works the stages of `role`: a second worker those
/// of its mate. A helper works none: it only does what its mate gave it.
pub(super) fn has_role(
    db: &rusqlite::Connection,
    live: Option<&Live>,
    mate_id: &str,
    role: &str,
) -> bool {
    if let Some(l) = live.filter(|l| !l.rec.second) {
        return l.rec.parent.is_none() && serves(l.rec.name.as_deref(), &l.rec.profile, role);
    }
    db.query_row(
        "SELECT name, profile FROM mates WHERE id = ?1 AND parent_id IS NULL",
        [second::mate_of(db, mate_id)],
        |r| Ok((r.get::<_, Option<String>>(0)?, r.get::<_, String>(1)?)),
    )
    .optional()
    .ok()
    .flatten()
    .is_some_and(|(n, p)| serves(n.as_deref(), &p, role))
}

/// Whether a mate with this name and profile serves `role`: it is named for
/// the role (`review`) or numbered under it (`review-2`, what the proposal
/// card starts), or its profile is the role.
pub(super) fn serves(name: Option<&str>, profile: &str, role: &str) -> bool {
    profile == role || name.is_some_and(|n| n == role || numbered_under(n, role))
}

/// Whether `name` is `{role}-N`, N digits: a mate started beside the role's first.
pub(super) fn numbered_under(name: &str, role: &str) -> bool {
    name.strip_prefix(role)
        .and_then(|r| r.strip_prefix('-'))
        .is_some_and(|d| !d.is_empty() && d.bytes().all(|b| b.is_ascii_digit()))
}

/// The stage `to` names in the sender's workspace, when Crew is on there.
/// A stage name wins over a mate of the same name; a mate by number or any
/// other name goes the usual way.
pub(super) fn stage_target(inner: &Inner, from: &str, to: &str) -> Option<StageTarget> {
    let n = inner
        .live
        .get(from)
        .map_or(1, |l| sessions::runs_in(&inner.db, &l.rec));
    if !factory::crew_on(&inner.db, n) {
        return None;
    }
    let want = to
        .trim()
        .trim_start_matches(['@', '#'])
        .to_ascii_lowercase();
    let map = factory::crew_map(&inner.db, &inner.data_dir, n).map;
    let s = map.stage(&want)?;
    Some(StageTarget {
        stage: s.name.clone(),
        role: s.role.clone(),
    })
}

/// The stages of the crew map the mate `to_id` serves by its role, in the
/// sender's workspace. A handoff by name or number lands in one of these, so
/// the guards of the edge into it apply as they do to a handoff by stage.
pub(super) fn stages_served_by(inner: &Inner, from: &str, to_id: &str) -> Vec<StageTarget> {
    let n = inner
        .live
        .get(from)
        .map_or(1, |l| sessions::runs_in(&inner.db, &l.rec));
    if !factory::crew_on(&inner.db, n) {
        return vec![];
    }
    factory::crew_map(&inner.db, &inner.data_dir, n)
        .map
        .stages
        .iter()
        .filter(|s| has_role(&inner.db, inner.live.get(to_id), to_id, &s.role))
        .map(|s| StageTarget {
            stage: s.name.clone(),
            role: s.role.clone(),
        })
        .collect()
}

/// Open mates of `role` in workspace `n`, by number, without their helpers
/// and second workers.
pub(super) fn role_mates<'a>(inner: &'a Inner, n: u32, role: &str) -> Vec<&'a Live> {
    let mut v: Vec<&Live> = inner
        .live
        .values()
        .filter(|l| {
            !l.closing
                && l.rec.parent.is_none()
                && l.rec.workspace == n
                && !super::captain_coding::is_coder(&inner.db, &l.rec.id)
                && serves(l.rec.name.as_deref(), &l.rec.profile, role)
        })
        .collect();
    v.sort_by_key(|l| l.rec.number);
    v
}

/// What another mate of `role` beside `mates` would be called: the role's own
/// name when nobody has the role, else the first free `{role}-N`.
pub(super) fn next_name(mates: &[&Live], role: &str) -> String {
    if mates.is_empty() {
        return role.to_owned();
    }
    let taken: HashSet<&str> = mates.iter().filter_map(|l| l.rec.name.as_deref()).collect();
    (mates.len() + 1..)
        .map(|k| format!("{role}-{k}"))
        .find(|name| !taken.contains(name.as_str()))
        .unwrap_or_default()
}

/// Rework when `run` already went to a mate of `role`; then that mate is who
/// the run prefers. Otherwise new work.
pub(super) fn classify(inner: &Inner, run: &str, role: &str) -> (i64, Option<String>) {
    let Ok(mut stmt) = inner
        .db
        .prepare("SELECT to_id FROM handoffs WHERE run = ?1 ORDER BY created_at DESC")
    else {
        return (NEW, None);
    };
    let ids: Vec<String> = stmt
        .query_map([run], |r| r.get(0))
        .into_iter()
        .flatten()
        .flatten()
        .collect();
    for id in ids {
        if has_role(&inner.db, inner.live.get(&id), &id, role) {
            return (REWORK, Some(id));
        }
    }
    (NEW, None)
}

/// Whether the owner holds `stage` of workspace `n` (#948): nothing is handed
/// out of it, though work still queues and claims already held go on.
pub(super) fn stage_held(db: &rusqlite::Connection, n: u32, stage: &str) -> bool {
    db.query_row(
        "SELECT 1 FROM crew_holds WHERE workspace = ?1 AND stage = ?2",
        params![n, stage],
        |_| Ok(()),
    )
    .is_ok()
}

/// Where `meta` keeps how long `stage` had waited when its last "no free
/// mate" card was posted.
fn propose_key(n: u32, stage: &str) -> String {
    format!("crew_propose:{n}:{stage}")
}

/// Whether `run` of workspace `n` may not be handed to a mate now: its
/// stage is held (#948), or the owner paused the run itself.
pub(super) fn held(db: &rusqlite::Connection, n: u32, stage: &str, run: &str) -> bool {
    stage_held(db, n, stage)
        || db
            .query_row(
                "SELECT 1 FROM crew_run_holds WHERE workspace = ?1 AND run = ?2",
                params![n, run],
                |_| Ok(()),
            )
            .is_ok()
}

/// Whether `id` is open and has a free lane: idle, not budget-paused, and
/// holding no claim it could be working on.
pub(super) fn has_free_lane(inner: &Inner, id: &str) -> bool {
    inner
        .live
        .get(id)
        .is_some_and(|l| crew_waits::idle(inner, l))
        && !crew_claims::holds_stage(&inner.db, id)
}

/// The mate to take work of `role` in `run`: a free one, not `exclude`,
/// `avoid` or in `taken`, and without a task that waits in that run. With none,
/// a free second worker of such a mate (core/second.rs).
/// Until `prefer_until` only `prefer` may, while it has a free lane; a busy
/// preferred mate doesn't hold the run back from idle mates of the role.
#[allow(clippy::too_many_arguments)]
pub(super) fn pick_free(
    inner: &Inner,
    n: u32,
    role: &str,
    run: &str,
    exclude: &str,
    avoid: Option<&str>,
    prefer: Option<&str>,
    prefer_until: i64,
    now: i64,
    taken: &HashSet<String>,
) -> Option<String> {
    let exclude = second::mate_of(&inner.db, exclude);
    let avoid = avoid.map(|a| second::mate_of(&inner.db, a));
    let mates: Vec<&Live> = role_mates(inner, n, role)
        .into_iter()
        .filter(|l| l.rec.id != exclude && Some(&l.rec.id) != avoid.as_ref())
        .collect();
    let beside = mates.iter().flat_map(|l| second::free(inner, &l.rec.id));
    let free: Vec<&Live> = mates
        .iter()
        .copied()
        .filter(|l| has_free_lane(inner, &l.rec.id))
        .chain(beside)
        .filter(|l| !taken.contains(&l.rec.id) && !crew_waits::parked_on(&inner.db, &l.rec.id, run))
        .collect();
    // The mate of a second worker that closed knows what that one did.
    let prefer = prefer.map(|p| match inner.live.get(p) {
        Some(l) if !l.closing => p.to_owned(),
        _ => second::mate_of(&inner.db, p),
    });
    if let Some(p) = prefer.filter(|p| second::mate_of(&inner.db, p) != exclude) {
        if now < prefer_until
            && has_free_lane(inner, &p)
            && !crew_waits::parked_on(&inner.db, &p, run)
        {
            return free
                .iter()
                .find(|l| l.rec.id == p)
                .map(|l| l.rec.id.clone());
        }
    }
    free.first().map(|l| l.rec.id.clone())
}

/// `mate_id` took `h` at `stage`: a leased claim, which logs the take.
pub(super) fn claim(
    inner: &Inner,
    mate_id: &str,
    h: &Handing,
    stage: &str,
    role: &str,
    task: Option<&str>,
) {
    // A claim on this stage that `take` supersedes is lost: its holder hears
    // it now, not at its next fenced call (#657).
    let replaced: Vec<(String, i64, Option<String>)> = inner
        .db
        .prepare(
            "SELECT mate_id, epoch, session_id FROM crew_claims
             WHERE workspace = ?1 AND run = ?2 AND stage = ?3 AND state = 'claimed'
               AND mate_id <> ?4 AND (task_id IS NULL OR ?5 IS NULL OR task_id = ?5)",
        )
        .and_then(|mut s| {
            s.query_map(params![h.workspace, h.run, stage, mate_id, task], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?))
            })
            .map(|rows| rows.flatten().collect())
        })
        .unwrap_or_default();
    crew_claims::take(&inner.db, h, stage, role, mate_id, task);
    for (old, epoch, session) in replaced {
        if !crew_claims::in_session(&inner.db, &old, session.as_deref()) {
            continue;
        }
        if let Some(l) = inner.live.get(&old) {
            l.claim_lost(Some(epoch));
        }
    }
}

/// Work waiting in the queues, counted for the limits.
pub(super) fn queued_count(
    db: &rusqlite::Connection,
    from: &str,
    run: Option<&str>,
    since: i64,
) -> (u32, u32) {
    let one = |sql: &str, p: &[&dyn rusqlite::ToSql]| -> u32 {
        db.query_row(sql, p, |r| r.get(0)).unwrap_or(0)
    };
    let sent = one(
        "SELECT COUNT(*) FROM crew_queue WHERE from_id = ?1 AND handed_at > ?2",
        &[&from, &since],
    );
    let hops = run.map_or(0, |run| {
        one("SELECT COUNT(*) FROM crew_queue WHERE run = ?1", &[&run])
    });
    let (psent, phops) = crew_tasks::parked_count(db, from, run, since);
    (sent + psent, hops + phops)
}

/// The queues as lines for the `crew` tool.
pub(super) fn queue_lines(inner: &Inner, n: u32) -> String {
    let Ok(mut stmt) = inner.db.prepare(
        "SELECT stage, priority, run, task, task_id FROM crew_queue WHERE workspace = ?1
         ORDER BY priority DESC, enqueued_at, rowid",
    ) else {
        return String::new();
    };
    let rows: Vec<(String, i64, String, String, Option<String>)> = stmt
        .query_map([n], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?))
        })
        .into_iter()
        .flatten()
        .flatten()
        .collect();
    let mut out = String::new();
    if !rows.is_empty() {
        out.push_str("\nWaiting in a stage queue (next first):\n");
    }
    for (stage, prio, run, task, id) in rows {
        let id = id.map(|i| format!(" [{i}]")).unwrap_or_default();
        let kind = match prio {
            REWORK => "rework",
            NEEDS => "needs",
            _ => "new",
        };
        out.push_str(&format!(
            "- {stage}: {kind}, run {run}{id}: {}\n",
            truncate(&first_line(&task), 80)
        ));
    }
    let parked: Vec<_> = crew_tasks::listing(&inner.db, n)
        .into_iter()
        .filter(|t| matches!(t.state.as_str(), "waiting" | "blocked"))
        .collect();
    if !parked.is_empty() {
        out.push_str("\nTasks waiting on others (`needs`) or blocked:\n");
        for t in parked {
            let why = t
                .block_reason
                .as_deref()
                .map(|w| format!(" ({w}; the owner decides)"))
                .unwrap_or_default();
            out.push_str(&format!(
                "- {} [{}]: {}, needs {}{why}: {}\n",
                t.stage,
                t.id,
                t.state,
                t.needs.join(", "),
                truncate(&first_line(&t.task), 80)
            ));
        }
    }
    out
}

impl Core {
    /// `h` goes to stage `st`: to a free mate of its role now, else into the
    /// queue. The sender's side is done either way, unless it keeps its own
    /// task (`keep`) to go on after this one. The caller runs `switch_due` for
    /// a mate that took it, without the lock.
    pub(super) fn hand_to_stage(
        &self,
        inner: &mut Inner,
        h: &Handing,
        st: &StageTarget,
        needs: &[String],
        keep: bool,
    ) -> Result<Routed> {
        let task_id = new_id("t");
        let deps = if needs.is_empty() {
            Deps::Ready
        } else {
            crew_tasks::deps(&inner.db, needs)
        };
        if deps != Deps::Ready {
            // Parked out of the queue: settling queues it once its needs are
            // done, or blocks it when one already failed.
            crew_tasks::create(
                &inner.db, &task_id, h, &st.stage, &st.role, needs, "waiting", None,
            );
            self.hand_over_from(
                inner,
                h,
                &format!("Waiting on {} task(s) for {}", needs.len(), st.stage),
                keep,
            )?;
            crew_events::record_for(
                &inner.db,
                &h.from,
                "handoff",
                Some(&h.run),
                &format!(
                    "to stage {}, task {task_id} waits on {}: {}",
                    st.stage,
                    needs.join(", "),
                    truncate(&h.task, 200)
                ),
            );
            // The tasks this one waits on now hold it up: they go first.
            crew_tasks::raise_needed(&inner.db, needs);
            crew_tasks::settle(&inner.db, h.workspace);
            let blocked: Option<String> = inner
                .db
                .query_row(
                    "SELECT block_reason FROM crew_tasks WHERE id = ?1 AND state = 'blocked'",
                    [&task_id],
                    |r| r.get(0),
                )
                .optional()?
                .flatten();
            return Ok(match blocked {
                Some(why) => Routed::Blocked(task_id, why),
                None => Routed::Waiting(task_id),
            });
        }
        crew_tasks::create(
            &inner.db, &task_id, h, &st.stage, &st.role, needs, "ready", None,
        );
        let (priority, prefer) = classify(inner, &h.run, &st.role);
        let until = h.at + AFFINITY_MS;
        let free = if held(&inner.db, h.workspace, &st.stage, &h.run) {
            None
        } else {
            pick_free(
                inner,
                h.workspace,
                &st.role,
                &h.run,
                &h.from,
                None,
                prefer.as_deref(),
                until,
                h.at,
                &HashSet::new(),
            )
        };
        if let Some(to) = free {
            let label = inner.live.get(&to).map(Live::label).unwrap_or_default();
            self.hand_over_from(inner, h, &format!("Handed to {label} ({})", st.stage), keep)?;
            // The claim comes first: the event that delivers the work carries
            // its epoch, so the worker can be fenced by it.
            claim(inner, &to, h, &st.stage, &st.role, Some(&task_id));
            if let Err(e) = self.receive_handoff(inner, h, &to, None, Some(&st.stage)) {
                crew_claims::cancel(&inner.db, &to, &h.run, "the handoff was not delivered");
                crew_tasks::ended(
                    &inner.db,
                    h.workspace,
                    &task_id,
                    "canceled",
                    "the handoff was not delivered",
                );
                return Err(e);
            }
            crew_claims::bind_session(&inner.db, &to, &h.run);
            return Ok(Routed::Taken(to, task_id));
        }
        self.hand_over_from(inner, h, &format!("Queued for {}", st.stage), keep)?;
        crew_tasks::supersede_queued(&inner.db, h.workspace, &st.stage, &h.task, Some(&task_id));
        inner.db.execute(
            "INSERT INTO crew_queue (id, workspace, stage, role, run, from_id, from_label, task,
                                     context, priority, prefer_id, prefer_until, enqueued_at,
                                     handed_at, task_id)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?13, ?14)",
            params![
                new_id("q"),
                h.workspace,
                st.stage,
                st.role,
                h.run,
                h.from,
                h.from_label,
                h.task,
                h.context,
                priority,
                prefer,
                until,
                h.at,
                task_id
            ],
        )?;
        crew_events::record_for(
            &inner.db,
            &h.from,
            "handoff",
            Some(&h.run),
            &format!("to stage {}, queued: {}", st.stage, truncate(&h.task, 200)),
        );
        let place: i64 = inner
            .db
            .query_row(
                "SELECT COUNT(*) FROM crew_queue WHERE workspace = ?1 AND stage = ?2
                   AND (priority > ?3 OR (priority = ?3 AND enqueued_at <= ?4))",
                params![h.workspace, st.stage, priority, h.at],
                |r| r.get(0),
            )
            .unwrap_or(1);
        Ok(Routed::Queued(place.max(1) as usize, task_id))
    }

    /// When work waits in a stage and every mate of its role is busy, the
    /// router posts one card offering another mate (`Review has no free
    /// mate… Start review-2?`). A stage whose mates are all busy once its
    /// oldest task has waited [`PROPOSE_AFTER_MS`]; asked again only when
    /// that wait has doubled since the last card. A role nobody fills gets its
    /// card at once: no wait ends that. Runs the owner paused don't count.
    pub(super) fn propose_mates(&self, now: i64) {
        let inner = self.lock();
        type Row = (u32, String, String, String, i64, i64);
        let rows: Vec<Row> = {
            let Ok(mut stmt) = inner.db.prepare(
                "SELECT workspace, stage, role, run, MIN(enqueued_at), COUNT(*)
                 FROM crew_queue q
                 WHERE NOT EXISTS (SELECT 1 FROM crew_run_holds h
                                   WHERE h.workspace = q.workspace AND h.run = q.run)
                 GROUP BY workspace, stage",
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
                ))
            })
            .into_iter()
            .flatten()
            .flatten()
            .collect()
        };
        // Paused runs count here: a pause doesn't empty the queue, and its
        // end must not ask again before the wait has doubled.
        let waiting: rusqlite::Result<HashSet<String>> = inner
            .db
            .prepare("SELECT DISTINCT workspace, stage FROM crew_queue")
            .and_then(|mut s| {
                s.query_map([], |r| {
                    let (n, stage): (u32, String) = (r.get(0)?, r.get(1)?);
                    Ok(propose_key(n, &stage))
                })?
                .collect()
            });
        let Ok(waiting) = waiting else {
            return;
        };
        for (n, stage, role, run, oldest, count) in rows {
            let key = propose_key(n, &stage);
            if stage_held(&inner.db, n, &stage) {
                continue;
            }
            let mates = role_mates(&inner, n, &role);
            if mates.iter().any(|l| has_free_lane(&inner, &l.rec.id)) {
                continue;
            }
            let wait = now - oldest;
            let asked: i64 = inner
                .db
                .query_row("SELECT value FROM meta WHERE key = ?1", [&key], |r| {
                    r.get::<_, String>(0)
                })
                .ok()
                .and_then(|v| v.parse().ok())
                .unwrap_or(0);
            // The Captain gives the work to a mate that is free elsewhere. The
            // owner is asked only when it had the time and couldn't.
            let elsewhere = !captain_sense::free(&inner, n).is_empty();
            if elsewhere && captain::looked(&inner.db, n, oldest, false) {
                continue;
            }
            // With nobody free it starts one, and the same holds from when it
            // may (core/captain_crew.rs).
            let map = factory::crew_map(&inner.db, &inner.data_dir, n).map;
            let its = captain_crew::spares_the_owner(&inner, n, &map, &role, oldest, now);
            if its.is_some_and(|from| captain::looked(&inner.db, n, from, false)) {
                continue;
            }
            let due = if let (0, Some(from)) = (asked, its) {
                from - oldest + PROPOSE_AFTER_MS
            } else if asked == 0 && mates.is_empty() && !elsewhere {
                0
            } else if asked == 0 {
                PROPOSE_AFTER_MS
            } else {
                asked * 2
            };
            if wait < due {
                continue;
            }
            let _ = inner.db.execute(
                "INSERT INTO meta (key, value) VALUES (?1, ?2)
                 ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                params![key, wait.max(PROPOSE_AFTER_MS).to_string()],
            );
            let text = format!(
                "{stage} has no free mate: {count} waiting, the oldest for {} min. Start {}?",
                wait / 60_000,
                next_name(&mates, &role)
            );
            router_chat::post_proposal(&inner.db, n, &run, &stage, &text, now);
        }
        // A stage whose queue emptied starts over.
        let stale: Vec<String> = inner
            .db
            .prepare("SELECT key FROM meta WHERE key LIKE 'crew_propose:%'")
            .and_then(|mut s| s.query_map([], |r| r.get(0))?.collect())
            .unwrap_or_default();
        for key in stale.into_iter().filter(|k| !waiting.contains(k)) {
            let _ = inner.db.execute("DELETE FROM meta WHERE key = ?1", [&key]);
        }
    }

    /// Gives queued work to the free mates of its role: highest priority,
    /// then oldest, first. What none can take starts a second worker beside a
    /// busy one, where the workspace allows several tasks per mate
    /// (core/second.rs). Run from the tick and after each enqueue.
    pub(super) fn drain_queues(&self) {
        let mut taken = HashSet::new();
        let mut delivered = Vec::new();
        let mut starts: Vec<(String, String, String)> = Vec::new();
        let mut planned: HashMap<String, usize> = HashMap::new();
        {
            let mut inner = self.lock();
            let none: i64 = inner
                .db
                .query_row("SELECT COUNT(*) FROM crew_queue", [], |r| r.get(0))
                .unwrap_or(0);
            if none == 0 {
                return;
            }
            let now = now_ms();
            type Queued = (
                String,
                Handing,
                String,
                String,
                Option<String>,
                i64,
                Option<String>,
                i64,
                Option<String>,
            );
            let rows: Vec<Queued> = {
                let Ok(mut stmt) = inner.db.prepare(
                    "SELECT id, workspace, stage, role, run, from_id, from_label, task, context,
                            prefer_id, prefer_until, handed_at, avoid_id, enqueued_at, task_id
                     FROM crew_queue ORDER BY priority DESC, enqueued_at, rowid",
                ) else {
                    return;
                };
                stmt.query_map([], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        Handing {
                            workspace: r.get(1)?,
                            run: r.get(4)?,
                            from: r.get(5)?,
                            from_label: r.get(6)?,
                            task: r.get(7)?,
                            context: r.get(8)?,
                            at: r.get(11)?,
                        },
                        r.get::<_, String>(2)?,
                        r.get::<_, String>(3)?,
                        r.get::<_, Option<String>>(9)?,
                        r.get::<_, i64>(10)?,
                        r.get::<_, Option<String>>(12)?,
                        r.get::<_, i64>(13)?,
                        r.get::<_, Option<String>>(14)?,
                    ))
                })
                .into_iter()
                .flatten()
                .flatten()
                .collect()
            };
            for (id, mut h, stage, role, prefer, until, avoid, enqueued_at, task_id) in rows {
                if held(&inner.db, h.workspace, &stage, &h.run)
                    || super::crew_delegate::reserved(&inner, &id, now)
                {
                    continue;
                }
                // The mate whose claim lapsed isn't offered the work again
                // for a while.
                let avoid = avoid.filter(|_| now < enqueued_at + AFFINITY_MS);
                let Some(to) = pick_free(
                    &inner,
                    h.workspace,
                    &role,
                    &h.run,
                    &h.from,
                    avoid.as_deref(),
                    prefer.as_deref(),
                    until,
                    now,
                    &taken,
                ) else {
                    if let Some(mate) = second::host(
                        &inner,
                        h.workspace,
                        &role,
                        &h.from,
                        avoid.as_deref(),
                        prefer.as_deref(),
                        &planned,
                    ) {
                        *planned.entry(mate.clone()).or_default() += 1;
                        starts.push((mate, id, role));
                    }
                    continue;
                };
                claim(&inner, &to, &h, &stage, &role, task_id.as_deref());
                super::crew_delegate::with_draft(&inner.db, &id, &mut h);
                if let Err(e) = self.receive_handoff(&mut inner, &h, &to, None, Some(&stage)) {
                    tracing::warn!("queued handoff {id} for {to}: {e}");
                    crew_claims::cancel(&inner.db, &to, &h.run, "the handoff was not delivered");
                    continue;
                }
                crew_claims::bind_session(&inner.db, &to, &h.run);
                let _ = inner
                    .db
                    .execute("DELETE FROM crew_queue WHERE id = ?1", [&id]);
                taken.insert(to.clone());
                delivered.push(to);
            }
        }
        for to in delivered {
            self.switch_due(Some(&to));
        }
        for (mate, row, role) in starts {
            // The task stays queued, and the next tick tries again.
            if let Err(e) = self.start_second_for(&mate, &row, &role) {
                tracing::debug!("no second worker beside {mate} for {row}: {e}");
            }
        }
    }

    /// The `next` tool (#563): the mate pulls the oldest highest-priority task
    /// waiting in a stage its role serves, and claims it. The task arrives as
    /// its next message, in the run's session, once this turn ends (the same
    /// way a handoff reaches a free mate). The answer says what was taken, or
    /// that nothing waits.
    pub(super) fn on_next(&self, mate_id: &str, epoch: Option<i64>) -> Result<String, String> {
        let mut inner = self.lock();
        let run = factory::current_run(&inner, mate_id);
        crew_claims::fence(&inner.db, mate_id, run.as_deref(), epoch, "next")?;
        let Some(n) = inner
            .live
            .get(mate_id)
            .map(|l| sessions::runs_in(&inner.db, &l.rec))
        else {
            return Err("you are not an open mate".into());
        };
        if !factory::crew_on(&inner.db, n) {
            return Err("Crew is off in this workspace: there are no stage queues".into());
        }
        // Taking new work would end the claim as done: say so instead.
        if let Some((held_run, stage)) = crew_claims::working(&inner.db, mate_id) {
            return Err(format!(
                "you still hold stage `{stage}` of run {held_run}: hand it off, `complete` it \
                 (done, failed or blocked) or `wait` before you call `next`"
            ));
        }
        let map = factory::crew_map(&inner.db, &inner.data_dir, n).map;
        let served: Vec<String> = map
            .stages
            .iter()
            .filter(|s| has_role(&inner.db, inner.live.get(mate_id), mate_id, &s.role))
            .map(|s| s.name.clone())
            .collect();
        if served.is_empty() {
            return Err("no stage of the crew map is served by your role".into());
        }
        let me = second::mate_of(&inner.db, mate_id);
        if me != mate_id
            && !second::free(&inner, &me)
                .iter()
                .any(|l| l.rec.id == mate_id)
        {
            return Err("you take no more work: end your turn".into());
        }
        let now = now_ms();
        type Row = (
            String,
            Handing,
            String,
            String,
            Option<String>,
            i64,
            Option<String>,
            i64,
            Option<String>,
        );
        let rows: Vec<Row> = {
            let mut stmt = inner
                .db
                .prepare(
                    "SELECT id, workspace, stage, role, run, from_id, from_label, task, context,
                            prefer_id, prefer_until, handed_at, avoid_id, enqueued_at, task_id
                     FROM crew_queue WHERE workspace = ?1
                     ORDER BY priority DESC, enqueued_at, rowid",
                )
                .map_err(|e| e.to_string())?;
            let rows: Vec<Row> = stmt
                .query_map([n], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        Handing {
                            workspace: r.get(1)?,
                            run: r.get(4)?,
                            from: r.get(5)?,
                            from_label: r.get(6)?,
                            task: r.get(7)?,
                            context: r.get(8)?,
                            at: r.get(11)?,
                        },
                        r.get::<_, String>(2)?,
                        r.get::<_, String>(3)?,
                        r.get::<_, Option<String>>(9)?,
                        r.get::<_, i64>(10)?,
                        r.get::<_, Option<String>>(12)?,
                        r.get::<_, i64>(13)?,
                        r.get::<_, Option<String>>(14)?,
                    ))
                })
                .map_err(|e| e.to_string())?
                .flatten()
                .collect();
            rows
        };
        // The same offers as the drain: not your own handoff back, not work
        // whose claim you just lost, and a bounced run waits for the mate
        // that held it only while that one has a free lane.
        let pick = rows
            .into_iter()
            .find(|(id, h, stage, _, prefer, until, avoid, enq, _)| {
                served.contains(stage)
                    && !super::crew_delegate::reserved(&inner, id, now)
                    && !held(&inner.db, n, stage, &h.run)
                    && second::mate_of(&inner.db, &h.from) != me
                    && !crew_waits::parked_on(&inner.db, mate_id, &h.run)
                    && !(now < enq + AFFINITY_MS
                        && avoid
                            .as_deref()
                            .is_some_and(|a| second::mate_of(&inner.db, a) == me))
                    && match prefer.as_deref() {
                        Some(p) if p != mate_id && now < *until => !has_free_lane(&inner, p),
                        _ => true,
                    }
            });
        let Some((id, mut h, stage, role, _, _, _, _, task_id)) = pick else {
            let held: Vec<&String> = served
                .iter()
                .filter(|s| stage_held(&inner.db, n, s))
                .collect();
            let held = if held.is_empty() {
                String::new()
            } else {
                format!(
                    " ({} held by the owner)",
                    held.iter()
                        .map(|s| format!("`{s}`"))
                        .collect::<Vec<_>>()
                        .join(", ")
                )
            };
            return Ok(format!(
                "Nothing is waiting in {}{held}. Pause (end your turn) or read the feed; ttyl hands \
                 you work when it arrives.",
                served
                    .iter()
                    .map(|s| format!("`{s}`"))
                    .collect::<Vec<_>>()
                    .join(", ")
            ));
        };
        claim(&inner, mate_id, &h, &stage, &role, task_id.as_deref());
        super::crew_delegate::with_draft(&inner.db, &id, &mut h);
        if let Err(e) = self.receive_handoff(&mut inner, &h, mate_id, None, Some(&stage)) {
            crew_claims::cancel(&inner.db, mate_id, &h.run, "the handoff was not delivered");
            return Err(e.to_string());
        }
        crew_claims::bind_session(&inner.db, mate_id, &h.run);
        let _ = inner
            .db
            .execute("DELETE FROM crew_queue WHERE id = ?1", [&id]);
        Ok(format!(
            "Claimed {} for stage `{stage}` (run {}): {}. It arrives as your next message when \
             this turn ends; end the turn now.",
            task_id
                .as_deref()
                .map_or("a task".into(), |t| format!("task {t}")),
            h.run,
            truncate(&first_line(&h.task), 120)
        ))
    }

    /// Checks the `guard:` of the map edge the handoff of `from` to stage
    /// `st` takes (#563): `pr_open`, `ci_green`, `needs_done` or a command
    /// (core/crew_guard.rs). A failed one refuses the handoff with its
    /// reason, and is logged. `cwd` is the sender's working folder.
    pub(super) fn check_guards(
        &self,
        from: &str,
        st: &StageTarget,
        cwd: Option<&str>,
    ) -> Result<(), String> {
        self.check_edge_guards(from, st, cwd, false)
    }

    pub(super) fn check_edge_guards(
        &self,
        from: &str,
        st: &StageTarget,
        cwd: Option<&str>,
        required_ci: bool,
    ) -> Result<(), String> {
        let guards = {
            let inner = self.lock();
            let n = inner
                .live
                .get(from)
                .map_or(1, |l| sessions::runs_in(&inner.db, &l.rec));
            let map = factory::crew_map(&inner.db, &inner.data_dir, n).map;
            let held = crew_claims::held_on(&inner.db, from, None);
            let stages: Vec<&crew::Stage> = match &held {
                Some((_, _, s)) if !required_ci || s != crew_claims::DIRECT => {
                    map.stage(s).into_iter().collect()
                }
                _ => map
                    .stages
                    .iter()
                    .filter(|s| has_role(&inner.db, inner.live.get(from), from, &s.role))
                    .collect(),
            };
            let mut guards = vec![];
            for e in stages
                .iter()
                .flat_map(|s| s.to.iter())
                .filter(|e| e.stage == st.stage)
            {
                for g in e
                    .guard
                    .as_deref()
                    .map(crew_guard::parse)
                    .unwrap_or_default()
                {
                    if !guards.contains(&g) {
                        guards.push(g);
                    }
                }
            }
            if required_ci {
                guards.retain(|guard| *guard != crew_guard::Guard::CiGreen);
            }
            if guards.is_empty() {
                return Ok(());
            }
            let refuse = |g: &crew_guard::Guard, why: &str| {
                crew_events::record_for(
                    &inner.db,
                    from,
                    "guard_failed",
                    held.as_ref().map(|h| h.1.as_str()),
                    &format!("to stage {}: {} failed: {why}", st.stage, g.name()),
                );
                format!(
                    "handoff to `{}` refused: guard `{}` failed: {why}. Fix that and hand off \
                     again.",
                    st.stage,
                    g.name()
                )
            };
            if guards.contains(&crew_guard::Guard::NeedsDone) {
                let run = held
                    .as_ref()
                    .map(|h| h.1.clone())
                    .or_else(|| factory::current_run(&inner, from));
                let own: Option<String> = held.as_ref().and_then(|(_, run, _)| {
                    inner
                        .db
                        .query_row(
                            "SELECT task_id FROM crew_claims WHERE mate_id = ?1 AND run = ?2
                               AND state = 'claimed'",
                            params![from, run],
                            |r| r.get(0),
                        )
                        .optional()
                        .ok()
                        .flatten()
                        .flatten()
                });
                if let Some(run) = run {
                    if let Err(why) = crew_guard::needs_done(&inner.db, &run, own.as_deref()) {
                        return Err(refuse(&crew_guard::Guard::NeedsDone, &why));
                    }
                }
            }
            (guards, held.map(|h| h.1))
        };
        let (guards, run) = guards;
        let gh = ttyl_setup::Env::current().find("gh");
        crew_guard::run_external(&guards, cwd.map(std::path::Path::new), gh.as_deref()).map_err(
            |(g, why)| {
                let inner = self.lock();
                crew_events::record_for(
                    &inner.db,
                    from,
                    "guard_failed",
                    run.as_deref(),
                    &format!("to stage {}: {} failed: {why}", st.stage, g.name()),
                );
                format!(
                    "handoff to `{}` refused: guard `{}` failed: {why}. Fix that and hand off \
                     again.",
                    st.stage,
                    g.name()
                )
            },
        )
    }

    /// The owner holds (`held`) or releases stage `stage` of workspace `n`
    /// (#948). A held stage hands nothing out, to a free mate or to `next`;
    /// claims already held go on and handoffs still queue. Releasing it gives
    /// the queue to free mates at once. True when this changed anything.
    pub fn crew_stage_hold(&self, n: u32, stage: &str, held: bool) -> Result<bool> {
        let changed = {
            let inner = self.lock();
            if !factory::crew_on(&inner.db, n) {
                return Err(CoreError::Conflict(
                    "Crew is off in this workspace: there are no stages to hold".into(),
                ));
            }
            let map = factory::crew_map(&inner.db, &inner.data_dir, n).map;
            if !map.stages.iter().any(|s| s.name == stage) {
                return Err(CoreError::NotFound(format!(
                    "no stage `{stage}` in the crew map"
                )));
            }
            let changed = if held {
                inner.db.execute(
                    "INSERT OR IGNORE INTO crew_holds (workspace, stage, held_by, held_at)
                     VALUES (?1, ?2, 'owner', ?3)",
                    params![n, stage, now_ms()],
                )?
            } else {
                inner.db.execute(
                    "DELETE FROM crew_holds WHERE workspace = ?1 AND stage = ?2",
                    params![n, stage],
                )?
            } > 0;
            if changed {
                let (kind, text) = if held {
                    ("stage_held", "the owner held")
                } else {
                    ("stage_released", "the owner released")
                };
                crew_events::record(
                    &inner.db,
                    n,
                    kind,
                    None,
                    None,
                    &format!("{text} stage {stage}"),
                );
            }
            changed
        };
        if changed && !held {
            self.drain_queues();
        }
        Ok(changed)
    }

    /// What `ttyl crew debug` shows for workspace `n` (#565): the queues in
    /// drain order, who works each stage, the latest claims and the log's
    /// tail (`tail` events, newest last).
    pub fn crew_debug(&self, n: u32, tail: u32) -> Result<CrewDebug> {
        let inner = self.lock();
        let mut out = CrewDebug {
            workspace: n,
            crew: factory::crew_on(&inner.db, n),
            talking: Self::talking(&inner, n),
            ..Default::default()
        };
        if !out.crew {
            return Ok(out);
        }
        out.max_running = Some(self.running_cap(&inner));
        let loaded = factory::crew_map(&inner.db, &inner.data_dir, n);
        out.warnings = loaded.warnings.clone();
        out.warnings.extend(loaded.error.clone());
        out.queue = inner
            .db
            .prepare(
                "SELECT stage, role, priority, run, from_label, task, enqueued_at, prefer_id,
                        prefer_until FROM crew_queue WHERE workspace = ?1
                 ORDER BY priority DESC, enqueued_at, rowid",
            )?
            .query_map([n], |r| {
                let prio: i64 = r.get(2)?;
                let prefer: Option<String> = r.get(7)?;
                let until: i64 = r.get(8)?;
                Ok(CrewQueued {
                    stage: r.get(0)?,
                    role: r.get(1)?,
                    kind: match prio {
                        REWORK => "rework",
                        NEEDS => "needs",
                        _ => "new",
                    }
                    .into(),
                    run_tag: live_talks::run_tag(&inner.db, &r.get::<_, String>(3)?),
                    run: r.get(3)?,
                    from: r.get(4)?,
                    task: r.get(5)?,
                    enqueued_at: r.get(6)?,
                    prefer_until: prefer.as_ref().map(|_| until),
                    prefer,
                })
            })?
            .collect::<rusqlite::Result<_>>()?;
        for s in &loaded.map.stages {
            let mates = role_mates(&inner, n, &s.role)
                .into_iter()
                .flat_map(|l| std::iter::once(l).chain(second::open(&inner, &l.rec.id)))
                .map(|l| {
                    let busy = l.derived.status != Status::Waiting;
                    // The run it holds now (this stage's claim first, a direct
                    // one last), not the last thing handed to it: that can be
                    // a task that already ended.
                    let run = busy
                        .then(|| {
                            let held: Option<String> = inner
                                .db
                                .query_row(
                                    "SELECT run FROM crew_claims
                                     WHERE mate_id = ?1 AND workspace = ?2 AND state = 'claimed'
                                     ORDER BY (wait_kind IS NOT NULL), (stage = ?3) DESC, (stage = 'direct'),
                                              claimed_at DESC, rowid DESC LIMIT 1",
                                    params![l.rec.id, n, s.name],
                                    |r| r.get(0),
                                )
                                .optional()
                                .ok()
                                .flatten();
                            held.or_else(|| {
                                inner
                                    .db
                                    .query_row(
                                        "SELECT run FROM handoffs WHERE to_id = ?1
                                         ORDER BY created_at DESC LIMIT 1",
                                        [&l.rec.id],
                                        |r| r.get(0),
                                    )
                                    .optional()
                                    .ok()
                                    .flatten()
                            })
                        })
                        .flatten();
                    CrewStageMate {
                        mate_id: l.rec.id.clone(),
                        label: l.label(),
                        busy,
                        run,
                    }
                })
                .collect();
            let hold: Option<(i64, String)> = inner
                .db
                .query_row(
                    "SELECT held_at, held_by FROM crew_holds WHERE workspace = ?1 AND stage = ?2",
                    params![n, s.name],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()?;
            out.stages.push(CrewStageView {
                held: hold.is_some(),
                held_at: hold.as_ref().map(|h| h.0),
                held_by: hold.map(|h| h.1),
                stage: s.name.clone(),
                role: s.role.clone(),
                mates,
                queued: out.queue.iter().filter(|q| q.stage == s.name).count() as u32,
                to: s
                    .to
                    .iter()
                    .map(|e| CrewStageEdge {
                        stage: e.stage.clone(),
                        when: e.when.clone(),
                        guard: e.guard.clone(),
                        bounces: e.bounces,
                    })
                    .collect(),
            });
        }
        out.leases = inner
            .db
            .prepare(
                "SELECT stage, run, mate_id, epoch, lease_until, task, claimed_at, wait_kind,
                        wait_note, wait_since, wait_until FROM crew_claims
                 WHERE workspace = ?1 AND state = 'claimed' ORDER BY claimed_at, rowid",
            )?
            .query_map([n], |r| {
                Ok(CrewLease {
                    stage: r.get(0)?,
                    run_tag: live_talks::run_tag(&inner.db, &r.get::<_, String>(1)?),
                    run: r.get(1)?,
                    mate_id: r.get(2)?,
                    epoch: r.get(3)?,
                    lease_until: r.get(4)?,
                    task: r.get(5)?,
                    claimed_at: r.get(6)?,
                    wait: r
                        .get::<_, Option<String>>(7)?
                        .map(|on| {
                            Ok::<_, rusqlite::Error>(CrewWait {
                                on,
                                note: r.get::<_, Option<String>>(8)?.unwrap_or_default(),
                                since: r.get::<_, Option<i64>>(9)?.unwrap_or(0),
                                until: r.get(10)?,
                            })
                        })
                        .transpose()?,
                })
            })?
            .collect::<rusqlite::Result<_>>()?;
        let events = |claims_only: bool, take: u32| -> Result<Vec<CrewEvent>> {
            let mut v: Vec<CrewEvent> = inner
                .db
                .prepare(
                    "SELECT seq, at, kind, mate_id, run, detail FROM crew_events
                     WHERE workspace = ?1
                       AND (?2 = 0 OR kind IN ('claim', 'claim_done', 'claim_lost',
                                               'claim_refused', 'requeue'))
                     ORDER BY seq DESC LIMIT ?3",
                )?
                .query_map(params![n, claims_only, take.clamp(1, 200)], |r| {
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
            v.reverse();
            Ok(v)
        };
        out.tasks = crew_tasks::listing(&inner.db, n);
        out.claims = events(true, 10)?;
        out.events = events(false, tail)?;
        out.last_seq = inner
            .db
            .query_row(
                "SELECT last FROM crew_event_seq WHERE workspace = ?1",
                [n],
                |r| r.get(0),
            )
            .optional()?
            .unwrap_or(0);
        Ok(out)
    }
}
