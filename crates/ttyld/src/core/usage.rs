//! Plan usage (docs/SPEC.md, "Usage"): what Claude Code tells the mates'
//! sessions about the owner's plan limits, kept so the app can show a
//! meter, and "send when limits reset", which holds a message until then.
//!
//! The numbers come only from the sessions (`rate_limit_event` in the
//! Agent SDK, passed on by the worker as a `rate_limit` frame). ttyld never
//! reads a Claude credential or asks Anthropic itself (SPEC rules 2 and 4).

use super::*;
use ttyl_api::api::{LimitStatus, UsageView, UsageWindow};

/// A held message goes this long after the reset, so the first try isn't
/// refused by a clock a little behind Anthropic's.
pub(super) const RESET_MARGIN_MS: i64 = 60_000;

/// Seconds or ms to ms.
fn to_ms(t: f64) -> i64 {
    if t < 1e12 {
        (t * 1000.0) as i64
    } else {
        t as i64
    }
}

/// A fraction or a percent to a percent.
fn to_percent(u: f64) -> f64 {
    let p = if u <= 1.0 { u * 100.0 } else { u };
    p.clamp(0.0, 100.0)
}

impl Core {
    /// What the app shows: every window, and when work can go again if a
    /// limit is hit. A window whose reset has passed reads as fresh.
    pub fn usage(&self) -> UsageView {
        let now = now_ms();
        let map = self.usage.lock().unwrap_or_else(|e| e.into_inner());
        let mut windows: Vec<UsageWindow> = map
            .values()
            .cloned()
            .map(|mut w| {
                if w.resets_at.is_some_and(|t| t <= now) {
                    w.status = LimitStatus::Allowed;
                    w.used = None;
                    w.resets_at = None;
                }
                w
            })
            .collect();
        windows.sort_by(|a, b| {
            order(&a.kind)
                .cmp(&order(&b.kind))
                .then(a.kind.cmp(&b.kind))
        });
        let limited_until = windows
            .iter()
            .filter(|w| w.status == LimitStatus::Limited)
            .filter_map(|w| w.resets_at)
            .max();
        UsageView {
            windows,
            limited_until,
        }
    }

    pub(super) fn on_rate_limit(
        &self,
        kind: Option<String>,
        status: &str,
        utilization: Option<f64>,
        resets_at: Option<f64>,
    ) {
        let kind = kind
            .map(|k| k.trim().to_ascii_lowercase())
            .filter(|k| {
                !k.is_empty()
                    && k.len() <= 40
                    && k.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
            })
            .unwrap_or_else(|| "five_hour".into());
        let status = match status {
            "rejected" => LimitStatus::Limited,
            "allowed_warning" => LimitStatus::Warning,
            _ => LimitStatus::Allowed,
        };
        let w = UsageWindow {
            kind: kind.clone(),
            status,
            used: utilization.filter(|u| u.is_finite()).map(to_percent),
            resets_at: resets_at.filter(|t| t.is_finite() && *t > 0.0).map(to_ms),
            updated_at: now_ms(),
        };
        let changed = {
            let mut map = self.usage.lock().unwrap_or_else(|e| e.into_inner());
            if map.len() >= 16 && !map.contains_key(&kind) {
                return;
            }
            let before = map.get(&kind).map(|o| (o.status, o.used, o.resets_at));
            map.insert(kind, w.clone());
            before != Some((w.status, w.used, w.resets_at))
        };
        if changed {
            self.emit(StreamEvent::Usage {
                usage: self.usage(),
            });
        }
    }

    /// Sends a mate's held messages now: one (`msg_id`) or every one that
    /// is due. `true` when something was released.
    pub(super) fn release_held(
        &self,
        inner: &mut Inner,
        mate_id: &str,
        msg_id: Option<&str>,
        now: i64,
    ) -> rusqlite::Result<bool> {
        let n = match msg_id {
            Some(m) => inner.db.execute(
                "UPDATE messages SET hold_until = NULL
                 WHERE id = ?1 AND mate_id = ?2 AND delivered_at IS NULL
                   AND hold_until IS NOT NULL",
                params![m, mate_id],
            )?,
            None => inner.db.execute(
                "UPDATE messages SET hold_until = NULL
                 WHERE mate_id = ?1 AND delivered_at IS NULL AND hold_until <= ?2",
                params![mate_id, now],
            )?,
        };
        if n > 0 {
            self.flush(inner, mate_id)?;
        }
        Ok(n > 0)
    }

    /// From the watchdog: held messages whose time came go out, and the
    /// meter forgets limits that have reset.
    pub(super) fn release_due(&self, now: i64) {
        let mut inner = self.lock();
        let ids: Vec<String> = {
            let Ok(mut stmt) = inner.db.prepare(
                "SELECT DISTINCT mate_id FROM messages
                 WHERE role = 'user' AND delivered_at IS NULL AND hold_until <= ?1",
            ) else {
                return;
            };
            stmt.query_map([now], |r| r.get(0))
                .map(|rows| rows.filter_map(|r| r.ok()).collect())
                .unwrap_or_default()
        };
        for id in ids {
            if !inner.live.contains_key(&id) {
                continue;
            }
            if let Ok(true) = self.release_held(&mut inner, &id, None, now) {
                Self::audit(&inner, "held_released", Some(&id), "limit reset");
                if let Some(l) = inner.live.get_mut(&id) {
                    l.last_user_msg_at = Some(now);
                    l.last_activity_at = now;
                }
                self.refresh(&mut inner, &id, true);
            }
        }
        drop(inner);
        let reset = {
            let mut map = self.usage.lock().unwrap_or_else(|e| e.into_inner());
            let mut reset = false;
            for w in map.values_mut() {
                if w.resets_at.is_some_and(|t| t <= now) {
                    w.status = LimitStatus::Allowed;
                    w.used = None;
                    w.resets_at = None;
                    reset = true;
                }
            }
            reset
        };
        if reset {
            self.emit(StreamEvent::Usage {
                usage: self.usage(),
            });
        }
    }
}

/// The session window first, then the week, then the rest.
fn order(kind: &str) -> u8 {
    match kind {
        "five_hour" => 0,
        "seven_day" => 1,
        "seven_day_opus" | "seven_day_sonnet" => 2,
        _ => 3,
    }
}
