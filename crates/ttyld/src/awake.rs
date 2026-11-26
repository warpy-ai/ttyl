//! Keeps the Mac from idle-sleeping while a mate is working, so a task
//! you started from your phone (or left running at your desk) finishes.
//! It only blocks idle sleep: closing the lid still sleeps the Mac.
//!
//! On macOS this runs `caffeinate -i -w <ttyld's pid>`, which also lets go
//! by itself if ttyld exits. Set `TTYL_NO_KEEP_AWAKE=1` to turn it off.

use std::collections::HashMap;
use std::time::Duration;

use tokio::sync::broadcast;
use ttyl_api::api::{MateView, StreamEvent};
use ttyl_api::Status;

/// How long the Mac stays awake after the last mate stops working, so a
/// short gap between turns doesn't let it doze off.
pub const GRACE: Duration = Duration::from_secs(120);

/// Tracks which mates are working.
#[derive(Default)]
pub struct Working {
    status: HashMap<String, Status>,
}

impl Working {
    pub fn new(mates: &[MateView]) -> Self {
        Self {
            status: mates.iter().map(|m| (m.id.clone(), m.status)).collect(),
        }
    }

    /// Applies an event; returns whether any mate is working now.
    pub fn apply(&mut self, ev: &StreamEvent) -> bool {
        match ev {
            StreamEvent::Snapshot { mates, .. } => *self = Self::new(mates),
            StreamEvent::Mate { mate } => {
                self.status.insert(mate.id.clone(), mate.status);
            }
            StreamEvent::MateClosed { id } => {
                self.status.remove(id);
            }
            _ => {}
        }
        self.any()
    }

    pub fn any(&self) -> bool {
        self.status.values().any(|s| *s == Status::Running)
    }
}

struct Assertion(Option<tokio::process::Child>);

impl Assertion {
    fn hold(&mut self) {
        if self.0.is_some() || !cfg!(target_os = "macos") {
            return;
        }
        let pid = std::process::id().to_string();
        match tokio::process::Command::new("/usr/bin/caffeinate")
            .args(["-i", "-w", &pid])
            .kill_on_drop(true)
            .spawn()
        {
            Ok(child) => {
                tracing::info!("keeping the Mac awake while mates work");
                self.0 = Some(child);
            }
            Err(e) => tracing::warn!("couldn't run caffeinate: {e}"),
        }
    }

    fn release(&mut self) {
        if let Some(mut child) = self.0.take() {
            let _ = child.start_kill();
            tracing::info!("mates are idle; the Mac may sleep");
        }
    }
}

/// Watches mate statuses until the channel closes.
pub fn start(events: &broadcast::Sender<StreamEvent>, mates: &[MateView]) {
    if std::env::var_os("TTYL_NO_KEEP_AWAKE").is_some() {
        return;
    }
    let mut rx = events.subscribe();
    let mut working = Working::new(mates);
    tokio::spawn(async move {
        let mut held = Assertion(None);
        let mut idle_since: Option<tokio::time::Instant> = None;
        if working.any() {
            held.hold();
        }
        loop {
            let deadline = idle_since.map(|t| t + GRACE);
            let ev = match deadline {
                Some(d) => match tokio::time::timeout_at(d, rx.recv()).await {
                    Ok(ev) => ev,
                    Err(_) => {
                        held.release();
                        idle_since = None;
                        continue;
                    }
                },
                None => rx.recv().await,
            };
            match ev {
                Ok(ev) => {
                    if working.apply(&ev) {
                        idle_since = None;
                        held.hold();
                    } else if held.0.is_some() && idle_since.is_none() {
                        idle_since = Some(tokio::time::Instant::now());
                    }
                }
                Err(broadcast::error::RecvError::Lagged(_)) => continue,
                Err(broadcast::error::RecvError::Closed) => return,
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ev(id: &str, status: &str) -> StreamEvent {
        serde_json::from_value(serde_json::json!({
            "type": "mate",
            "mate": {
                "id": id, "number": 1, "name": null, "profile": "default", "slot": 0,
                "status": status, "status_note": null, "status_emoji": null,
                "suggested_name": null, "unread": 0, "window": null, "workspace": 1,
                "model": null, "effort": null, "permission_mode": "ask",
                "created_at": 0, "status_since": 0, "queued": []
            }
        }))
        .unwrap()
    }

    #[test]
    fn working_while_any_mate_runs() {
        let mut w = Working::default();
        assert!(!w.any());
        assert!(w.apply(&ev("a", "running")));
        assert!(w.apply(&ev("b", "ask")));
        assert!(!w.apply(&ev("a", "waiting")));
        assert!(w.apply(&ev("b", "running")));
        assert!(!w.apply(&StreamEvent::MateClosed { id: "b".into() }));
    }
}
