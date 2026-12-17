//! Compacting a long idle conversation before its prompt cache lapses
//! (issue #495). An agent keeps a conversation's prompt cached for a while
//! after each request: an hour on a Claude plan, 5 minutes on an API key.
//! The first message after that reads the whole conversation again at the
//! full price. A long conversation idle until near the end of its cache is
//! compacted while the cache is still warm, so that message reads the
//! summary instead. A mate asleep wakes for it and goes back to sleep.
//!
//! The clock comes from the worker's `turn_usage` frames, which also say
//! what the first turn after a wake or a compaction read from the cache
//! (`GET /v1/stats`, issue #490).

use serde::Serialize;
use ttyl_api::channel::{CompactionEnd, TurnTokens};

use super::*;

/// Conversations this long, in tokens, are compacted.
/// `TTYL_COMPACT_TOKENS` changes it; 0 turns compaction off.
const MIN_TOKENS: u64 = 200_000;
/// How long before the cache lapses a compaction may start: time to wake
/// the mate and run it.
const LEAD_MS: i64 = 5 * 60_000;
/// Shorter caches are left alone: compacting every few minutes costs more
/// than the reads it saves.
const MIN_TTL_MS: i64 = 30 * 60_000;
/// A compaction not over by then is given up.
const COMPACT_MS: i64 = 10 * 60_000;

fn min_tokens() -> u64 {
    std::env::var("TTYL_COMPACT_TOKENS")
        .ok()
        .and_then(|v| v.trim().parse().ok())
        .unwrap_or(MIN_TOKENS)
}

/// How long an agent's cache keeps a conversation when its turns don't
/// say.
fn default_ttl_ms(agent: &str) -> i64 {
    match agent {
        // OpenAI's default for GPT-5.6 and later; Codex doesn't report it.
        "codex" => 30 * 60_000,
        // Claude on an API key. A plan's turns report their hour.
        _ => 5 * 60_000,
    }
}

/// Whether ttyl can ask the agent to compact: Claude Code takes
/// `/compact`, Codex's app server `thread/compact/start`. ACP has no
/// request for it.
pub(super) fn compacts(agent: &str) -> bool {
    matches!(agent, "claude" | "codex")
}

/// A mate's prompt cache, from what its turns reported.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct Clock {
    /// When its last turn ended.
    pub last_turn_end: i64,
    /// How long the cache keeps the conversation after a request: what the
    /// agent said, else what it said before, else its default.
    pub ttl_ms: i64,
    /// The conversation's size after that turn, in tokens.
    pub context: u64,
    /// A compaction ran, or failed, since the last turn: nothing to gain
    /// from another.
    pub compacted: bool,
    /// The session the conversation is, so a switch leaves no stale clock.
    pub session: Option<String>,
}

/// What holds a due compaction off, read from the mate.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub(super) struct Holds {
    /// A turn is running.
    pub turn: bool,
    /// The mate waits on the owner's answer to an approval card.
    pub ask: bool,
    /// An owner message is on its way, or queued, or not answered.
    pub message: bool,
    /// A command it left running in the background.
    pub background: bool,
    pub subagent: bool,
    /// Its session is wrapping up.
    pub wrap_up: bool,
    /// It sleeps and the machine is short of memory: no wake for this.
    pub pressure: bool,
}

/// Why a conversation isn't compacted now.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Skip {
    Off,
    NoClock,
    Compacted,
    Small,
    ShortCache,
    NotYet,
    Expired,
    Unable,
    Turn,
    Ask,
    Message,
    Background,
    Subagent,
    WrapUp,
    Pressure,
}

