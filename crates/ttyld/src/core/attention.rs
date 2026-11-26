//! The inbox (docs/DESIGN.md, "Inbox"): every mate is in one group, Needs
//! you, Working, Later or Settled, worked out from its status, its unread
//! replies and what the owner did with it.
//!
//! - **Later** is the owner's snooze (⌘L): until a time, or until the mate
//!   next replies, asks or fails. It survives a restart (`mates.later_until`,
//!   0 for "until it changes"). Its alerts wait (alerts.rs) and it comes
//!   back to Needs you marked `back`.
//! - **Settled** mates close themselves after [`SETTLED_CLOSE_MS`] unless
//!   their box is open, and the oldest settled mate closes to make room
//!   when a tenth would start.

use super::*;
use ttyl_api::api::{attention_of, Attention, Later, SETTLED_CLOSE_MS};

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

    /// Settled mates that may close on their own, oldest first. A helper
    /// goes with its parent, and a mate whose box is open stays.
    fn settled_closable(inner: &Inner, any_box: bool) -> Vec<(i64, String)> {
        let mut out: Vec<(i64, String)> = inner
            .live
            .values()
            .filter(|l| !l.closing && l.rec.parent.is_none())
            .filter(|l| any_box || !l.rec.window.is_some_and(|w| w.open))
            .filter_map(|l| l.inbox.settled_since.map(|t| (t, l.rec.id.clone())))
            .collect();
        out.sort();
        out
    }

    /// Closes mates settled for a day (memory is saved first, and they stay
    /// in Settled to reopen for 30 days).
    pub(super) fn close_long_settled(&self, now: i64) {
        let due: Vec<String> = {
            let inner = self.lock();
            Self::settled_closable(&inner, false)
                .into_iter()
                .filter(|(t, _)| now - t >= SETTLED_CLOSE_MS)
                .map(|(_, id)| id)
                .collect()
        };
        let Some(me) = self.me.get().and_then(|w| w.upgrade()) else {
            return;
        };
        for id in due {
            Self::audit(&self.lock(), "auto_close", Some(&id), "settled for a day");
            let _ = me.close(&id);
        }
    }

    /// With every slot taken, closes the oldest settled mate so a new one
    /// can start, preferring one whose box isn't open.
    pub(super) fn make_room(&self) {
        let victim = {
            let inner = self.lock();
            let open = inner
                .live
                .values()
                .filter(|l| !l.closing && l.rec.parent.is_none())
                .count() as u32;
            if open < MAX_OPEN_MATES {
                return;
            }
            Self::settled_closable(&inner, false)
                .into_iter()
                .chain(Self::settled_closable(&inner, true))
                .map(|(_, id)| id)
                .next()
        };
        let (Some(id), Some(me)) = (victim, self.me.get().and_then(|w| w.upgrade())) else {
            return;
        };
        Self::audit(
            &self.lock(),
            "auto_close",
            Some(&id),
            "made room for a new mate",
        );
        let _ = me.close(&id);
    }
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
