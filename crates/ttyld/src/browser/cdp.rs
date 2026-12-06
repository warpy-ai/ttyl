//! A small Chrome DevTools Protocol client: one WebSocket to the browser,
//! every tab on it through flattened sessions (`Target.attachToTarget`
//! with `flatten`), each call answered by id.

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use tokio::sync::{mpsc, oneshot};
use tokio_tungstenite::tungstenite::Message;

/// How long one CDP call may take before it is given up.
const CALL_TIMEOUT: Duration = Duration::from_secs(30);

/// An event the browser sent unasked, with the session (tab) it came from.
#[derive(Debug, Clone)]
pub struct Event {
    pub session: Option<String>,
    pub method: String,
    pub params: Value,
}

type Waiting = Arc<Mutex<HashMap<u64, oneshot::Sender<Result<Value, String>>>>>;

pub struct Cdp {
    out: mpsc::UnboundedSender<String>,
    waiting: Waiting,
    next: AtomicU64,
}

impl Cdp {
    /// Connects to the browser's endpoint (`ws://127.0.0.1:<port>/devtools/browser/<id>`).
    /// Events go to `events`; the connection ends when the browser does.
    pub async fn connect(url: &str, events: mpsc::UnboundedSender<Event>) -> Result<Self, String> {
        let (ws, _) = tokio_tungstenite::connect_async(url)
            .await
            .map_err(|e| format!("could not reach the browser: {e}"))?;
        let (mut sink, mut stream) = ws.split();
        let (out, mut rx) = mpsc::unbounded_channel::<String>();
        tokio::spawn(async move {
            while let Some(text) = rx.recv().await {
                if sink.send(Message::Text(text.into())).await.is_err() {
                    break;
                }
            }
        });
        let waiting: Waiting = Arc::default();
        let w = waiting.clone();
        tokio::spawn(async move {
            while let Some(Ok(msg)) = stream.next().await {
                let Message::Text(text) = msg else { continue };
                let Ok(v) = serde_json::from_str::<Value>(&text) else {
                    continue;
                };
                route(&w, &events, v);
            }
            // The browser went away: fail every call still waiting.
            for (_, tx) in w.lock().unwrap().drain() {
                let _ = tx.send(Err("the browser closed".into()));
            }
        });
        Ok(Cdp {
            out,
            waiting,
            next: AtomicU64::new(1),
        })
    }

    /// Sends `method` without waiting for its answer, which is dropped.
    pub fn notify(&self, session: Option<&str>, method: &str, params: Value) {
        let id = self.next.fetch_add(1, Ordering::Relaxed);
        let mut msg = json!({ "id": id, "method": method, "params": params });
        if let Some(s) = session {
            msg["sessionId"] = s.into();
        }
        let _ = self.out.send(msg.to_string());
    }

    /// Calls `method` on the browser, or on a tab's `session`.
    pub async fn call(
        &self,
        session: Option<&str>,
        method: &str,
        params: Value,
    ) -> Result<Value, String> {
        let id = self.next.fetch_add(1, Ordering::Relaxed);
        let mut msg = json!({ "id": id, "method": method, "params": params });
        if let Some(s) = session {
            msg["sessionId"] = s.into();
        }
        let (tx, rx) = oneshot::channel();
        self.waiting.lock().unwrap().insert(id, tx);
        if self.out.send(msg.to_string()).is_err() {
            self.waiting.lock().unwrap().remove(&id);
            return Err("the browser closed".into());
        }
        match tokio::time::timeout(CALL_TIMEOUT, rx).await {
            Ok(Ok(answer)) => answer,
            Ok(Err(_)) => Err("the browser closed".into()),
            Err(_) => {
                self.waiting.lock().unwrap().remove(&id);
                Err(format!(
                    "the browser took over {}s on {method}",
                    CALL_TIMEOUT.as_secs()
                ))
            }
        }
    }
}

/// Hands an answer to its caller, or an event to `events`.
fn route(waiting: &Waiting, events: &mpsc::UnboundedSender<Event>, v: Value) {
    if let Some(id) = v.get("id").and_then(Value::as_u64) {
        let Some(tx) = waiting.lock().unwrap().remove(&id) else {
            return;
        };
        let answer = match v.get("error") {
            Some(e) => Err(e
                .get("message")
                .and_then(Value::as_str)
                .unwrap_or("the browser refused")
                .to_owned()),
            None => Ok(v.get("result").cloned().unwrap_or(Value::Null)),
        };
        let _ = tx.send(answer);
    } else if let Some(method) = v.get("method").and_then(Value::as_str) {
        let _ = events.send(Event {
            session: v
                .get("sessionId")
                .and_then(Value::as_str)
                .map(str::to_owned),
            method: method.to_owned(),
            params: v.get("params").cloned().unwrap_or(Value::Null),
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn answers_reach_their_caller_and_events_their_listener() {
        let waiting: Waiting = Arc::default();
        let (etx, mut erx) = mpsc::unbounded_channel();
        let (tx, rx) = oneshot::channel();
        waiting.lock().unwrap().insert(3, tx);
        route(&waiting, &etx, json!({"id": 3, "result": {"ok": 1}}));
        assert_eq!(rx.await.unwrap(), Ok(json!({"ok": 1})));

        let (tx, rx) = oneshot::channel();
        waiting.lock().unwrap().insert(4, tx);
        route(
            &waiting,
            &etx,
            json!({"id": 4, "error": {"code": -32000, "message": "No node"}}),
        );
        assert_eq!(rx.await.unwrap(), Err("No node".into()));

        route(
            &waiting,
            &etx,
            json!({"method": "Runtime.consoleAPICalled", "sessionId": "S1", "params": {"type": "log"}}),
        );
        let e = erx.recv().await.unwrap();
        assert_eq!(e.session.as_deref(), Some("S1"));
        assert_eq!(e.method, "Runtime.consoleAPICalled");
    }
}
