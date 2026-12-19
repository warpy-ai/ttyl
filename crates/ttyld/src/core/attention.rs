//! The inbox (docs/DESIGN.md, "Inbox"): every mate is in one group, Needs
//! you, Working, Later or Settled, worked out from its status, its unread
//! replies and what the owner did with it.
//!
//! - **Later** is the owner's snooze (⌘L): until a time, or until the mate
//!   next replies, asks or fails. It survives a restart (`mates.later_until`,
//!   0 for "until it changes"). Its alerts wait (alerts.rs) and it comes
//!   back to Needs you marked `back`.
//! - **Settled** mates stay in the roster. After [`SETTLE_AFTER_MS`] their
//!   session settles (`done`) and they sleep, and when a session would
//!   start past the running cap (core/cap.rs), the oldest idle mate does
//!   the same to make room.

use super::*;
use ttyl_api::api::{attention_of, Attention, Later, SessionState, SETTLE_AFTER_MS};

/// No room for another session: as many run as the cap allows, and none
/// is idle.
pub(super) struct Full {
    pub running: u32,
    pub cap: cap::Cap,
}

impl From<Full> for CoreError {
    fn from(f: Full) -> Self {
        CoreError::Conflict(format!(
            "{} sessions are running and none is idle ({}); \
             wait for one to finish, or archive a mate",
            f.running,
            f.cap.why()
        ))
    }
}

/// A mate's inbox state, beside its status.
#[derive(Debug, Default)]
pub(super) struct Inbox {
    pub attention: Attention,
    pub later_until: Option<i64>,
    pub back: bool,
    pub settled_since: Option<i64>,
    /// Unread replies when it was put off "until it changes", and the
    /// status it had then.
    later_from: Option<(u32, Status)>,
}

impl Core {
    /// Reads who was put off before a restart.
    pub(super) fn load_later(&self) {
        let mut inner = self.lock();
        let rows: Vec<(String, i64)> = {
            let Ok(mut stmt) = inner.db.prepare(
                "SELECT id, later_until FROM mates
                 WHERE closed_at IS NULL AND later_until IS NOT NULL",
            ) else {
                return;
            };
            stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
                .map(|rows| rows.filter_map(|r| r.ok()).collect())
                .unwrap_or_default()
        };
        for (id, until) in rows {
            let unread = unread_of(&inner, &id);
            if let Some(l) = inner.live.get_mut(&id) {
                l.inbox.later_until = Some(until);
                l.inbox.attention = Attention::Later;
                if until == 0 {
                    l.inbox.later_from = Some((unread, Status::Waiting));
                }
            }
        }
    }

    pub(super) fn set_later(&self, inner: &mut Inner, id: &str, later: Later) -> Result<()> {
        let now = now_ms();
        let unread = unread_of(inner, id);
        let l = inner.live.get_mut(id).unwrap();
        if l.rec.parent.is_some() {
            return Err(CoreError::BadRequest(
                "a helper can't be put off; put off the mate it helps".into(),
            ));
        }
        let until = match later {
            Later::Until(t) if t <= now => {
                return Err(CoreError::BadRequest("that time has passed".into()))
            }
            Later::Until(t) => Some(t),
            Later::Changes => Some(0),
            Later::Off => None,
        };
        l.inbox.later_until = until;
        l.inbox.later_from = (until == Some(0)).then_some((unread, l.derived.status));
        if until.is_some() {
            l.inbox.back = false;
        }
        inner.db.execute(
            "UPDATE mates SET later_until = ?2 WHERE id = ?1",
            params![id, until],
        )?;
        Self::audit(
            inner,
            "mate_later",
            Some(id),
            &until.map_or("off".into(), |t| t.to_string()),
        );
        Ok(())
    }

    /// The owner talked to it: out of Later, and no longer "back".
    pub(super) fn engage(inner: &mut Inner, id: &str) {
        let Some(l) = inner.live.get_mut(id) else {
            return;
        };
        l.inbox.back = false;
        if l.inbox.later_until.take().is_some() {
            l.inbox.later_from = None;
            let _ = inner
                .db
                .execute("UPDATE mates SET later_until = NULL WHERE id = ?1", [id]);
        }
    }

