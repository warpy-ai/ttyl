//! The weekly drift pass (#786, part of #706): once a week the router reads
//! the crew log and tasks for signs the crew map no longer fits the work,
//! and posts one card with what it found. It only proposes: it never edits
//! the map. Asking for it (`Core::crew_drift`) skips the weekly wait.
//!
//! Signals, all from `crew_events` and `crew_tasks`:
//! - work with no stage: handoffs sent straight to a mate, outside any stage;
//! - a stage idle: no task entered it for [`IDLE_MS`];
//! - a stage that runs come back to again and again (rework);
//! - a stage where tasks pile up: open for over a day.
//!
//! Like the rest of the crew map work it ships dark: nothing runs unless
//! `factory::crew_on`, and the tick leaves a `manual` workspace alone.

use rusqlite::{params, Connection};
use ttyl_api::api::{CrewMapRescan, MapMode};

use super::crew_map_apply::load_mode;
use super::{captain, factory, now_ms, router_chat, workspaces, Core, Result};

/// One proposal per this long, unless asked.
pub(super) const WEEK_MS: i64 = 7 * 86_400_000;
/// A stage nobody handed work to for this long is idle.
pub(super) const IDLE_MS: i64 = 21 * 86_400_000;
/// Work this old and still open is stuck in its stage.
const OPEN_MS: i64 = 86_400_000;
/// How many times a thing must happen in a week to count as a pattern.
const PATTERN: i64 = 3;
/// Most findings one card lists.
const MAX_FINDINGS: usize = 4;

/// What the pass found in workspace `n`, as card lines, worst first.
pub(super) fn findings(db: &Connection, n: u32, stages: &[String], now: i64) -> Vec<String> {
    let week = now - WEEK_MS;
    let mut out = Vec::new();
    let rows = |sql: &str, p: &[&dyn rusqlite::ToSql]| -> Vec<(String, i64)> {
        db.prepare(sql)
            .and_then(|mut s| {
                s.query_map(p, |r| Ok((r.get(0)?, r.get(1)?)))
                    .map(|r| r.flatten().collect())
            })
            .unwrap_or_default()
    };

    // Work that went around the map: `to <mate>: task`, not `to stage ...`.
    for (who, c) in rows(
        "SELECT substr(detail, 4, instr(detail, ':') - 4) AS who, COUNT(*) AS c
         FROM crew_events
         WHERE workspace = ?1 AND kind = 'handoff' AND at >= ?2
           AND detail LIKE 'to %:%' AND detail NOT LIKE 'to stage %'
         GROUP BY who HAVING c >= ?3 ORDER BY c DESC",
        &[&n, &week, &PATTERN],
    ) {
        out.push(format!(
            "{c} handoffs this week went straight to {who}, outside any stage. \
             Is that a kind of work that needs a stage?"
        ));
    }

    // A stage that keeps getting the same run again: rework bouncing back.
    for (stage, c) in rows(
        "SELECT stage, COUNT(*) AS c FROM (
           SELECT t2.stage AS stage FROM crew_tasks t2
           WHERE t2.workspace = ?1 AND t2.created_at >= ?2
             AND EXISTS (SELECT 1 FROM crew_tasks t1
                         WHERE t1.workspace = t2.workspace AND t1.run = t2.run
                           AND t1.stage = t2.stage AND t1.id != t2.id
                           AND t1.ended_at IS NOT NULL AND t1.ended_at <= t2.created_at)
           GROUP BY t2.run, t2.stage)
         GROUP BY stage HAVING c >= ?3 ORDER BY c DESC",
        &[&n, &week, &PATTERN],
    ) {
        if stages.contains(&stage) {
            out.push(format!(
                "{c} runs came back to `{stage}` more than once this week. \
                 Is its role the right one, or is the stage too broad?"
            ));
        }
    }

    // A stage where work sits open: the bottleneck. Use the time the task
    // became ready (enqueued) or claimed when known so waiting on `needs`
    // doesn't count as sitting open in its stage.
    let old = now - OPEN_MS;
    for (stage, c) in rows(
        "SELECT t.stage, COUNT(*) AS c FROM crew_tasks t
         WHERE t.workspace = ?1 AND t.state IN ('ready', 'claimed')
           AND COALESCE(
                 (SELECT MAX(q.enqueued_at) FROM crew_queue q WHERE q.task_id = t.id),
                 (SELECT MAX(c.claimed_at) FROM crew_claims c WHERE c.task_id = t.id),
                 t.handed_at
               ) < ?2
         GROUP BY t.stage HAVING c >= ?3 ORDER BY c DESC",
        &[&n, &old, &PATTERN],
    ) {
        if stages.contains(&stage) {
            out.push(format!(
                "{c} tasks have been open in `{stage}` for over a day. \
                 It may need another mate, or a second stage."
            ));
        }
    }

    // A stage idle for IDLE_MS, once the log or tasks are old enough to say so
    // (`crew_events` is pruned, `crew_tasks` is not).
    let first: Option<i64> = db
        .query_row(
            "SELECT MIN(at) FROM (
               SELECT MIN(at) AS at FROM crew_events WHERE workspace = ?1
               UNION ALL
               SELECT MIN(created_at) AS at FROM crew_tasks WHERE workspace = ?1
             )",
            [n],
            |r| r.get(0),
        )
        .ok()
        .flatten();
    if first.is_some_and(|f| f <= now - IDLE_MS) {
        let since = now - IDLE_MS;
        for stage in stages {
            let used: i64 = db
                .query_row(
                    "SELECT COUNT(*) FROM crew_tasks
                     WHERE workspace = ?1 AND stage = ?2 AND created_at >= ?3",
                    params![n, stage, since],
                    |r| r.get(0),
                )
                .unwrap_or(1);
            if used == 0 {
                out.push(format!(
                    "Nothing has entered `{stage}` in 3 weeks. Is it still needed?"
                ));
            }
        }
    }
    out.truncate(MAX_FINDINGS);
    out
}