impl Skip {
    fn why(self) -> &'static str {
        match self {
            Skip::Off => "compaction is off",
            Skip::NoClock => "no turn reported its usage",
            Skip::Compacted => "already compacted",
            Skip::Small => "short enough",
            Skip::ShortCache => "its cache is too short-lived",
            Skip::NotYet => "its cache is fresh",
            Skip::Expired => "its cache has lapsed",
            Skip::Unable => "its agent can't be asked to compact",
            Skip::Turn => "a turn is running",
            Skip::Ask => "it waits on an approval",
            Skip::Message => "a message is waiting for it",
            Skip::Background => "a background command is running",
            Skip::Subagent => "a subagent is running",
            Skip::WrapUp => "its session is wrapping up",
            Skip::Pressure => "memory is short",
        }
    }
}

/// Whether the conversation is due by its clock alone: long, with a cache
/// that lives long enough to be worth it, and within [`LEAD_MS`] of
/// lapsing.
pub(super) fn timing(clock: Option<&Clock>, now: i64, min_tokens: u64) -> Result<(), Skip> {
    if min_tokens == 0 {
        return Err(Skip::Off);
    }
    let c = clock.ok_or(Skip::NoClock)?;
    if c.compacted {
        return Err(Skip::Compacted);
    }
    if c.context < min_tokens {
        return Err(Skip::Small);
    }
    if c.ttl_ms < MIN_TTL_MS {
        return Err(Skip::ShortCache);
    }
    let lapses = c.last_turn_end + c.ttl_ms;
    if now >= lapses {
        return Err(Skip::Expired);
    }
    if now < lapses - LEAD_MS {
        return Err(Skip::NotYet);
    }
    Ok(())
}

/// Compact now? The clock first, then the agent, then what the mate is
/// doing.
pub(super) fn decide(
    clock: Option<&Clock>,
    now: i64,
    min_tokens: u64,
    compacts: bool,
    h: Holds,
) -> Result<(), Skip> {
    timing(clock, now, min_tokens)?;
    // A wrap-up runs as a turn: it names the turn.
    let held = [
        (!compacts, Skip::Unable),
        (h.wrap_up, Skip::WrapUp),
        (h.turn, Skip::Turn),
        (h.ask, Skip::Ask),
        (h.message, Skip::Message),
        (h.background, Skip::Background),
        (h.subagent, Skip::Subagent),
        (h.pressure, Skip::Pressure),
    ];
    match held.into_iter().find(|(on, _)| *on) {
        Some((_, skip)) => Err(skip),
        None => Ok(()),
    }
}

/// A compaction under way.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct Running {
    /// When ttyld started it (a sleeping mate wakes first).
    pub since: i64,
    /// The mate slept and woke for it: it sleeps again after.
    pub woke: bool,
    /// Its idle clock before: a compaction is no sign of the owner.
    pub activity_before: i64,
    /// Its worker got the frame.
    pub sent: bool,
}

/// What the next turn comes after, when its usage is worth keeping. Both
/// can hold at once: a mate that compacted, slept and woke again. Each is
/// kept until a real turn consumes it, so neither can hide the other.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub(super) struct After {
    pub wake: bool,
    pub compaction: bool,
}

impl After {
    #[cfg(test)]
    pub const WAKE: After = After {
        wake: true,
        compaction: false,
    };
    #[cfg(test)]
    pub const COMPACTION: After = After {
        wake: false,
        compaction: true,
    };

    fn label(self) -> &'static str {
        match (self.wake, self.compaction) {
            (true, true) => "wake and compaction",
            (true, false) => "wake",
            _ => "compaction",
        }
    }
}

/// What the first turn after a wake or a compaction read (issue #490).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct FirstTurn {
    /// Input tokens read from the prompt cache.
    pub cache_read_tokens: u64,
    /// Input tokens read fresh, written to the cache or not.
    pub fresh_tokens: u64,
    /// From the end of the turn before to the end of this one.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub since_last_turn_ms: Option<u64>,
}

