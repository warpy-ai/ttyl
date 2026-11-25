//! Which desktop notifications to show (docs/DESIGN.md, "Notifications").
//! A clippy should tap you on the shoulder once per thing that needs you,
//! never while you're already looking at its box, and never in a burst.

use std::collections::{HashMap, VecDeque};

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AlertKind {
    /// A clippy replied.
    Reply,
    /// A clippy set `blocked` and is waiting on an answer.
    Question,
    /// A tool approval is waiting.
    Approval,
    /// A question or approval has waited five minutes.
    Reminder,
    Error,
    /// A routine's reply, or a routine that couldn't run.
    Routine,
    /// One summary for a group message.
    Group,
    /// A clippy called the `notify` tool.
    Note,
}

fn yes() -> bool {
    true
}

/// The owner's notification settings. Every field defaults to on.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct AlertPrefs {
    #[serde(default = "yes")]
    pub enabled: bool,
    /// Replies, including group summaries.
    #[serde(default = "yes")]
    pub replies: bool,
    /// Questions, approvals and their reminders.
    #[serde(default = "yes")]
    pub asks: bool,
    #[serde(default = "yes")]
    pub errors: bool,
    #[serde(default = "yes")]
    pub routines: bool,
    /// Notes clippys send with the `notify` tool.
    #[serde(default = "yes")]
    pub notes: bool,
    /// Play the notification sound.
    #[serde(default = "yes")]
    pub sound: bool,
}

impl Default for AlertPrefs {
    fn default() -> Self {
        Self {
            enabled: true,
            replies: true,
            asks: true,
            errors: true,
            routines: true,
            notes: true,
            sound: true,
        }
    }
}

impl AlertPrefs {
    pub fn wants(&self, kind: AlertKind) -> bool {
        self.enabled
            && match kind {
                AlertKind::Reply | AlertKind::Group => self.replies,
                AlertKind::Question | AlertKind::Approval | AlertKind::Reminder => self.asks,
                AlertKind::Error => self.errors,
                AlertKind::Routine => self.routines,
                AlertKind::Note => self.notes,
            }
    }
}

/// A question and the reply that carries it arrive within this window; the
/// second one is the same news.
pub const SAME_NEWS_MS: i64 = 15_000;
/// At most this many notifications a minute across every clippy. Errors and
/// approvals always get through.
pub const PER_MINUTE: usize = 6;

/// Remembers what was shown recently, to drop repeats and bursts.
#[derive(Debug, Default)]
pub struct Gate {
    last: HashMap<String, (i64, AlertKind)>,
    shown: VecDeque<i64>,
}

impl Gate {
    /// Decides whether to show one notification, and records it if so.
    pub fn allow(
        &mut self,
        prefs: &AlertPrefs,
        clippy_id: Option<&str>,
        kind: AlertKind,
        box_visible: bool,
        now: i64,
    ) -> bool {
        if !prefs.wants(kind) || box_visible {
            return false;
        }
        if let (Some(id), true) = (
            clippy_id,
            matches!(kind, AlertKind::Reply | AlertKind::Question),
        ) {
            if let Some((at, prev)) = self.last.get(id) {
                let pair = matches!(
                    (prev, kind),
                    (AlertKind::Question, AlertKind::Reply)
                        | (AlertKind::Reply, AlertKind::Question)
                        | (AlertKind::Approval, AlertKind::Reply)
                );
                if pair && now - at < SAME_NEWS_MS {
                    return false;
                }
            }
        }
        while self.shown.front().is_some_and(|t| now - t >= 60_000) {
            self.shown.pop_front();
        }
        let urgent = matches!(kind, AlertKind::Error | AlertKind::Approval);
        if self.shown.len() >= PER_MINUTE && !urgent {
            return false;
        }
        self.shown.push_back(now);
        if let Some(id) = clippy_id {
            self.last.insert(id.to_owned(), (now, kind));
            if self.last.len() > 64 {
                self.last.retain(|_, (t, _)| now - *t < SAME_NEWS_MS);
            }
        }
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn prefs_turn_kinds_off() {
        let p: AlertPrefs = serde_json::from_str(r#"{"replies":false}"#).unwrap();
        assert!(!p.wants(AlertKind::Reply));
        assert!(!p.wants(AlertKind::Group));
        assert!(p.wants(AlertKind::Question));
        let off = AlertPrefs {
            enabled: false,
            ..Default::default()
        };
        assert!(!off.wants(AlertKind::Error));
    }

    #[test]
    fn nothing_while_the_box_is_visible() {
        let mut g = Gate::default();
        assert!(!g.allow(
            &AlertPrefs::default(),
            Some("c1"),
            AlertKind::Error,
            true,
            0
        ));
    }

    #[test]
    fn a_question_and_its_reply_notify_once() {
        let p = AlertPrefs::default();
        let mut g = Gate::default();
        assert!(g.allow(&p, Some("c1"), AlertKind::Question, false, 1_000));
        assert!(!g.allow(&p, Some("c1"), AlertKind::Reply, false, 2_000));
        // Another clippy isn't affected.
        assert!(g.allow(&p, Some("c2"), AlertKind::Reply, false, 2_500));
        // Later news from the same clippy is news again.
        assert!(g.allow(&p, Some("c1"), AlertKind::Reply, false, 40_000));
        // The other order too.
        assert!(!g.allow(&p, Some("c1"), AlertKind::Question, false, 41_000));
    }

    #[test]
    fn bursts_are_capped_but_errors_get_through() {
        let p = AlertPrefs::default();
        let mut g = Gate::default();
        for i in 0..PER_MINUTE {
            assert!(g.allow(
                &p,
                Some(&format!("c{i}")),
                AlertKind::Reply,
                false,
                i as i64
            ));
        }
        assert!(!g.allow(&p, Some("c9"), AlertKind::Note, false, 100));
        assert!(g.allow(&p, Some("c9"), AlertKind::Error, false, 200));
        // A minute later the window has room again.
        assert!(g.allow(&p, Some("c9"), AlertKind::Note, false, 61_000));
    }
}
