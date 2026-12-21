//! Hibernating idle mates (docs/SPEC.md, "Hibernation"). Every open mate
//! and helper keeps a worker process (Node, plus Claude Code or another
//! agent). One that has sat idle for a while is stopped to give the memory
//! back; its conversation stays in its session file, so the next message
//! starts it again where it left off.
//!
//! Only mates whose session ttyld runs headless are put to sleep: one in a
//! terminal (tmux) might be on the owner's screen.

use super::*;

/// Idle this long before sleeping. `TTYL_HIBERNATE_MINUTES` changes it;
/// 0 turns hibernation off.
const MATE_IDLE_MS: i64 = 5 * 60_000;
/// The most recently used mates stay loaded however long they idle, so
/// the ones being switched between answer at once.
/// `TTYL_KEEP_LOADED` changes it; 0 keeps none.
const KEEP_LOADED: usize = 3;

fn keep_loaded() -> usize {
    std::env::var("TTYL_KEEP_LOADED")
        .ok()
        .and_then(|v| v.trim().parse().ok())
        .unwrap_or(KEEP_LOADED)
}
/// Helpers finish a piece of work and wait to be told more; they sleep
/// sooner.
const HELPER_IDLE_MS: i64 = 10 * 60_000;

fn idle_after() -> Option<(i64, i64)> {
    match std::env::var("TTYL_HIBERNATE_MINUTES")
        .ok()
        .and_then(|v| v.trim().parse::<i64>().ok())
    {
        Some(0) => None,
        Some(m) if m > 0 => Some((m * 60_000, (m * 60_000).min(HELPER_IDLE_MS))),
        _ => Some((MATE_IDLE_MS, HELPER_IDLE_MS)),
    }
}

/// Whether an owner message is on its way to the mate, or delivered and
/// not answered yet.
pub(super) fn pending(inner: &Inner, id: &str, now: i64) -> bool {
    let paused = inner
        .live
        .get(id)
        .is_some_and(|l| inner.is_mate_budget_paused(l));
    inner
        .db
        .query_row(
            if paused {
                "SELECT EXISTS (SELECT 1 FROM messages WHERE mate_id = ?1 AND role = 'user'
                                  AND delivered_at IS NOT NULL AND answered_at IS NULL
                                  AND (hold_until IS NULL OR hold_until <= ?2))"
            } else {
                "SELECT EXISTS (SELECT 1 FROM messages WHERE mate_id = ?1 AND role = 'user'
                                  AND (delivered_at IS NULL OR answered_at IS NULL)
                                  AND (hold_until IS NULL OR hold_until <= ?2))"
            },
            params![id, now],
            |r| r.get(0),
        )
        .unwrap_or(true)
}

impl Core {
    /// Whether a spare worker may be kept for the next mate to wake. Not
    /// when the owner keeps no mate loaded (`TTYL_KEEP_LOADED=0`: they want
    /// nothing idle in memory) or hibernation is off, which leaves no
    /// wakes to speed up; the machine's own say (battery, memory) is the
    /// engine's.
    pub(super) fn spare_wanted(&self) -> bool {
        keep_loaded() > 0 && idle_after().is_some()
    }

    /// Puts mates to sleep, from the watchdog: every one idle for long
    /// enough, or under memory pressure the least recently used however
    /// recently, a few at a time (`react`, host.rs). The next ones wait
    /// until those are asleep, so each tick reads the memory they gave back
    /// and the sleeping stops once the pressure eases. With hibernation off,
    /// none sleeps.
    pub(super) fn hibernate_idle(&self, now: i64) {
        let Some((mate_ms, helper_ms)) = idle_after() else {
            return;
        };
        match crate::host::react(self.memory().pressure).sleep {
            None => self.hibernate_older_than(now, mate_ms, helper_ms, keep_loaded(), usize::MAX),
            Some(sweep) => {
                let keep = if sweep.keep_recent { keep_loaded() } else { 0 };
                self.hibernate_older_than(now, 0, 0, keep, sweep.at_once)
            }
        }
    }