impl FirstTurn {
    fn line(&self) -> String {
        let all = self.cache_read_tokens + self.fresh_tokens;
        let cached = (self.cache_read_tokens * 100).checked_div(all).unwrap_or(0);
        let gap = self
            .since_last_turn_ms
            .map(|ms| format!(", {} min after the turn before", ms / 60_000))
            .unwrap_or_default();
        format!(
            "{} read from cache, {} fresh ({cached}% cached){gap}",
            self.cache_read_tokens, self.fresh_tokens
        )
    }
}

/// A turn's `turn_usage` frame.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct Usage {
    pub tokens: TurnTokens,
    pub context: Option<u64>,
    pub cache_ttl_ms: Option<u64>,
    pub compaction: Option<CompactionEnd>,
}

/// One mate's prompt cache and compactions.
#[derive(Debug, Clone, Default)]
pub(super) struct Cache {
    pub clock: Option<Clock>,
    pub running: Option<Running>,
    /// The next turn's usage is the first after this.
    pub next: After,
    pub after_wake: Option<FirstTurn>,
    pub after_compaction: Option<FirstTurn>,
    /// Compactions that ended since ttyld started.
    pub compactions: u32,
    /// A compaction it woke for is over: the watchdog puts it back to
    /// sleep, outside the frame's lock.
    pub sleep: bool,
    /// The last skip logged for a due clock, so it is said once.
    pub said: Option<Skip>,
}

impl Cache {
    /// A session starts: its first turn is the first after a wake. A
    /// different session is a different conversation, with no clock yet.
    pub fn started(&mut self, session: Option<&str>) {
        self.next.wake = true;
        if self
            .clock
            .as_ref()
            .is_some_and(|c| c.session.as_deref() != session)
        {
            self.clock = None;
        }
    }

    /// A turn ended with `u`. The first turn after a wake or compaction,
    /// when this is one.
    pub fn turn_ended(
        &mut self,
        now: i64,
        agent: &str,
        session: Option<String>,
        u: &Usage,
    ) -> Option<(After, FirstTurn)> {
        let prev = self.clock.take();
        self.said = None;
        let ttl_ms = u
            .cache_ttl_ms
            .map(|t| t as i64)
            .or(prev.as_ref().map(|c| c.ttl_ms))
            .unwrap_or_else(|| default_ttl_ms(agent));
        let before = prev.as_ref().map_or(0, |c| c.context);
        match u.compaction {
            Some(CompactionEnd::Done) => {
                self.compactions += 1;
                self.next.compaction = true;
                self.clock = Some(Clock {
                    last_turn_end: now,
                    ttl_ms,
                    context: u.context.unwrap_or(0),
                    compacted: true,
                    session,
                });
                None
            }
            // Nothing changed but the attempt: the clock runs on, and a
            // retry would fail the same way.
            Some(CompactionEnd::Failed) => {
                self.clock = prev.map(|c| Clock {
                    compacted: true,
                    ..c
                });
                None
            }
            None => {
                let after = std::mem::take(&mut self.next);
                let first = (after != After::default()).then(|| {
                    let t = FirstTurn {
                        cache_read_tokens: u.tokens.cache_read,
                        fresh_tokens: u.tokens.fresh(),
                        since_last_turn_ms: prev
                            .as_ref()
                            .map(|c| (now - c.last_turn_end).max(0) as u64),
                    };
                    if after.wake {
                        self.after_wake = Some(t);
                    }
                    if after.compaction {
                        self.after_compaction = Some(t);
                    }
                    (after, t)
                });
                self.clock = Some(Clock {
                    last_turn_end: now,
                    ttl_ms,
                    context: u.context.unwrap_or(before),
                    compacted: false,
                    session,
                });
                first
            }
        }
    }
}

/// What holds the mate's compaction off now. Asks the database only for
/// what the mate's state can't say.
fn holds(inner: &Inner, l: &Live, now: i64, pressure: impl Fn() -> bool) -> Holds {
    let asleep = l.asleep.is_some();
    Holds {
        turn: !asleep && (l.starting || !matches!(l.derived.status, Status::Waiting | Status::Ask)),
        ask: !asleep && l.derived.status == Status::Ask,
        message: !l.waiting.is_empty() || sleep::pending(inner, &l.rec.id, now),
        background: !l.background.is_empty(),
        subagent: l
            .subagents
            .iter()
            .any(|s| s.agent.status == ttyl_api::api::SubagentStatus::Running),
        wrap_up: l.wrap_up.is_some(),
        pressure: asleep && pressure(),
    }
}

