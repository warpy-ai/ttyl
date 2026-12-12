//! Crew stage queues (#560): `handoff(to: <stage>)` puts work in the stage's
//! queue, or straight to a free mate of the stage's role. Any free mate of
//! the role pulls from the queue, so a role may have several mates.
//!
//! Order is priority, then age: rework (a run that comes back to a role it
//! already went through, e.g. bounced from review) beats work another task
//! `needs` (reserved for #562) beats new work. A bounced run is offered
//! first to the mate that last held it, for [`AFFINITY_MS`]; after that any
//! free mate of the role may take it.
//!
//! Only a workspace with Crew on routes by stage, so this ships dark. Every
//! take, direct or from the queue, writes a `claim` event to the log.

use std::collections::HashSet;

use rusqlite::{params, OptionalExtension};

use ttyl_api::api::{
    CrewDebug, CrewEvent, CrewLease, CrewQueued, CrewStageEdge, CrewStageMate, CrewStageView,
};

use super::crew_claims;
use super::factory::{self, first_line, Handing};
use super::*;

/// How long a bounced run waits for the mate that last held it.
pub(super) const AFFINITY_MS: i64 = 10 * 60_000;
pub(super) const REWORK: i64 = 2;
/// Reserved for `needs` (#562).
#[allow(dead_code)]
pub(super) const NEEDS: i64 = 1;
pub(super) const NEW: i64 = 0;

/// A handoff aimed at a stage of the crew map.
pub(super) struct StageTarget {
    pub stage: String,
    pub role: String,
}

/// What became of a handoff to a stage.
pub(super) enum Routed {
    /// A free mate took it now.
    Taken(String),
    /// Waiting in the queue, at this place (1 is next).
    Queued(usize),
}

fn has_role(db: &rusqlite::Connection, live: Option<&Live>, mate_id: &str, role: &str) -> bool {
    if let Some(l) = live {
        return l.rec.name.as_deref() == Some(role) || l.rec.profile == role;
    }
    db.query_row(
        "SELECT name, profile FROM mates WHERE id = ?1",
        [mate_id],
        |r| Ok((r.get::<_, Option<String>>(0)?, r.get::<_, String>(1)?)),
    )
    .optional()
    .ok()
    .flatten()
    .is_some_and(|(n, p)| n.as_deref() == Some(role) || p == role)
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

/// Open mates of `role` in workspace `n`, by number.
pub(super) fn role_mates<'a>(inner: &'a Inner, n: u32, role: &str) -> Vec<&'a Live> {
    let mut v: Vec<&Live> = inner
        .live
        .values()
        .filter(|l| {
            !l.closing
                && l.rec.workspace == n
                && (l.rec.name.as_deref() == Some(role) || l.rec.profile == role)
        })
        .collect();
    v.sort_by_key(|l| l.rec.number);
    v
}

/// Rework when `run` already went to a mate of `role`; then that mate is who
/// the run prefers. Otherwise new work.
fn classify(inner: &Inner, run: &str, role: &str) -> (i64, Option<String>) {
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

/// The mate to take work of `role`: a free one, not `exclude` or in `taken`.
/// Until `prefer_until` only `prefer` may, while it is open.
#[allow(clippy::too_many_arguments)]
fn pick_free(
    inner: &Inner,
    n: u32,
    role: &str,
    exclude: &str,
    prefer: Option<&str>,
    prefer_until: i64,
    now: i64,
    taken: &HashSet<String>,
) -> Option<String> {
    let free: Vec<&Live> = role_mates(inner, n, role)
        .into_iter()
        .filter(|l| {
            l.rec.id != exclude && !taken.contains(&l.rec.id) && l.derived.status == Status::Waiting
        })
        .collect();
    if let Some(p) = prefer.filter(|p| *p != exclude) {
        let open = inner.live.get(p).is_some_and(|l| !l.closing);
        if open && now < prefer_until {
            return free
                .iter()
                .find(|l| l.rec.id == p)
                .map(|l| l.rec.id.clone());
        }
    }
    free.first().map(|l| l.rec.id.clone())
}

/// `mate_id` took `h` at `stage`: a leased claim, which logs the take.
fn claim(inner: &Inner, mate_id: &str, h: &Handing, stage: &str, role: &str) {
    crew_claims::take(&inner.db, h, stage, role, mate_id);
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
    (sent, hops)
}

/// The queues as lines for the `crew` tool.
pub(super) fn queue_lines(inner: &Inner, n: u32) -> String {
    let Ok(mut stmt) = inner.db.prepare(
        "SELECT stage, priority, run, task FROM crew_queue WHERE workspace = ?1
         ORDER BY priority DESC, enqueued_at, rowid",
    ) else {
        return String::new();
    };
    let rows: Vec<(String, i64, String, String)> = stmt
        .query_map([n], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))
        .into_iter()
        .flatten()
        .flatten()
        .collect();
    if rows.is_empty() {
        return String::new();
    }
    let mut out = String::from("\nWaiting in a stage queue (next first):\n");
    for (stage, prio, run, task) in rows {
        let kind = match prio {
            REWORK => "rework",
            NEEDS => "needs",
            _ => "new",
        };
        out.push_str(&format!(
            "- {stage}: {kind}, run {run}: {}\n",
            truncate(&first_line(&task), 80)
        ));
    }
    out
}

