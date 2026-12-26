//! What each mate costs (`GET /v1/stats`, issue #485): its worker's and
//! agent's memory footprint and open files, its state, and how long its
//! last wake took: worker started → channel connected → session ready →
//! first output. Every number that a change to how mates run has to be
//! checked against comes from here. Each mate's prompt cache too: the
//! conversation's size, and what the first turn after a wake or a
//! compaction read from the cache (core/compact.rs).

use std::time::Instant;

use serde::Serialize;

use super::compact::{Cache, FirstTurn};
use super::{Core, Inner};
use crate::procstats::{self, Usage};

/// When each step of a session's start happened, measured from the moment
/// ttyld launched its worker. Steps that haven't happened yet are `None`.
#[derive(Debug, Clone, Default)]
pub(super) struct Timing {
    began: Option<Instant>,
    /// When the first message reached the session. A pre-warmed session
    /// idles before it, so first output counts from here, not from launch.
    asked: Option<Instant>,
    pub connected_ms: Option<u64>,
    pub ready_ms: Option<u64>,
    pub first_output_ms: Option<u64>,
    /// How many sessions this mate has started since ttyld did.
    pub starts: u32,
    /// This session's worker came from the warm spare (issue #491).
    pub spare: bool,
}

/// What a step marked: the first time it happens in a session logs one line.
pub(super) enum Step {
    Connected,
    Ready,
    FirstOutput,
}

impl Timing {
    /// A session is being launched: the clock starts and the steps clear.
    pub fn begin(&mut self) {
        *self = Timing {
            began: Some(Instant::now()),
            starts: self.starts + 1,
            ..Timing::default()
        };
    }

    /// A message arrived: the first one in a session starts the clock that
    /// first output is measured on.
    pub fn asked(&mut self) {
        if self.began.is_some() && self.asked.is_none() {
            self.asked = Some(Instant::now());
        }
    }

    /// Records `step` unless it already has been; the milliseconds since
    /// launch when it is the first time.
    pub fn mark(&mut self, step: Step) -> Option<u64> {
        let began = self.began?;
        // First output answers a message, so it counts from the message
        // when there was one after launch (not the pre-warm idle time).
        let from = match (&step, self.asked) {
            (Step::FirstOutput, Some(a)) => a,
            _ => began,
        };
        let ms = from.elapsed().as_millis() as u64;
        let slot = match step {
            Step::Connected => &mut self.connected_ms,
            Step::Ready => &mut self.ready_ms,
            Step::FirstOutput => &mut self.first_output_ms,
        };
        if slot.is_some() {
            return None;
        }
        *slot = Some(ms);
        Some(ms)
    }
}

/// A mate's session cost and last wake.
#[derive(Debug, Clone, Serialize)]
pub struct MateStats {
    pub id: String,
    pub number: u32,
    /// `working` (a turn is running), `loaded` (a session waits) or
    /// `asleep` (no session).
    pub state: &'static str,
    /// The worker's pid, when ttyld started one and it still runs.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pid: Option<u32>,
    /// Bytes: the worker, its agent and what they started.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub footprint_bytes: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub open_files: Option<u32>,
    /// Sessions started since ttyld did.
    pub starts: u32,
    /// Milliseconds from launching the worker to its channel connecting.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub connected_ms: Option<u64>,
    /// ... to the agent's session being ready (it reported its commands).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ready_ms: Option<u64>,
    /// ... to the first output of a turn.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub first_output_ms: Option<u64>,
    /// The last session's worker was the warm spare, not a fresh start.
    pub spare: bool,
    /// Tokens in its conversation after its last turn, when its agent said.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub context_tokens: Option<u64>,
    /// How long its agent's prompt cache keeps the conversation: what its
    /// turns reported, else the agent's default.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cache_ttl_ms: Option<u64>,
    /// What the first turn after its last wake read (issue #490).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub first_turn_after_wake: Option<FirstTurn>,
    /// ... and after its last compaction (issue #495).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub first_turn_after_compaction: Option<FirstTurn>,
    /// Compactions ttyld ran since it started.
    pub compactions: u32,
}

/// How long sessions took to be ready, since ttyld started: the last
/// [`WAKES_KEPT`] of each kind.
#[derive(Debug, Clone, Serialize, Default, PartialEq, Eq)]
pub struct WakeGroup {
    pub count: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub median_ready_ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_ready_ms: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Default, PartialEq, Eq)]
pub struct Wakes {
    /// Claude sessions whose worker was the warm spare.
    pub claude_with_spare: WakeGroup,
    /// Claude sessions that started their worker.
    pub claude_cold: WakeGroup,
    /// Codex and ACP sessions (their agents have the warm pool).
    pub other: WakeGroup,
}