/// The machine is short of memory, by the OS's own verdict. Tests read
/// none.
fn memory_short() -> bool {
    !cfg!(test)
        && crate::host::memory()
            .pressure
            .is_some_and(|p| p >= crate::host::Pressure::Warning)
}

impl Core {
    /// From the watchdog: settles the compactions under way, starts the
    /// due ones, and puts back to sleep the mates woken for one.
    pub(super) fn compact_due(&self, now: i64) {
        let min = min_tokens();
        let mut sleep = Vec::new();
        let mut inner = self.lock();
        let ids: Vec<String> = inner
            .live
            .values()
            .filter(|l| !l.closing)
            .map(|l| l.rec.id.clone())
            .collect();
        for id in ids {
            let l = inner.live.get_mut(&id).unwrap();
            if std::mem::take(&mut l.cache.sleep) {
                sleep.push(id);
                continue;
            }
            if let Some(r) = l.cache.running {
                self.tend(&mut inner, &id, r, now);
                continue;
            }
            let agent = crate::agents::agent_of(l.rec.model.as_deref()).id;
            if timing(l.cache.clock.as_ref(), now, min).is_err() {
                continue;
            }
            let l = &inner.live[&id];
            if inner.is_mate_budget_paused(l) {
                continue;
            }
            let h = holds(&inner, l, now, memory_short);
            let verdict = decide(l.cache.clock.as_ref(), now, min, compacts(agent), h);
            let l = inner.live.get_mut(&id).unwrap();
            match verdict {
                Ok(()) => self.start_compaction(&mut inner, &id, now),
                Err(skip) if l.cache.said != Some(skip) => {
                    l.cache.said = Some(skip);
                    tracing::info!("mate {} not compacted: {}", l.label(), skip.why());
                }
                Err(_) => {}
            }
        }
        // Back to sleep, unless something came for it meanwhile.
        let sleep: Vec<String> = sleep
            .into_iter()
            .filter(|id| {
                inner.live.get(id).is_some_and(|l| {
                    l.asleep.is_none()
                        && l.cache.running.is_none()
                        && holds(&inner, l, now, || false) == Holds::default()
                })
            })
            .collect();
        drop(inner);
        for id in sleep {
            self.sleep_now(&id);
        }
    }

    /// Wakes the mate if it sleeps, and asks its worker to compact once
    /// its channel is up.
    fn start_compaction(&self, inner: &mut Inner, id: &str, now: i64) {
        let l = &inner.live[id];
        if inner.is_mate_budget_paused(l) {
            return;
        }
        let woke = l.asleep.is_some();
        let activity_before = l.last_activity_at;
        // No room to wake it: the next pass tries again, while it is due.
        if woke && !self.wake(inner, id) {
            return;
        }
        if woke {
            self.refresh(inner, id, true);
        }
        let l = inner.live.get_mut(id).unwrap();
        let Some(c) = l.cache.clock.as_ref() else {
            return;
        };
        tracing::info!(
            "mate {} compacting {} tokens, {} min before its cache lapses{}",
            l.label(),
            c.context,
            (c.last_turn_end + c.ttl_ms - now).max(0) / 60_000,
            if woke { "; woke for it" } else { "" }
        );
        l.last_activity_at = now;
        let sent = l.send(DaemonFrame::Compact);
        l.cache.running = Some(Running {
            since: now,
            woke,
            activity_before,
            sent,
        });
    }