    /// Sleeps idle mates, least recently used first, except the `keep` most
    /// recently used awake ones (helpers don't count: they wait to be told
    /// more and go sooner), with no more than `at_once` wrapping up to
    /// sleep at a time.
    pub(super) fn hibernate_older_than(
        &self,
        now: i64,
        mate_ms: i64,
        helper_ms: i64,
        keep: usize,
        at_once: usize,
    ) {
        self.hibernate_within(now, mate_ms, helper_ms, keep, at_once, None);
    }

    /// As [`Core::hibernate_older_than`], with only the mates in `within`
    /// to choose from when it is given (a memory cap names whose memory it
    /// is about, core/mem_caps.rs).
    pub(super) fn hibernate_within(
        &self,
        now: i64,
        mate_ms: i64,
        helper_ms: i64,
        keep: usize,
        at_once: usize,
        within: Option<&std::collections::HashSet<String>>,
    ) {
        let (ids, going) = {
            let inner = self.lock();
            let mut recent: Vec<(i64, &str)> = inner
                .live
                .values()
                .filter(|l| {
                    !l.closing
                        && l.asleep.is_none()
                        && l.channel.is_some()
                        && l.rec.parent.is_none()
                })
                .map(|l| (l.last_activity_at, l.rec.id.as_str()))
                .collect();
            recent.sort_by(|a, b| b.cmp(a));
            let kept: std::collections::HashSet<&str> =
                recent.iter().take(keep).map(|(_, id)| *id).collect();
            let going = inner
                .live
                .values()
                .filter(|l| l.wrap_up.as_ref().is_some_and(|w| w.sleeps()))
                .count();
            let mut due: Vec<&Live> = inner
                .live
                .values()
                .filter(|l| !kept.contains(l.rec.id.as_str()))
                .filter(|l| within.is_none_or(|w| w.contains(&l.rec.id)))
                .filter(|l| {
                    let idle = if l.rec.parent.is_some() {
                        helper_ms
                    } else {
                        mate_ms
                    };
                    !l.closing
                        && l.asleep.is_none()
                        && l.wrap_up.is_none()
                        && l.channel.is_some()
                        && l.derived.status == Status::Waiting
                        && now - l.last_activity_at >= idle
                        && l.waiting.is_empty()
                        && l.background.is_empty()
                        && !l
                            .subagents
                            .iter()
                            .any(|s| s.agent.status == ttyl_api::api::SubagentStatus::Running)
                })
                .collect();
            due.sort_by_key(|l| (l.last_activity_at, l.rec.number));
            let ids: Vec<String> = due.iter().map(|l| l.rec.id.clone()).collect();
            (ids, going)
        };
        let mut left = at_once.saturating_sub(going);
        for id in ids {
            if left == 0 {
                break;
            }
            // A mate in a terminal might be on screen; leave it.
            if self.engine.attach_command(&id).is_some() {
                continue;
            }
            if pending(&self.lock(), &id, now) {
                continue;
            }
            // It wraps its session up first (core/wrap_up.rs).
            if let Err(e) = self.wrap_up(&id, wrap_up::After::Sleep) {
                tracing::warn!("couldn't put {id} to sleep: {e}");
            }
            left -= 1;
        }
    }

    /// Puts the mate to sleep once its wrap-up is over, unless something
    /// came for it meanwhile: then it stays awake and gets it.
    pub(super) fn sleep_now(&self, id: &str) {
        let now = now_ms();
        {
            let mut inner = self.lock();
            let Some(l) = inner.live.get(id) else {
                return;
            };
            if l.closing || l.asleep.is_some() || l.wrap_up.is_some() {
                return;
            }
            if pending(&inner, id, now) {
                let _ = self.flush(&mut inner, id);
                self.refresh(&mut inner, id, true);
                return;
            }
            self.fall_asleep(&mut inner, id, now, "idle");
            self.wrap_up_lanes(&inner, id);
        }
        self.park_lanes(id);
        self.engine.stop(id);
    }

    /// Marks an awake mate asleep. The caller stops its worker once the
    /// lock is released.
    pub(super) fn fall_asleep(&self, inner: &mut Inner, id: &str, now: i64, why: &str) {
        let Some(l) = inner.live.get_mut(id) else {
            return;
        };
        l.asleep = Some(now);
        // It wakes on the model its record names.
        l.model_due = None;
        // Its turn is over with its session: the worker's own word for it
        // would come on a channel that is gone by then.
        self.end_turn(l, id, now);
        // Dropping the channel first means its close isn't taken for a
        // crash.
        l.channel = None;
        Self::audit(inner, "mate_asleep", Some(id), why);
        self.refresh(inner, id, true);
    }