    /// Wakes a Later mate whose time came or that changed, and works out
    /// its group. Returns whether the group (or "back") changed.
    pub(super) fn sync_attention(inner: &mut Inner, id: &str, now: i64) -> bool {
        let unread = unread_of(inner, id);
        let helper_asks = Self::helper_ask_of(inner, id).is_some();
        let Some(l) = inner.live.get_mut(id) else {
            return false;
        };
        let before = (l.inbox.attention, l.inbox.back);
        let wake = match (l.inbox.later_until, l.inbox.later_from) {
            (Some(0), Some((was_unread, was_status))) => {
                unread > was_unread
                    || (matches!(l.derived.status, Status::Ask | Status::Error)
                        && l.derived.status != was_status)
            }
            (Some(0), None) => unread > 0,
            (Some(t), _) => now >= t,
            (None, _) => false,
        };
        if wake {
            l.inbox.later_until = None;
            l.inbox.later_from = None;
            l.inbox.back = true;
            let _ = inner
                .db
                .execute("UPDATE mates SET later_until = NULL WHERE id = ?1", [id]);
        }
        let l = inner.live.get_mut(id).unwrap();
        let attention = attention_of(
            l.derived.status,
            unread,
            l.inbox.later_until.is_some(),
            l.inbox.back,
            helper_asks,
            l.status_since,
            now,
        );
        l.inbox.attention = attention;
        if attention == Attention::Settled {
            l.inbox.settled_since.get_or_insert(now);
        } else {
            l.inbox.settled_since = None;
        }
        (l.inbox.attention, l.inbox.back) != before
    }

    /// The first line of a mate's latest reply, trimmed for a row.
    pub(super) fn last_reply_of(inner: &Inner, id: &str) -> Option<String> {
        let text: String = inner
            .db
            .query_row(
                "SELECT text FROM messages WHERE mate_id = ?1 AND role = 'mate' AND kind = 'chat'
                 ORDER BY seq DESC LIMIT 1",
                [id],
                |r| r.get(0),
            )
            .ok()?;
        let line = text.lines().map(str::trim).find(|l| !l.is_empty())?;
        Some(if line.chars().count() > 140 {
            let cut: String = line.chars().take(139).collect();
            format!("{cut}…")
        } else {
            line.to_owned()
        })
    }

    /// One of a mate's helpers waiting on the owner, as `#11 tests: note`.
    pub(super) fn helper_ask_of(inner: &Inner, id: &str) -> Option<String> {
        inner
            .live
            .values()
            .filter(|h| {
                !h.closing && h.rec.parent.as_deref() == Some(id) && h.derived.status == Status::Ask
            })
            .min_by_key(|h| h.rec.number)
            .map(|h| match &h.derived.note {
                Some(n) => format!("{}: {n}", h.label()),
                None => format!("{} is waiting on you", h.label()),
            })
    }

    /// Whether the mate can settle to make room: awake, a mate rather than
    /// a helper, not starting, not in a terminal the owner may be watching,
    /// and idle (not mid-turn, nothing on its way to it, no subagent or
    /// background command running).
    fn idle(&self, inner: &Inner, l: &Live, now: i64) -> bool {
        l.rec.parent.is_none()
            && !l.closing
            && l.asleep.is_none()
            && l.wrap_up.is_none()
            && !l.starting
            && l.background.is_empty()
            && !sessions::mid_turn(inner, l)
            && !undelivered(inner, &l.rec.id, now)
            && !l
                .subagents
                .iter()
                .any(|s| s.agent.status == ttyl_api::api::SubagentStatus::Running)
            && self.engine.attach_command(&l.rec.id).is_none()
    }

    /// Room for one more running session, the mate about to start or
    /// wake: `None` when fewer run than the cap (core/cap.rs), else the
    /// idle mate that has been quiet longest, which settles to make room.
    /// `except` is left out of the candidates, not the count: it is
    /// already running (or, woken, about to be), so it still costs
    /// memory, but settling it to make room for itself wouldn't help. A
    /// running lane (core/lanes.rs, #585) counts toward the cap too, but
    /// holds no idle mate of its own to settle in its place.
    pub(super) fn room(
        &self,
        inner: &Inner,
        except: Option<&str>,
    ) -> std::result::Result<Option<String>, Full> {
        let now = now_ms();
        let running: Vec<&Live> = inner
            .live
            .values()
            .filter(|l| l.rec.parent.is_none() && !l.closing && l.asleep.is_none())
            .collect();
        let lanes_running = self.lanes.lock().unwrap().len() as u32;
        let loading = running
            .iter()
            .filter(|l| now - l.started_at < cap::LOADING_MS)
            .count();
        let n = running.len() as u32 + lanes_running;
        let cap = cap::cap(&self.memory(), n, loading as u32, cap::setting());
        if n < cap.n {
            return Ok(None);
        }
        running
            .into_iter()
            .filter(|l| Some(l.rec.id.as_str()) != except)
            .filter(|l| self.idle(inner, l, now))
            .min_by_key(|l| (l.last_activity_at, l.rec.number))
            .map(|l| Some(l.rec.id.clone()))
            .ok_or(Full { running: n, cap })
    }