    /// A compaction under way: sent once the channel is up, kept from the
    /// hibernation watchdog while it runs, given up when it can't end.
    fn tend(&self, inner: &mut Inner, id: &str, r: Running, now: i64) {
        let l = inner.live.get_mut(id).unwrap();
        let lost = if now - r.since > COMPACT_MS {
            Some("it took too long")
        } else if l.asleep.is_some() || (r.sent && l.channel.is_none()) {
            Some("its session stopped")
        } else {
            None
        };
        if let Some(why) = lost {
            tracing::warn!("mate {} compaction given up: {why}", l.label());
            l.cache.running = None;
            if let Some(c) = l.cache.clock.as_mut() {
                c.compacted = true;
            }
            if l.asleep.is_none() {
                restore_activity(l, r);
                l.cache.sleep = r.woke;
            }
            return;
        }
        // Mid-compaction, the mate isn't idle.
        l.last_activity_at = now;
        if !r.sent && l.channel.is_some() {
            let sent = l.send(DaemonFrame::Compact);
            if let Some(r) = l.cache.running.as_mut() {
                r.sent = sent;
            }
        }
    }

    /// The worker's `turn_usage`: the mate's cache clock moves, the first
    /// turn after a wake or compaction is kept, and a compaction ttyld
    /// started is over.
    pub(super) fn on_turn_usage(&self, inner: &mut Inner, id: &str, now: i64, u: Usage) {
        let session = wrap_up::current_session(&inner.db, id).ok().flatten();
        let Some(l) = inner.live.get_mut(id) else {
            return;
        };
        let agent = crate::agents::agent_of(l.rec.model.as_deref()).id;
        let before = l.cache.clock.as_ref().map(|c| c.context);
        if let Some((after, t)) = l.cache.turn_ended(now, agent, session, &u) {
            tracing::info!(
                "mate {} first turn after {}: {}",
                l.label(),
                after.label(),
                t.line()
            );
        }
        let Some(end) = u.compaction else {
            return;
        };
        tracing::info!(
            "mate {} compaction {}: {} tokens to {}",
            l.label(),
            match end {
                CompactionEnd::Done => "done",
                CompactionEnd::Failed => "failed",
            },
            before.map_or_else(|| "?".into(), |t| t.to_string()),
            u.context.map_or_else(|| "?".into(), |t| t.to_string()),
        );
        if let Some(r) = l.cache.running.take() {
            restore_activity(l, r);
            l.cache.sleep = r.woke;
        }
    }
}

