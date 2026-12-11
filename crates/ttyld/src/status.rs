//! Derives a mate's status from facts, following the rules in
//! docs/BEHAVIOR.md ("How ttyld decides the status"). Pure, so the rules
//! are easy to test and a confused model can't leave an icon lying.

use ttyl_api::{ChannelState, Status};

/// How long the channel may be gone before the mate shows `error`.
pub const DISCONNECT_GRACE_MS: i64 = 5_000;
/// Silence before a running mate shows `stalled`.
pub const STALL_AFTER_MS: i64 = 10 * 60_000;
/// How long a `busy` beat counts: two and a half of its one-minute beats.
pub const BUSY_FRESH_MS: i64 = 150_000;
/// Silence before a mate shows `stalled` while a tool call is open but its
/// processes use no CPU (a `sleep`, a wait on the network).
pub const IDLE_TOOL_STALL_MS: i64 = 30 * 60_000;
/// How long a working tool keeps a quiet mate from `stalled`.
pub const BUSY_CAP_MS: i64 = 2 * 60 * 60_000;

/// How long a new session may take to connect its channel before we assume
/// the development-channel dialog is waiting for the owner.
pub const CONNECT_GRACE_MS: i64 = 3_000;

/// How long a mate's badge emoji lasts after its `set_status`.
pub const EMOJI_TTL_MS: i64 = 30 * 60_000;

/// The status note while a merge card waits for the owner.
pub const MERGE_NOTE: &str = "waiting for your merge";

/// The tool call a mate is running, from its worker's `busy` beats.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Busy {
    /// What it runs, as the box shows a tool step (`Bash cargo build`).
    pub tool: String,
    pub since: i64,
    /// The latest beat.
    pub heard_at: i64,
    /// The latest beat that said its processes used CPU.
    pub worked_at: Option<i64>,
}

