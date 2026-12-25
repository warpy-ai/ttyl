//! The baseline of a workspace's team flow (#603): what handoffs, replies,
//! stalls and merge cards looked like before Crew was switched on, and the
//! same numbers for the time with it on, so comparing the two is a diff.
//! Everything comes from what ttyld already keeps (`handoffs`, `messages`,
//! `audit_log`, `merges`); nothing here changes behaviour.

use rusqlite::{params, Connection};
use ttyl_api::api::{CrewBaseline, CrewWindow};

use super::{now_ms, workspaces, Core, Result};

const DAY_MS: i64 = 86_400_000;

/// The `p`th percentile (0..=1) of `xs` by nearest rank, in place.
fn percentile(xs: &mut [f64], p: f64) -> Option<f64> {
    if xs.is_empty() {
        return None;
    }
    xs.sort_by(|a, b| a.total_cmp(b));
    let rank = ((xs.len() as f64) * p).ceil().max(1.0) as usize;
    Some(xs[rank.min(xs.len()) - 1])
}

fn secs(ms: i64) -> f64 {
    ms.max(0) as f64 / 1000.0
}

/// The team flow of workspace `n` in `[from, to)`.
pub(super) fn window(db: &Connection, n: u32, from: i64, to: i64) -> CrewWindow {
    let mut w = CrewWindow {
        from,
        to,
        ..Default::default()
    };
    // Handoffs its mates made in the window, and when each was answered.
    let handoffs: Vec<(String, String, Option<String>, i64)> = db
        .prepare(
            "SELECT h.run, h.to_id, h.msg_id, h.created_at FROM handoffs h
             JOIN mates m ON m.id = h.from_id
             WHERE m.workspace = ?1 AND h.created_at >= ?2 AND h.created_at < ?3",
        )
        .and_then(|mut s| {
            s.query_map(params![n, from, to], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))
            })?
            .collect()
        })
        .unwrap_or_default();
    w.handoffs = handoffs.len() as u32;
    let mut first_of_run: Vec<(String, i64)> = Vec::new();
    let (mut replies, mut waits) = (Vec::new(), Vec::new());
    for (run, to_id, msg_id, at) in &handoffs {
        match first_of_run.iter_mut().find(|(r, _)| r == run) {
            Some((_, t)) => *t = (*t).min(*at),
            None => first_of_run.push((run.clone(), *at)),
        }
        let reply: Option<i64> = db
            .query_row(
                "SELECT MIN(created_at) FROM messages
                 WHERE mate_id = ?1 AND role = 'mate' AND created_at > ?2",
                params![to_id, at],
                |r| r.get(0),
            )
            .ok()
            .flatten();
        match reply {
            Some(t) => replies.push(secs(t - at)),
            None => w.unanswered += 1,
        }
        let delivered: Option<i64> = msg_id.as_deref().and_then(|id| {
            db.query_row(
                "SELECT delivered_at FROM messages WHERE id = ?1",
                [id],
                |r| r.get(0),
            )
            .ok()
            .flatten()
        });
        if let Some(t) = delivered {
            waits.push(secs(t - at));
        }
    }
    w.runs = first_of_run.len() as u32;
    w.handoffs_per_run = (w.runs > 0).then_some(w.handoffs as f64 / w.runs as f64);
    w.reply_median_s = percentile(&mut replies.clone(), 0.5);
    w.reply_p90_s = percentile(&mut replies, 0.9);
    w.wait_median_s = percentile(&mut waits.clone(), 0.5);
    w.wait_p90_s = percentile(&mut waits, 0.9);

    // Stalls and restarts, per day.
    let days = ((to - from).max(1) as f64 / DAY_MS as f64).max(1.0 / 24.0);
    let count = |kind: &str| -> f64 {
        db.query_row(
            "SELECT COUNT(*) FROM audit_log a JOIN mates m ON m.id = a.mate_id
             WHERE m.workspace = ?1 AND a.kind = ?2 AND a.at >= ?3 AND a.at < ?4",
            params![n, kind, from, to],
            |r| r.get::<_, i64>(0),
        )
        .unwrap_or(0) as f64
            / days
    };
    w.session_errors_per_day = count("session_error");
    w.stall_restarts_per_day = count("stall_restart");
    w.restarts_per_day = count("mate_restart");
    w.stall_nudges_per_day = count("stall_nudge");

    // Runs that reached a merge card, and the time to it.
    let (mut to_card, mut to_merged) = (Vec::new(), Vec::new());
    for (run, first) in &first_of_run {
        let card: Option<i64> = db
            .query_row(
                "SELECT MIN(created_at) FROM merges WHERE run = ?1 AND created_at >= ?2",
                params![run, first],
                |r| r.get(0),
            )
            .ok()
            .flatten();
        let Some(card) = card else { continue };
        w.runs_with_card += 1;
        to_card.push(secs(card - first));
        let merged: Option<i64> = db
            .query_row(
                "SELECT MIN(resolved_at) FROM merges WHERE run = ?1 AND state = 'merged'",
                [run],
                |r| r.get(0),
            )
            .ok()
            .flatten();
        if let Some(t) = merged {
            w.cards_merged += 1;
            to_merged.push(secs(t - first));
        }
    }
    w.to_card_median_s = percentile(&mut to_card, 0.5);
    w.to_merged_median_s = percentile(&mut to_merged, 0.5);
    w
}

impl Core {
    /// Workspace `n`'s baseline: the `days` before Crew was switched on and,
    /// if it has been, the period with it on. Never switched on: the last
    /// `days` days are the baseline.
    pub fn crew_baseline(&self, n: u32, days: u32) -> Result<CrewBaseline> {
        let inner = self.lock();
        let s = workspaces::load(&inner.db, n);
        let (on_at, off_at): (Option<i64>, Option<i64>) = inner
            .db
            .query_row(
                "SELECT crew_on_at, crew_off_at FROM workspaces WHERE n = ?1",
                [n],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap_or((None, None));
        let now = now_ms();
        let span = i64::from(days.clamp(1, 365)) * DAY_MS;
        let (before, on) = match on_at {
            Some(t) => (
                window(&inner.db, n, t - span, t),
                Some(window(&inner.db, n, t, off_at.unwrap_or(now))),
            ),
            None => (window(&inner.db, n, now - span, now), None),
        };
        Ok(CrewBaseline {
            workspace: n,
            crew: s.crew,
            crew_on_at: on_at,
            crew_off_at: off_at,
            before,
            on,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn percentiles_use_nearest_rank() {
        assert_eq!(percentile(&mut [], 0.5), None);
        assert_eq!(percentile(&mut [5.0], 0.9), Some(5.0));
        assert_eq!(percentile(&mut [4.0, 1.0, 3.0, 2.0], 0.5), Some(2.0));
        let mut ten: Vec<f64> = (1..=10).map(f64::from).collect();
        assert_eq!(percentile(&mut ten, 0.9), Some(9.0));
    }
}