impl Core {
    /// `h` goes to stage `st`: to a free mate of its role now, else into the
    /// queue. The sender's side is done either way. The caller runs
    /// `switch_due` for a mate that took it, without the lock.
    pub(super) fn hand_to_stage(
        &self,
        inner: &mut Inner,
        h: &Handing,
        st: &StageTarget,
    ) -> Result<Routed> {
        let (priority, prefer) = classify(inner, &h.run, &st.role);
        let until = h.at + AFFINITY_MS;
        let free = pick_free(
            inner,
            h.workspace,
            &st.role,
            &h.from,
            prefer.as_deref(),
            until,
            h.at,
            &HashSet::new(),
        );
        if let Some(to) = free {
            let label = inner.live.get(&to).map(Live::label).unwrap_or_default();
            self.hand_over_from(inner, h, &format!("Handed to {label} ({})", st.stage))?;
            // The claim comes first: the event that delivers the work carries
            // its epoch, so the worker can be fenced by it.
            claim(inner, &to, h, &st.stage, &st.role);
            if let Err(e) = self.receive_handoff(inner, h, &to, None) {
                crew_claims::cancel(&inner.db, &to, &h.run, "the handoff was not delivered");
                return Err(e);
            }
            crew_claims::bind_session(&inner.db, &to, &h.run);
            return Ok(Routed::Taken(to));
        }
        self.hand_over_from(inner, h, &format!("Queued for {}", st.stage))?;
        inner.db.execute(
            "INSERT INTO crew_queue (id, workspace, stage, role, run, from_id, from_label, task,
                                     context, priority, prefer_id, prefer_until, enqueued_at,
                                     handed_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?13)",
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
                h.at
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
        Ok(Routed::Queued(place.max(1) as usize))
    }

    /// Gives queued work to the free mates of its role: highest priority,
    /// then oldest, first. Run from the tick and after each enqueue.
    pub(super) fn drain_queues(&self) {
        let mut taken = HashSet::new();
        let mut delivered = Vec::new();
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
            );
            let rows: Vec<Queued> = {
                let Ok(mut stmt) = inner.db.prepare(
                    "SELECT id, workspace, stage, role, run, from_id, from_label, task, context,
                            prefer_id, prefer_until, handed_at, avoid_id, enqueued_at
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
                    ))
                })
                .into_iter()
                .flatten()
                .flatten()
                .collect()
            };
            for (id, h, stage, role, prefer, until, avoid, enqueued_at) in rows {
                // The mate whose claim lapsed isn't offered the work again
                // for a while.
                let mut skip = taken.clone();
                if let Some(a) = avoid.filter(|_| now < enqueued_at + AFFINITY_MS) {
                    skip.insert(a);
                }
                let Some(to) = pick_free(
                    &inner,
                    h.workspace,
                    &role,
                    &h.from,
                    prefer.as_deref(),
                    until,
                    now,
                    &skip,
                ) else {
                    continue;
                };
                claim(&inner, &to, &h, &stage, &role);
                if let Err(e) = self.receive_handoff(&mut inner, &h, &to, None) {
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
    }

    /// What `ttyl crew debug` shows for workspace `n` (#565): the queues in
    /// drain order, who works each stage, the latest claims and the log's
    /// tail (`tail` events, newest last).
    pub fn crew_debug(&self, n: u32, tail: u32) -> Result<CrewDebug> {
        let inner = self.lock();
        let mut out = CrewDebug {
            workspace: n,
            crew: factory::crew_on(&inner.db, n),
            ..Default::default()
        };
        if !out.crew {
            return Ok(out);
        }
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
                .map(|l| {
                    let busy = l.derived.status != Status::Waiting;
                    let run = busy
                        .then(|| {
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
                        .flatten();
                    CrewStageMate {
                        mate_id: l.rec.id.clone(),
                        label: l.label(),
                        busy,
                        run,
                    }
                })
                .collect();
            out.stages.push(CrewStageView {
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
                    })
                    .collect(),
            });
        }
        out.leases = inner
            .db
            .prepare(
                "SELECT stage, run, mate_id, epoch, lease_until FROM crew_claims
                 WHERE workspace = ?1 AND state = 'claimed' ORDER BY claimed_at, rowid",
            )?
            .query_map([n], |r| {
                Ok(CrewLease {
                    stage: r.get(0)?,
                    run: r.get(1)?,
                    mate_id: r.get(2)?,
                    epoch: r.get(3)?,
                    lease_until: r.get(4)?,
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