#[derive(Debug, Clone, Default)]
pub struct Facts {
    pub now: i64,
    pub started_at: i64,
    /// Asleep with a message due, waiting for room to wake: why, and its
    /// place in line.
    pub held: Option<String>,
    /// The session process has exited (or could not start).
    pub session_dead: Option<String>,
    /// The channel has connected at least once since the session started.
    pub ever_connected: bool,
    /// The session runs in a terminal (tmux engine), where Claude Code asks
    /// the owner to accept the development channel before it connects.
    pub in_terminal: bool,
    /// Set while the channel is disconnected, to when it dropped.
    pub disconnected_since: Option<i64>,
    /// An API error or rate limit reported for this session.
    pub api_error: Option<String>,
    pub pending_permissions: usize,
    /// Merge cards this mate filed that the owner hasn't answered.
    pub pending_merges: usize,
    /// Latest `set_status` from the mate, with its time.
    pub reported: Option<(ChannelState, i64)>,
    pub reported_note: Option<String>,
    /// The emoji from that `set_status`, already sanitized.
    pub reported_emoji: Option<String>,
    /// When the owner last sent this mate a message.
    pub last_user_msg_at: Option<i64>,
    /// Owner messages delivered or queued and not yet answered.
    pub unanswered: usize,
    /// Last sign of life: a frame from the channel, a delivery, a tool call.
    pub last_activity_at: i64,
    /// The tool call it is running, if its worker said so.
    pub busy: Option<Busy>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Derived {
    pub status: Status,
    pub note: Option<String>,
    /// The mate's badge emoji. Only set when the mate's own `set_status` is
    /// what drives the status, so an emoji never hides a ttyld-derived
    /// `error`, approval, merge card or stall.
    pub emoji: Option<String>,
}

pub fn derive(f: &Facts) -> Derived {
    let d = |status, note: Option<&str>| Derived {
        status,
        note: note.map(str::to_owned),
        emoji: None,
    };
    // The emoji of the latest `set_status`, until it expires.
    let emoji = || match f.reported {
        Some((_, at)) if f.now - at < EMOJI_TTL_MS => f.reported_emoji.clone(),
        _ => None,
    };

    if let Some(why) = &f.session_dead {
        return d(Status::Error, Some(why));
    }
    if let Some(since) = f.disconnected_since {
        if f.ever_connected && f.now - since > DISCONNECT_GRACE_MS {
            return d(Status::Error, Some("channel disconnected"));
        }
    }
    if let Some(why) = &f.api_error {
        return d(Status::Error, Some(why));
    }

    if f.pending_permissions > 0 {
        return d(Status::Ask, Some("needs approval"));
    }
    if f.pending_merges > 0 {
        return d(Status::Ask, Some(MERGE_NOTE));
    }
    if f.in_terminal && !f.ever_connected && f.now - f.started_at > CONNECT_GRACE_MS {
        return d(
            Status::Ask,
            Some("accept the channel dialog in its terminal"),
        );
    }
    if let Some((ChannelState::Blocked, at)) = f.reported {
        let answered_since = f.last_user_msg_at.is_some_and(|u| u > at);
        if !answered_since {
            return Derived {
                status: Status::Ask,
                note: f.reported_note.clone(),
                emoji: emoji(),
            };
        }
    }

    let working = matches!(f.reported, Some((ChannelState::Working, _)));
    if f.unanswered > 0 || working {
        // Quiet because it waits its turn, not stuck.
        if let Some(why) = &f.held {
            return d(Status::Running, Some(why));
        }
        // A tool call that's open says how long the silence may last: none
        // while its processes work (up to BUSY_CAP_MS), IDLE_TOOL_STALL_MS
        // while they don't. Without one, a quiet agent is stuck itself.
        let busy = f
            .busy
            .as_ref()
            .filter(|b| f.now - b.heard_at <= BUSY_FRESH_MS);
        match busy {
            Some(b) if b.worked_at.is_some_and(|w| f.now - w <= BUSY_FRESH_MS) => {
                if f.now - b.since > BUSY_CAP_MS && f.now - f.last_activity_at > STALL_AFTER_MS {
                    return d(Status::Stalled, Some("a tool ran for over 2 hours"));
                }
            }
            Some(b) => {
                let quiet = f.last_activity_at.max(b.worked_at.unwrap_or(0));
                if f.now - quiet > IDLE_TOOL_STALL_MS {
                    return d(Status::Stalled, Some("a tool sat idle for 30 minutes"));
                }
            }
            None if f.now - f.last_activity_at > STALL_AFTER_MS => {
                return d(Status::Stalled, Some("quiet for 10 minutes"));
            }
            None => {}
        }
        let note = if working && f.reported_note.is_some() {
            f.reported_note.clone()
        } else if let Some(b) = busy {
            Some(format!("running {}", b.tool))
        } else if working {
            f.reported_note.clone()
        } else if !f.ever_connected {
            Some("starting".into())
        } else {
            None
        };
        return Derived {
            status: Status::Running,
            note,
            emoji: if working { emoji() } else { None },
        };
    }

    // A finished job can leave its emoji up (a 🎉 after `set_status done`).
    Derived {
        status: Status::Waiting,
        note: None,
        emoji: match f.reported {
            Some((ChannelState::Done, _)) => emoji(),
            _ => None,
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn base() -> Facts {
        Facts {
            now: 100_000,
            started_at: 0,
            ever_connected: true,
            last_activity_at: 99_000,
            ..Default::default()
        }
    }

    #[test]
    fn idle_is_waiting() {
        assert_eq!(derive(&base()).status, Status::Waiting);
    }

    #[test]
    fn unanswered_is_running() {
        let f = Facts {
            unanswered: 1,
            ..base()
        };
        assert_eq!(derive(&f).status, Status::Running);
    }

    #[test]
    fn working_shows_note() {
        let f = Facts {
            reported: Some((ChannelState::Working, 98_000)),
            reported_note: Some("reading 4 files".into()),
            ..base()
        };
        assert_eq!(
            derive(&f),
            Derived {
                status: Status::Running,
                note: Some("reading 4 files".into()),
                emoji: None,
            }
        );
    }

    #[test]
    fn done_after_working_is_waiting() {
        let f = Facts {
            reported: Some((ChannelState::Done, 98_000)),
            ..base()
        };
        assert_eq!(derive(&f).status, Status::Waiting);
    }

    #[test]
    fn blocked_is_ask_until_owner_speaks() {
        let mut f = Facts {
            reported: Some((ChannelState::Blocked, 98_000)),
            reported_note: Some("which branch?".into()),
            last_user_msg_at: Some(50_000),
            ..base()
        };
        assert_eq!(derive(&f).status, Status::Ask);
        assert_eq!(derive(&f).note.as_deref(), Some("which branch?"));
        f.last_user_msg_at = Some(99_500);
        f.unanswered = 1;
        assert_eq!(derive(&f).status, Status::Running);
    }

    #[test]
    fn permission_beats_running() {
        let f = Facts {
            unanswered: 1,
            pending_permissions: 1,
            ..base()
        };
        assert_eq!(derive(&f).status, Status::Ask);
    }

    #[test]
    fn errors_beat_everything() {
        let f = Facts {
            pending_permissions: 2,
            session_dead: Some("session ended unexpectedly".into()),
            ..base()
        };
        assert_eq!(derive(&f).status, Status::Error);

        let f = Facts {
            pending_permissions: 2,
            api_error: Some("rate limited".into()),
            ..base()
        };
        assert_eq!(derive(&f).status, Status::Error);
    }

    #[test]
    fn short_disconnect_is_tolerated() {
        let mut f = Facts {
            disconnected_since: Some(97_000),
            ..base()
        };
        assert_eq!(derive(&f).status, Status::Waiting);
        f.disconnected_since = Some(90_000);
        assert_eq!(derive(&f).status, Status::Error);
    }

    #[test]
    fn a_working_tool_holds_off_the_stall_and_an_idle_one_gets_30_minutes() {
        let at = |now: i64, busy: Option<Busy>| {
            derive(&Facts {
                unanswered: 1,
                last_activity_at: 0,
                now,
                busy,
                ..base()
            })
        };
        let beat = |now: i64, worked_at: Option<i64>| Busy {
            tool: "Bash cargo build".into(),
            since: 0,
            heard_at: now - 10_000,
            worked_at,
        };
        // 40 minutes in, CPU still going: running, and the box says what.
        let now = 40 * 60_000;
        let d = at(now, Some(beat(now, Some(now - 30_000))));
        assert_eq!(d.status, Status::Running);
        assert_eq!(d.note.as_deref(), Some("running Bash cargo build"));
        // Its processes went quiet 20 minutes ago: still within 30.
        let d = at(now, Some(beat(now, Some(now - 20 * 60_000))));
        assert_eq!(d.status, Status::Running);
        // Never worked, 40 minutes of silence: stalled.
        assert_eq!(at(now, Some(beat(now, None))).status, Status::Stalled);
        // Beats stopped: the worker is the one stuck, so the 10-minute rule.
        let stale = Busy {
            heard_at: now - BUSY_FRESH_MS - 1,
            ..beat(now, Some(now - 30_000))
        };
        assert_eq!(at(now, Some(stale)).status, Status::Stalled);
        // No tool open: 10 minutes, as before.
        assert_eq!(at(STALL_AFTER_MS + 1, None).status, Status::Stalled);
        // Working past the cap gets judged like silence.
        let now = BUSY_CAP_MS + 60_000;
        let d = at(now, Some(beat(now, Some(now - 30_000))));
        assert_eq!(d.status, Status::Stalled);
        assert_eq!(d.note.as_deref(), Some("a tool ran for over 2 hours"));
    }

    #[test]
    fn silence_while_running_is_stalled() {
        let mut f = Facts {
            unanswered: 1,
            last_activity_at: 0,
            now: STALL_AFTER_MS + 1,
            ..base()
        };
        assert_eq!(derive(&f).status, Status::Stalled);
        f.last_activity_at = f.now - 1;
        assert_eq!(derive(&f).status, Status::Running);
    }

    #[test]
    fn idle_silence_is_not_stalled() {
        let f = Facts {
            last_activity_at: 0,
            now: STALL_AFTER_MS * 5,
            ..base()
        };
        assert_eq!(derive(&f).status, Status::Waiting);
    }

    #[test]
    fn unconnected_new_session_asks_for_dialog() {
        let mut f = Facts {
            ever_connected: false,
            in_terminal: true,
            started_at: 0,
            now: 1_000,
            unanswered: 1,
            ..base()
        };
        f.last_activity_at = 0;
        assert_eq!(derive(&f).status, Status::Running);
        assert_eq!(derive(&f).note.as_deref(), Some("starting"));
        f.now = CONNECT_GRACE_MS + 1;
        assert_eq!(derive(&f).status, Status::Ask);
        // A headless SDK mate has no dialog: it keeps starting.
        f.in_terminal = false;
        assert_eq!(derive(&f).note.as_deref(), Some("starting"));
    }

    #[test]
    fn emoji_follows_the_mates_own_status() {
        let working = Facts {
            reported: Some((ChannelState::Working, 98_000)),
            reported_emoji: Some("🔍".into()),
            ..base()
        };
        assert_eq!(derive(&working).emoji.as_deref(), Some("🔍"));

        let blocked = Facts {
            reported: Some((ChannelState::Blocked, 98_000)),
            reported_emoji: Some("🤔".into()),
            ..base()
        };
        assert_eq!(derive(&blocked).status, Status::Ask);
        assert_eq!(derive(&blocked).emoji.as_deref(), Some("🤔"));

        let done = Facts {
            reported: Some((ChannelState::Done, 98_000)),
            reported_emoji: Some("🎉".into()),
            ..base()
        };
        assert_eq!(derive(&done).status, Status::Waiting);
        assert_eq!(derive(&done).emoji.as_deref(), Some("🎉"));
    }

    #[test]
    fn emoji_never_hides_what_ttyld_knows() {
        let mate = || Facts {
            reported: Some((ChannelState::Working, 98_000)),
            reported_emoji: Some("🚀".into()),
            ..base()
        };
        let dead = Facts {
            session_dead: Some("exited".into()),
            ..mate()
        };
        assert_eq!(derive(&dead).status, Status::Error);
        assert_eq!(derive(&dead).emoji, None);

        let approval = Facts {
            pending_permissions: 1,
            ..mate()
        };
        assert_eq!(derive(&approval).status, Status::Ask);
        assert_eq!(derive(&approval).emoji, None);

        let stalled = Facts {
            last_activity_at: 0,
            now: STALL_AFTER_MS + 1,
            ..mate()
        };
        assert_eq!(derive(&stalled).status, Status::Stalled);
        assert_eq!(derive(&stalled).emoji, None);

        // Answering a question clears its emoji with the ask.
        let answered = Facts {
            reported: Some((ChannelState::Blocked, 98_000)),
            last_user_msg_at: Some(99_000),
            unanswered: 1,
            ..mate()
        };
        assert_eq!(derive(&answered).status, Status::Running);
        assert_eq!(derive(&answered).emoji, None);
    }

    #[test]
    fn emoji_expires() {
        let f = Facts {
            reported: Some((ChannelState::Done, 0)),
            reported_emoji: Some("🎉".into()),
            now: EMOJI_TTL_MS,
            last_activity_at: EMOJI_TTL_MS - 1,
            ..base()
        };
        assert_eq!(derive(&f).emoji, None);
    }
}
