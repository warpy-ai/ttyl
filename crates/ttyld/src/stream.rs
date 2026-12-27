//! The numbered event journal behind `/v1/stream`.
//!
//! Every event ttyld publishes gets a sequence number and is kept in a
//! short ring, so a client that drops its socket (a phone going through a
//! tunnel, a laptop waking up) can reconnect with `?epoch=&since=` and get
//! only what it missed. When the ring no longer reaches back that far, or
//! ttyld restarted (a new epoch), the client gets a fresh snapshot instead.

use std::collections::VecDeque;
use std::sync::{Arc, Mutex};

use tokio::sync::broadcast;
use ttyl_api::api::{StreamEvent, StreamFrame, STREAM_PROTOCOL};

/// How many events a reconnecting client can catch up on.
pub const RING: usize = 4096;

/// One numbered event, serialized once for every client.
#[derive(Debug)]
pub struct Numbered {
    pub seq: u64,
    pub event: StreamEvent,
    pub json: String,
}

struct Ring {
    epoch: String,
    seq: u64,
    events: VecDeque<Arc<Numbered>>,
}

pub struct Journal {
    ring: Mutex<Ring>,
    tx: broadcast::Sender<Arc<Numbered>>,
    host: String,
}

/// Where a new stream client starts.
pub enum Start {
    /// The events after the client's `since`, oldest first.
    Resume(Vec<Arc<Numbered>>),
    /// Too old or another epoch: send a snapshot.
    Fresh,
}

fn new_epoch() -> String {
    use rand::RngExt;
    let n: u64 = rand::rng().random();
    format!("{n:016x}")
}

impl Journal {
    pub fn new(host: String) -> Arc<Self> {
        let (tx, _) = broadcast::channel(1024);
        Arc::new(Self {
            ring: Mutex::new(Ring {
                epoch: new_epoch(),
                seq: 0,
                events: VecDeque::with_capacity(RING),
            }),
            tx,
            host,
        })
    }