impl Core {
    /// Runs the drift pass for workspace `n` and posts its one card. `outcome`
    /// is `proposed` with the card, or `unchanged` when nothing drifted.
    pub fn crew_drift(&self, n: u32) -> Result<CrewMapRescan> {
        workspaces::check_n(n)?;
        {
            let inner = self.lock();
            if !factory::crew_on(&inner.db, n) {
                return Err(super::CoreError::Conflict(format!(
                    "workspace {n} has no crew: turn `crew` on to check its map"
                )));
            }
        }
        Ok(self.drift_pass(n, now_ms()))
    }

    fn drift_pass(&self, n: u32, now: i64) -> CrewMapRescan {
        let inner = self.lock();
        let _ = inner.db.execute(
            "UPDATE workspaces SET drift_at = ?2 WHERE n = ?1",
            params![n, now],
        );
        let stages: Vec<String> = factory::crew_map(&inner.db, &inner.data_dir, n)
            .map
            .stages
            .into_iter()
            .map(|s| s.name)
            .collect();
        let found = findings(&inner.db, n, &stages, now);
        let card = if found.is_empty() {
            None
        } else {
            let text = format!(
                "Weekly check of the crew map.\n{}\nSay \"map this workspace again\" to \
                 draft a new map.",
                found
                    .iter()
                    .map(|l| format!("- {l}"))
                    .collect::<Vec<_>>()
                    .join("\n")
            );
            router_chat::post_map_card(&inner.db, n, "map_drift", &text)
        };
        drop(inner);
        self.flush_router_chat();
        CrewMapRescan {
            outcome: if card.is_some() {
                "proposed"
            } else {
                "unchanged"
            }
            .into(),
            card,
        }
    }

    /// Runs from the tick: the pass for each workspace with crew on whose
    /// last one was a week ago. The first sight only starts the clock.
    pub(super) fn tick_crew_drift(&self, now: i64) {
        let due: Vec<u32> = {
            let inner = self.lock();
            workspaces::rows(&inner.db)
                .into_iter()
                .filter(|n| factory::crew_on(&inner.db, *n))
                .filter(|n| load_mode(&inner.db, *n) != MapMode::Manual)
                // The Captain gets these findings too, and acts on them.
                .filter(|n| !captain::looked(&inner.db, *n, now - WEEK_MS, true))
                .filter(|n| {
                    let at: Option<i64> = inner
                        .db
                        .query_row("SELECT drift_at FROM workspaces WHERE n = ?1", [n], |r| {
                            r.get(0)
                        })
                        .ok()
                        .flatten();
                    match at {
                        Some(at) => now - at >= WEEK_MS,
                        None => {
                            let _ = inner.db.execute(
                                "UPDATE workspaces SET drift_at = ?2 WHERE n = ?1",
                                params![n, now],
                            );
                            false
                        }
                    }
                })
                .collect()
        };
        for n in due {
            self.drift_pass(n, now);
        }
    }
}