/// Launch to session ready, for one session.
#[derive(Debug, Clone, Copy)]
pub(super) struct Wake {
    pub spare: bool,
    pub other_agent: bool,
    pub ready_ms: u64,
}

const WAKES_KEPT: usize = 200;

pub(super) fn keep_wake(wakes: &mut std::collections::VecDeque<Wake>, w: Wake) {
    if wakes.len() >= WAKES_KEPT {
        wakes.pop_front();
    }
    wakes.push_back(w);
}

fn group<'a>(it: impl Iterator<Item = &'a Wake>) -> WakeGroup {
    let mut v: Vec<u64> = it.map(|w| w.ready_ms).collect();
    v.sort_unstable();
    WakeGroup {
        count: v.len() as u32,
        // Even counts take the upper middle, which never flatters.
        median_ready_ms: v.get(v.len() / 2).copied(),
        max_ready_ms: v.last().copied(),
    }
}

pub(super) fn summarize(wakes: &std::collections::VecDeque<Wake>) -> Wakes {
    Wakes {
        claude_with_spare: group(wakes.iter().filter(|w| !w.other_agent && w.spare)),
        claude_cold: group(wakes.iter().filter(|w| !w.other_agent && !w.spare)),
        other: group(wakes.iter().filter(|w| w.other_agent)),
    }
}

/// Processes shared by every mate, so no one mate owns them.
#[derive(Debug, Clone, Serialize)]
pub struct SharedStats {
    /// The warm Codex/ACP agent pool's broker and its agents.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pool_footprint_bytes: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pool_open_files: Option<u32>,
    /// The warm spare worker waiting for the next Claude mate, when one is up.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub spare_footprint_bytes: Option<u64>,
}

#[derive(Debug, Clone, Serialize)]
pub struct Stats {
    /// ttyld itself.
    pub ttyld_footprint_bytes: Option<u64>,
    pub ttyld_open_files: Option<u32>,
    pub shared: SharedStats,
    pub wakes: Wakes,
    pub mates: Vec<MateStats>,
    /// What every mate's worker costs together, plus the pool and ttyld.
    pub total_footprint_bytes: u64,
}

/// What a mate shows as, from what ttyld holds for it.
pub(super) fn state_of(l: &super::Live) -> &'static str {
    if l.asleep.is_some() {
        "asleep"
    } else if l.turns.last().is_some_and(|t| t.ended_at.is_none()) {
        "working"
    } else {
        "loaded"
    }
}