    /// Numbers every event sent on `events` from now on.
    pub fn start(host: String, events: &broadcast::Sender<StreamEvent>) -> Arc<Self> {
        let journal = Self::new(host);
        let mut rx = events.subscribe();
        let j = Arc::clone(&journal);
        tokio::spawn(async move {
            loop {
                match rx.recv().await {
                    Ok(ev) => j.push(ev),
                    Err(broadcast::error::RecvError::Lagged(n)) => {
                        tracing::warn!(n, "event journal fell behind; starting a new epoch");
                        j.reset();
                    }
                    Err(broadcast::error::RecvError::Closed) => return,
                }
            }
        });
        journal
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Ring> {
        self.ring.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub fn push(&self, event: StreamEvent) {
        let mut ring = self.lock();
        ring.seq += 1;
        let frame = StreamFrame {
            seq: Some(ring.seq),
            host: crate::federation::event_host(&event),
            event,
        };
        let json = serde_json::to_string(&frame).expect("events serialize");
        let n = Arc::new(Numbered {
            seq: ring.seq,
            event: frame.event,
            json,
        });
        if ring.events.len() == RING {
            ring.events.pop_front();
        }
        ring.events.push_back(Arc::clone(&n));
        // Sent under the lock, so subscribers see events in seq order.
        let _ = self.tx.send(n);
    }

    /// Forgets the history: every resuming client gets a snapshot.
    fn reset(&self) {
        let mut ring = self.lock();
        ring.epoch = new_epoch();
        ring.events.clear();
    }

    pub fn hello(&self) -> StreamEvent {
        let ring = self.lock();
        self.hello_of(&ring)
    }

    fn hello_of(&self, ring: &Ring) -> StreamEvent {
        StreamEvent::Hello {
            protocol: STREAM_PROTOCOL,
            epoch: ring.epoch.clone(),
            seq: ring.seq,
            caps: vec!["resume".into(), "alerts".into(), "mate-tasks".into()],
            host: self.host.clone(),
            api_level: Some(ttyl_api::API_LEVEL),
            min_client_level: Some(ttyl_api::MIN_CLIENT_LEVEL),
        }
    }

    /// Subscribes a client. `resume` is the `(epoch, since)` it last saw.
    /// Events that arrive on the receiver with `seq` at or below the
    /// returned hello's `seq` were already covered and should be skipped.
    pub fn attach(
        &self,
        resume: Option<(&str, u64)>,
    ) -> (StreamEvent, Start, broadcast::Receiver<Arc<Numbered>>) {
        let ring = self.lock();
        let rx = self.tx.subscribe();
        let hello = self.hello_of(&ring);
        let start = match resume {
            Some((epoch, since)) if epoch == ring.epoch && since <= ring.seq => {
                let oldest = ring.events.front().map(|e| e.seq).unwrap_or(ring.seq + 1);
                if since + 1 >= oldest {
                    Start::Resume(
                        ring.events
                            .iter()
                            .filter(|e| e.seq > since)
                            .cloned()
                            .collect(),
                    )
                } else {
                    Start::Fresh
                }
            }
            _ => Start::Fresh,
        };
        (hello, start, rx)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn closed(id: &str) -> StreamEvent {
        StreamEvent::MateClosed { id: id.into() }
    }

    fn epoch_of(hello: &StreamEvent) -> (String, u64) {
        match hello {
            StreamEvent::Hello { epoch, seq, .. } => (epoch.clone(), *seq),
            _ => panic!("not a hello"),
        }
    }

    #[test]
    fn resumes_after_since() {
        let j = Journal::new("mac".into());
        for i in 0..5 {
            j.push(closed(&format!("m{i}")));
        }
        let (epoch, seq) = epoch_of(&j.hello());
        assert_eq!(seq, 5);
        let (_, start, _) = j.attach(Some((&epoch, 3)));
        let Start::Resume(evs) = start else {
            panic!("expected resume")
        };
        assert_eq!(evs.iter().map(|e| e.seq).collect::<Vec<_>>(), vec![4, 5]);
        assert!(evs[0].json.contains("\"seq\":4"));
        assert!(evs[0].json.contains("\"type\":\"mate_closed\""));
        // Already up to date.
        let (_, start, _) = j.attach(Some((&epoch, 5)));
        assert!(matches!(start, Start::Resume(v) if v.is_empty()));
    }

    #[test]
    fn other_epoch_or_future_seq_gets_a_snapshot() {
        let j = Journal::new("mac".into());
        j.push(closed("a"));
        let (epoch, _) = epoch_of(&j.hello());
        assert!(matches!(j.attach(Some(("nope", 0))).1, Start::Fresh));
        assert!(matches!(j.attach(Some((&epoch, 9))).1, Start::Fresh));
        assert!(matches!(j.attach(None).1, Start::Fresh));
        j.reset();
        assert!(matches!(j.attach(Some((&epoch, 1))).1, Start::Fresh));
    }

    #[test]
    fn too_old_gets_a_snapshot() {
        let j = Journal::new("mac".into());
        for _ in 0..RING + 10 {
            j.push(closed("x"));
        }
        let (epoch, _) = epoch_of(&j.hello());
        assert!(matches!(j.attach(Some((&epoch, 3))).1, Start::Fresh));
        let (_, start, _) = j.attach(Some((&epoch, 10)));
        assert!(matches!(start, Start::Resume(v) if v.len() == RING));
    }

    #[test]
    fn frames_round_trip_with_seq() {
        let f: StreamFrame =
            serde_json::from_str(r#"{"seq":7,"type":"mate_closed","id":"m1"}"#).unwrap();
        assert_eq!(f.seq, Some(7));
        assert_eq!(f.event, closed("m1"));
        // Old clients parse a numbered frame as a plain event.
        let e: StreamEvent =
            serde_json::from_str(r#"{"seq":7,"type":"mate_closed","id":"m1"}"#).unwrap();
        assert_eq!(e, closed("m1"));
    }

    #[test]
    fn hello_advertises_the_phone_mate_tasks_route() {
        let j = Journal::new("mac".into());
        let StreamEvent::Hello { caps, .. } = j.hello() else {
            panic!("expected hello");
        };
        assert!(caps.iter().any(|cap| cap == "mate-tasks"));
    }

    #[test]
    fn hello_carries_api_level_and_min_client_level() {
        let j = Journal::new("mac".into());
        let json = serde_json::to_string(&j.hello()).unwrap();
        let v: serde_json::Value = serde_json::from_str(&json).unwrap();
        assert_eq!(v["type"], "hello");
        assert_eq!(v["api_level"], ttyl_api::API_LEVEL);
        assert_eq!(v["min_client_level"], ttyl_api::MIN_CLIENT_LEVEL);
        // Older hello frames without those fields still decode.
        let old: StreamEvent = serde_json::from_str(
            r#"{"type":"hello","protocol":2,"epoch":"e1","seq":0,"caps":[],"host":"mac"}"#,
        )
        .unwrap();
        assert!(matches!(
            old,
            StreamEvent::Hello {
                api_level: None,
                min_client_level: None,
                ..
            }
        ));
    }
}