    /// The cap on running sessions as `room` reads it now: the owner's
    /// `TTYL_MAX_RUNNING`, else what memory allows with those running.
    /// `crew/debug` sends it so the Lanes header can show the limit (#912).
    pub(super) fn running_cap(&self, inner: &Inner) -> u32 {
        let now = now_ms();
        let running: Vec<&Live> = inner
            .live
            .values()
            .filter(|l| l.rec.parent.is_none() && !l.closing && l.asleep.is_none())
            .collect();
        let loading = running
            .iter()
            .filter(|l| now - l.started_at < cap::LOADING_MS)
            .count();
        let n = running.len() as u32 + self.lanes.lock().unwrap().len() as u32;
        cap::cap(&self.memory(), n, loading as u32, cap::setting()).n
    }

    /// [`Core::room`], settling the mate it picks. Returns that mate; the
    /// caller stops its worker once the lock is released. The start waiting
    /// for its slot doesn't wait for a wrap-up: the mate's session gets the
    /// fallback outcome with no turn (core/wrap_up.rs).
    pub(super) fn make_room(
        &self,
        inner: &mut Inner,
        except: Option<&str>,
    ) -> std::result::Result<Option<String>, Full> {
        let settled = self.room(inner, except)?;
        if let Some(id) = &settled {
            self.settle_session(inner, id, "made room for another session");
            self.wrap_up_without_a_turn(inner, id);
            self.fall_asleep(inner, id, now_ms(), "made room for another session");
        }
        Ok(settled)
    }

    /// Settles the mate's current session (`done`). The mate keeps its
    /// number and stays in the roster, and its next message brings the
    /// session back. Returns whether it wasn't settled already.
    fn settle_session(&self, inner: &Inner, id: &str, why: &str) -> bool {
        let changed = inner
            .db
            .execute(
                "UPDATE sessions SET state = ?2
                 WHERE id = (SELECT session_id FROM mates WHERE id = ?1) AND state != ?2",
                params![id, SessionState::Done.as_str()],
            )
            .unwrap_or(0);
        if changed > 0 {
            Self::audit(inner, "session_settle", Some(id), why);
            let _ = self.publish_session(inner, id);
        }
        changed > 0
    }

    /// Settles the session of every mate settled for a day, and puts it to
    /// sleep, after its wrap-up, when it is still awake and idle.
    pub(super) fn settle_long_idle(&self, now: i64) {
        let after = settle_after();
        let due: Vec<String> = {
            let inner = self.lock();
            inner
                .live
                .values()
                .filter(|l| l.rec.parent.is_none() && !l.closing)
                .filter(|l| l.inbox.settled_since.is_some_and(|t| now - t >= after))
                .map(|l| l.rec.id.clone())
                .collect()
        };
        for id in due {
            let idle = {
                let inner = self.lock();
                if !self.settle_session(&inner, &id, "settled for a day") {
                    continue;
                }
                inner
                    .live
                    .get(&id)
                    .is_some_and(|l| self.idle(&inner, l, now))
            };
            if idle {
                if let Err(e) = self.wrap_up(&id, wrap_up::After::Sleep) {
                    tracing::warn!("couldn't put {id} to sleep: {e}");
                }
            }
        }
    }

    /// A settled session that gets a new message from the owner is active
    /// again.
    pub(super) fn unsettle(&self, inner: &Inner, id: &str) -> rusqlite::Result<()> {
        let changed = inner.db.execute(
            "UPDATE sessions SET state = ?2
             WHERE id = (SELECT session_id FROM mates WHERE id = ?1) AND state = ?3",
            params![
                id,
                SessionState::Active.as_str(),
                SessionState::Done.as_str()
            ],
        )?;
        if changed > 0 {
            self.publish_session(inner, id)?;
        }
        Ok(())
    }
}

/// How long a mate stays settled before its session settles:
/// [`SETTLE_AFTER_MS`], or `TTYL_SETTLE_MINUTES` to try it sooner.
fn settle_after() -> i64 {
    std::env::var("TTYL_SETTLE_MINUTES")
        .ok()
        .and_then(|v| v.trim().parse::<i64>().ok())
        .filter(|m| *m > 0)
        .map_or(SETTLE_AFTER_MS, |m| m * 60_000)
}

/// Whether an owner message is due to the mate and not yet delivered.
fn undelivered(inner: &Inner, id: &str, now: i64) -> bool {
    inner
        .db
        .query_row(
            "SELECT EXISTS (SELECT 1 FROM messages WHERE mate_id = ?1 AND role = 'user'
                              AND delivered_at IS NULL
                              AND (hold_until IS NULL OR hold_until <= ?2))",
            params![id, now],
            |r| r.get(0),
        )
        .unwrap_or(true)
}

fn unread_of(inner: &Inner, id: &str) -> u32 {
    inner
        .db
        .query_row(
            "SELECT COUNT(*) FROM messages WHERE mate_id = ?1 AND role = 'mate' AND read = 0",
            [id],
            |r| r.get(0),
        )
        .unwrap_or(0)
}