    /// Starts a sleeping mate's session again, because something is on its
    /// way to it. Its messages wait in the database and go out when its
    /// channel connects. With the running cap reached and none idle it
    /// stays asleep, held with why when a message waits for it, and
    /// [`Core::wake_due`] tries again. Returns whether it woke. Safe to
    /// call on a mate that is awake.
    pub(super) fn wake(&self, inner: &mut Inner, id: &str) -> bool {
        if !inner
            .live
            .get(id)
            .is_some_and(|l| l.asleep.is_some() && !l.closing)
        {
            return false;
        }
        match self.make_room(inner, Some(id)) {
            Ok(Some(settled)) => {
                let engine = Arc::clone(&self.engine);
                std::thread::spawn(move || engine.stop(&settled));
            }
            Ok(None) => {}
            Err(full) => {
                let now = now_ms();
                if pending(inner, id, now) {
                    let l = inner.live.get_mut(id).unwrap();
                    let since = l.held.as_ref().map_or(now, |(s, _)| *s);
                    l.held = Some((since, full.cap.why()));
                }
                return false;
            }
        }
        let l = inner.live.get_mut(id).unwrap();
        l.asleep = None;
        l.held = None;
        let now = now_ms();
        l.started_at = now;
        l.ever_connected = false;
        l.disconnected_since = None;
        l.session_dead = None;
        l.last_activity_at = now;
        let rec = l.rec.clone();
        Self::audit(inner, "mate_wake", Some(id), "");
        let spec = match self.prepare_launch(inner, &rec) {
            Ok(s) => s,
            Err(e) => {
                if let Some(l) = inner.live.get_mut(id) {
                    l.session_dead = Some(format!("could not wake: {e}"));
                }
                return true;
            }
        };
        // Starting can run git (worktrees), so not under the lock.
        if let Some(l) = inner.live.get_mut(id) {
            l.starting = true;
        }
        self.start_later(spec, "could not wake the session");
        true
    }

    /// Wakes a sleeping mate on demand (e.g., when the owner opens or focuses
    /// its box so the worker is warm by the time they finish typing). No-op
    /// when the mate is already awake, and under memory pressure (`react`,
    /// host.rs): then its next message wakes it, once there is room.
    pub fn wake_mate(&self, id: &str) -> Result<()> {
        let warm = crate::host::react(self.memory().pressure).warm;
        let mut inner = self.lock();
        open_live(&inner, id)?;
        if warm && inner.live.get(id).is_some_and(|l| l.asleep.is_some()) {
            tracing::info!("waking mate {id} on demand");
            self.wake(&mut inner, id);
            self.refresh(&mut inner, id, true);
        }
        Ok(())
    }

    /// Wakes sleeping mates that have messages due (a held message whose
    /// limit reset, a reconnect's resend, one that waited for room), the
    /// one written to first first.
    pub(super) fn wake_due(&self) {
        let now = now_ms();
        let mut inner = self.lock();
        let asleep: Vec<String> = inner
            .live
            .values()
            .filter(|l| l.asleep.is_some() && !l.closing && !inner.is_mate_budget_paused(l))
            .map(|l| l.rec.id.clone())
            .collect();
        let mut due: Vec<(i64, String)> = Vec::new();
        for id in asleep {
            let first: Option<i64> = inner
                .db
                .query_row(
                    "SELECT MIN(seq) FROM messages WHERE mate_id = ?1 AND role = 'user'
                       AND delivered_at IS NULL AND (hold_until IS NULL OR hold_until <= ?2)",
                    params![id, now],
                    |r| r.get(0),
                )
                .unwrap_or(None);
            match first {
                Some(seq) => due.push((seq, id)),
                // Its message went: it waits for room no more.
                None => {
                    if inner
                        .live
                        .get_mut(&id)
                        .is_some_and(|l| l.held.take().is_some())
                    {
                        self.refresh(&mut inner, &id, false);
                    }
                }
            }
        }
        due.sort();
        for (_, id) in due {
            let woke = self.wake(&mut inner, &id);
            self.refresh(&mut inner, &id, woke);
        }
    }
}