/// The mate's idle clock as it was before the compaction, unless the
/// owner wrote since.
fn restore_activity(l: &mut Live, r: Running) {
    if l.last_user_msg_at.is_none_or(|t| t < r.since) {
        l.last_activity_at = r.activity_before;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const MIN: i64 = 60_000;
    const HOUR: i64 = 60 * MIN;

    fn clock(context: u64, ttl_ms: i64) -> Clock {
        Clock {
            last_turn_end: 0,
            ttl_ms,
            context,
            compacted: false,
            session: Some("s1".into()),
        }
    }

    #[test]
    fn a_long_conversation_is_due_in_the_last_minutes_of_its_cache() {
        let c = clock(250_000, HOUR);
        let at = |now| timing(Some(&c), now, MIN_TOKENS);
        assert_eq!(at(0), Err(Skip::NotYet));
        assert_eq!(at(54 * MIN), Err(Skip::NotYet));
        assert_eq!(at(55 * MIN), Ok(()));
        assert_eq!(at(59 * MIN + 59_000), Ok(()));
        assert_eq!(at(HOUR), Err(Skip::Expired));
        assert_eq!(at(3 * HOUR), Err(Skip::Expired));
    }

    #[test]
    fn short_conversations_short_caches_and_a_done_compaction_are_left() {
        let due = 56 * MIN;
        assert_eq!(
            timing(Some(&clock(199_999, HOUR)), due, MIN_TOKENS),
            Err(Skip::Small)
        );
        assert_eq!(timing(Some(&clock(200_000, HOUR)), due, MIN_TOKENS), Ok(()));
        // Five minutes: it would compact after every pause.
        assert_eq!(
            timing(Some(&clock(900_000, 5 * MIN)), 4 * MIN, MIN_TOKENS),
            Err(Skip::ShortCache)
        );
        // Codex's half hour is long enough.
        assert_eq!(
            timing(Some(&clock(900_000, 30 * MIN)), 26 * MIN, MIN_TOKENS),
            Ok(())
        );
        let done = Clock {
            compacted: true,
            ..clock(250_000, HOUR)
        };
        assert_eq!(timing(Some(&done), due, MIN_TOKENS), Err(Skip::Compacted));
        assert_eq!(timing(None, due, MIN_TOKENS), Err(Skip::NoClock));
        // The setting's own threshold, and 0 for off.
        assert_eq!(timing(Some(&clock(50_000, HOUR)), due, 40_000), Ok(()));
        assert_eq!(timing(Some(&clock(900_000, HOUR)), due, 0), Err(Skip::Off));
    }

    #[test]
    fn every_hold_skips_a_due_compaction() {
        let c = clock(250_000, HOUR);
        let due = 56 * MIN;
        let on = |f: fn(&mut Holds)| {
            let mut h = Holds::default();
            f(&mut h);
            decide(Some(&c), due, MIN_TOKENS, true, h)
        };
        assert_eq!(on(|_| {}), Ok(()));
        assert_eq!(on(|h| h.turn = true), Err(Skip::Turn));
        assert_eq!(on(|h| h.ask = true), Err(Skip::Ask));
        assert_eq!(on(|h| h.message = true), Err(Skip::Message));
        assert_eq!(on(|h| h.background = true), Err(Skip::Background));
        assert_eq!(on(|h| h.subagent = true), Err(Skip::Subagent));
        assert_eq!(on(|h| h.wrap_up = true), Err(Skip::WrapUp));
        assert_eq!(on(|h| h.pressure = true), Err(Skip::Pressure));
        assert_eq!(
            decide(Some(&c), due, MIN_TOKENS, false, Holds::default()),
            Err(Skip::Unable)
        );
        // The clock speaks first: a busy mate that isn't due is just not due.
        let busy = Holds {
            turn: true,
            ..Holds::default()
        };
        assert_eq!(
            decide(Some(&c), 0, MIN_TOKENS, true, busy),
            Err(Skip::NotYet)
        );
    }

    #[test]
    fn claude_and_codex_compact_and_acp_agents_do_not() {
        assert!(compacts("claude"));
        assert!(compacts("codex"));
        for acp in ["opencode", "gemini", "cursor", "antigravity"] {
            assert!(!compacts(acp), "{acp}");
        }
    }

    fn usage(read: u64, fresh: u64, context: Option<u64>) -> Usage {
        Usage {
            tokens: TurnTokens {
                input: fresh,
                cache_read: read,
                cache_write: 0,
                output: 10,
            },
            context,
            cache_ttl_ms: None,
            compaction: None,
        }
    }

    #[test]
    fn the_clock_takes_the_reported_life_or_keeps_the_last_or_the_agents() {
        let mut c = Cache::default();
        c.turn_ended(1_000, "claude", Some("s1".into()), &usage(0, 10, Some(10)));
        assert_eq!(c.clock.as_ref().unwrap().ttl_ms, 5 * MIN);
        let mut hour = usage(0, 10, Some(20));
        hour.cache_ttl_ms = Some(HOUR as u64);
        c.turn_ended(2_000, "claude", Some("s1".into()), &hour);
        c.turn_ended(3_000, "claude", Some("s1".into()), &usage(20, 1, None));
        let k = c.clock.as_ref().unwrap();
        assert_eq!((k.last_turn_end, k.ttl_ms, k.context), (3_000, HOUR, 20));
        let mut codex = Cache::default();
        codex.turn_ended(0, "codex", None, &usage(0, 10, Some(10)));
        assert_eq!(codex.clock.unwrap().ttl_ms, 30 * MIN);
    }

    #[test]
    fn the_first_turn_after_a_wake_and_after_a_compaction_is_kept() {
        let mut c = Cache::default();
        c.turn_ended(
            0,
            "claude",
            Some("s1".into()),
            &usage(0, 300_000, Some(300_000)),
        );
        c.started(Some("s1"));
        let first = c.turn_ended(
            40 * MIN,
            "claude",
            Some("s1".into()),
            &usage(299_000, 1_200, Some(301_000)),
        );
        let wake = FirstTurn {
            cache_read_tokens: 299_000,
            fresh_tokens: 1_200,
            since_last_turn_ms: Some(40 * MIN as u64),
        };
        assert_eq!(first, Some((After::WAKE, wake)));
        assert_eq!(c.after_wake, Some(wake));
        // Only the first.
        assert_eq!(
            c.turn_ended(41 * MIN, "claude", Some("s1".into()), &usage(1, 1, None)),
            None
        );

        let mut done = usage(301_000, 0, Some(12_000));
        done.compaction = Some(CompactionEnd::Done);
        assert_eq!(
            c.turn_ended(55 * MIN, "claude", Some("s1".into()), &done),
            None
        );
        let k = c.clock.clone().unwrap();
        assert_eq!((k.context, k.compacted, c.compactions), (12_000, true, 1));
        let first = c.turn_ended(
            3 * HOUR,
            "claude",
            Some("s1".into()),
            &usage(0, 12_500, Some(13_000)),
        );
        assert_eq!(
            first.map(|(a, t)| (a, t.fresh_tokens)),
            Some((After::COMPACTION, 12_500))
        );
        assert!(!c.clock.as_ref().unwrap().compacted);
    }

    #[test]
    fn a_failed_compaction_leaves_the_clock_and_is_not_tried_again() {
        let mut c = Cache::default();
        c.turn_ended(0, "codex", None, &usage(0, 250_000, Some(250_000)));
        let mut failed = usage(0, 0, None);
        failed.compaction = Some(CompactionEnd::Failed);
        c.turn_ended(26 * MIN, "codex", None, &failed);
        let k = c.clock.clone().unwrap();
        assert_eq!(
            (k.last_turn_end, k.context, k.compacted),
            (0, 250_000, true)
        );
        assert_eq!(c.compactions, 0);
        assert_eq!(timing(Some(&k), 27 * MIN, MIN_TOKENS), Err(Skip::Compacted));
    }

    #[test]
    fn another_session_has_no_clock() {
        let mut c = Cache::default();
        c.turn_ended(
            0,
            "claude",
            Some("s1".into()),
            &usage(0, 250_000, Some(250_000)),
        );
        c.started(Some("s1"));
        assert!(c.clock.is_some());
        c.started(Some("s2"));
        assert!(c.clock.is_none());
        assert_eq!(c.next, After::WAKE);
    }

    #[test]
    fn a_wake_after_a_compaction_keeps_the_compaction() {
        let mut c = Cache::default();
        c.turn_ended(
            0,
            "claude",
            Some("s1".into()),
            &usage(0, 300_000, Some(300_000)),
        );
        let mut done = usage(300_000, 0, Some(12_000));
        done.compaction = Some(CompactionEnd::Done);
        c.turn_ended(55 * MIN, "claude", Some("s1".into()), &done);
        // The mate slept and wakes for the owner's message.
        c.started(Some("s1"));
        let both = After {
            wake: true,
            compaction: true,
        };
        assert_eq!(c.next, both);
        let (after, t) = c
            .turn_ended(
                3 * HOUR,
                "claude",
                Some("s1".into()),
                &usage(0, 12_500, Some(13_000)),
            )
            .unwrap();
        assert_eq!(after, both);
        assert_eq!((c.after_wake, c.after_compaction), (Some(t), Some(t)));
        assert_eq!(c.next, After::default());
    }
}