impl Core {
    /// Every open mate's cost now. Reads the process table once.
    pub fn stats(&self) -> Stats {
        // Under the lock: who is live and which pid is each one's. The
        // process reads come after it, so a slow `ps` holds nothing up.
        type Row = (String, u32, &'static str, Option<u32>, Timing, Cache);
        let rows: Vec<Row> = {
            let inner = self.lock();
            let mut v: Vec<_> = inner
                .live
                .values()
                .filter(|l| !l.closing)
                .map(|l| {
                    (
                        l.rec.id.clone(),
                        l.rec.number,
                        state_of(l),
                        self.engine.pid(&l.rec.id),
                        l.timing.clone(),
                        l.cache.clone(),
                    )
                })
                .collect();
            v.sort_by_key(|r| r.1);
            v
        };
        let table = procstats::table();
        // The pool's broker is detached, so it hangs off whichever worker
        // started it (or off init); find it by the socket it serves and
        // keep it out of that worker's number.
        let sock = crate::engine::pool_socket(&self.cfg.data_dir);
        let sock = sock.to_string_lossy();
        let broker: Vec<u32> = table
            .iter()
            .filter(|p| p.command.contains(sock.as_ref()))
            .map(|p| p.pid)
            .collect();
        let pool = broker
            .iter()
            .filter_map(|&pid| procstats::tree_usage(pid, &table, &[]))
            .fold(None::<Usage>, |acc, u| {
                let mut a = acc.unwrap_or_default();
                a += u;
                Some(a)
            });
        let mates: Vec<MateStats> = rows
            .into_iter()
            .map(|(id, number, state, pid, t, cache)| {
                let usage = pid.and_then(|p| procstats::tree_usage(p, &table, &broker));
                MateStats {
                    id,
                    number,
                    state,
                    pid,
                    footprint_bytes: usage.map(|u| u.footprint),
                    open_files: usage.map(|u| u.open_files),
                    starts: t.starts,
                    connected_ms: t.connected_ms,
                    ready_ms: t.ready_ms,
                    first_output_ms: t.first_output_ms,
                    spare: t.spare,
                    context_tokens: cache.clock.as_ref().map(|c| c.context),
                    cache_ttl_ms: cache.clock.as_ref().map(|c| c.ttl_ms.max(0) as u64),
                    first_turn_after_wake: cache.after_wake,
                    first_turn_after_compaction: cache.after_compaction,
                    compactions: cache.compactions,
                }
            })
            .collect();
        let own = procstats::usage(std::process::id());
        let spare = self
            .engine
            .spare_pid()
            .and_then(|p| procstats::tree_usage(p, &table, &[]));
        let total = own.map_or(0, |u| u.footprint)
            + pool.map_or(0, |u| u.footprint)
            + spare.map_or(0, |u| u.footprint)
            + mates.iter().filter_map(|m| m.footprint_bytes).sum::<u64>();
        Stats {
            ttyld_footprint_bytes: own.map(|u| u.footprint),
            ttyld_open_files: own.map(|u| u.open_files),
            shared: SharedStats {
                pool_footprint_bytes: pool.map(|u| u.footprint),
                pool_open_files: pool.map(|u| u.open_files),
                spare_footprint_bytes: spare.map(|u| u.footprint),
            },
            wakes: summarize(&self.wakes.lock().unwrap()),
            mates,
            total_footprint_bytes: total,
        }
    }

    /// Marks `step` in mate `id`'s session start, logging the first time:
    /// one line per wake, so a log says what a wake cost.
    pub(super) fn mark_step(&self, inner: &mut Inner, id: &str, step: Step) {
        let Some(l) = inner.live.get_mut(id) else {
            return;
        };
        let which = match step {
            Step::Connected => "worker connected",
            Step::Ready => "session ready",
            Step::FirstOutput => "first output",
        };
        let ready = matches!(step, Step::Ready);
        if let Some(ms) = l.timing.mark(step) {
            tracing::info!(
                "mate {} wake: {which} after {ms} ms (start #{}{})",
                l.label(),
                l.timing.starts,
                if l.timing.spare { ", spare worker" } else { "" }
            );
            if ready {
                keep_wake(
                    &mut self.wakes.lock().unwrap(),
                    Wake {
                        spare: l.timing.spare,
                        other_agent: crate::agents::other_agent(l.rec.model.as_deref()),
                        ready_ms: ms,
                    },
                );
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wakes_are_summed_up_apart_by_spare_and_agent() {
        let mut w = std::collections::VecDeque::new();
        for (spare, other_agent, ready_ms) in [
            (true, false, 2400),
            (true, false, 2700),
            (true, false, 2500),
            (false, false, 3500),
            (false, true, 900),
        ] {
            keep_wake(
                &mut w,
                Wake {
                    spare,
                    other_agent,
                    ready_ms,
                },
            );
        }
        let s = summarize(&w);
        assert_eq!(s.claude_with_spare.count, 3);
        assert_eq!(s.claude_with_spare.median_ready_ms, Some(2500));
        assert_eq!(s.claude_with_spare.max_ready_ms, Some(2700));
        assert_eq!(s.claude_cold.median_ready_ms, Some(3500));
        assert_eq!(s.other.count, 1);
        assert_eq!(summarize(&Default::default()), Wakes::default());
    }

    #[test]
    fn only_the_latest_wakes_are_kept() {
        let mut w = std::collections::VecDeque::new();
        for i in 0..(WAKES_KEPT as u64 + 5) {
            keep_wake(
                &mut w,
                Wake {
                    spare: false,
                    other_agent: false,
                    ready_ms: i,
                },
            );
        }
        assert_eq!(w.len(), WAKES_KEPT);
        assert_eq!(w.front().unwrap().ready_ms, 5);
    }

    #[test]
    fn each_step_of_a_start_is_recorded_once_and_a_new_start_clears_them() {
        let mut t = Timing::default();
        // Nothing launched: nothing to measure from.
        assert_eq!(t.mark(Step::Connected), None);
        t.begin();
        assert!(t.mark(Step::Connected).is_some());
        assert_eq!(t.mark(Step::Connected), None);
        assert!(t.mark(Step::Ready).is_some());
        assert_eq!(t.starts, 1);
        t.begin();
        assert_eq!((t.connected_ms, t.ready_ms, t.starts), (None, None, 2));
    }

    #[test]
    fn first_output_counts_from_the_message_not_from_the_launch() {
        let mut t = Timing::default();
        t.begin();
        std::thread::sleep(std::time::Duration::from_millis(60));
        t.asked();
        let ms = t.mark(Step::FirstOutput).unwrap();
        assert!(ms < 50, "{ms}");
    }
}
