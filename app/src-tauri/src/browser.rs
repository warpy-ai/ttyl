//! The browser panel in the app: a window attaches to a workspace's shared
//! browser view in ttyld (`/v1/workspaces/{n}/browser`), gets its page
//! messages and JPEG frames as `ttyl://browser` events, and sends the
//! person's input back through the same socket. The page itself runs in
//! ttyld's headless Chromium, never in the app's frame.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use futures_util::{SinkExt, StreamExt};
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};
use tokio::sync::mpsc;
use ttyl_client::WsMessage;

use crate::daemon::Daemon;

/// A window's attachment to one workspace's browser.
type Key = (String, u32);

/// The attachment holding a key: the id the panel gave it, and where its
/// input goes once its socket is open.
struct Hold {
    id: u64,
    input: Option<mpsc::UnboundedSender<String>>,
}

/// Each window's attachments. A key has one at a time: a newer attach or a
/// detach drops the one before, and with it its sender, which closes its
/// socket and lets ttyld stop casting.
#[derive(Default)]
pub struct Attached {
    all: Mutex<HashMap<Key, Hold>>,
}

impl Attached {
    /// Attachment `id` takes `key` while its socket opens.
    fn claim(&self, key: Key, id: u64) {
        self.all
            .lock()
            .unwrap()
            .insert(key, Hold { id, input: None });
    }

    /// Hands `id` its input once its socket is open; false when it was
    /// detached or replaced meanwhile, so the socket must close.
    fn open(&self, key: &Key, id: u64, input: mpsc::UnboundedSender<String>) -> bool {
        match self.all.lock().unwrap().get_mut(key) {
            Some(h) if h.id == id => {
                h.input = Some(input);
                true
            }
            _ => false,
        }
    }

    /// Lets go of `key` if `id` still holds it.
    fn release(&self, key: &Key, id: u64) {
        let mut all = self.all.lock().unwrap();
        if all.get(key).is_some_and(|h| h.id == id) {
            all.remove(key);
        }
    }

    fn input(&self, key: &Key) -> Option<mpsc::UnboundedSender<String>> {
        self.all.lock().unwrap().get(key)?.input.clone()
    }
}

#[derive(Clone, Serialize)]
struct Msg {
    ws: u32,
    /// The attachment it is for, so a panel skips an older one's messages.
    id: u64,
    /// One JSON message from ttyld, as it sent it.
    data: String,
    /// The socket closed: ttyld went away.
    closed: bool,
}

fn key(window: &WebviewWindow, ws: u32) -> Key {
    (window.label().to_owned(), ws)
}

/// Attaches `window` to workspace `ws`'s browser as attachment `id`: the
/// page it shows first, then each change and frame.
#[tauri::command]
pub async fn browser_attach(
    app: AppHandle,
    window: WebviewWindow,
    daemon: tauri::State<'_, Arc<Daemon>>,
    attached: tauri::State<'_, Attached>,
    ws: u32,
    id: u64,
) -> Result<(), String> {
    let key = key(&window, ws);
    attached.claim(key.clone(), id);
    let socket = daemon
        .client
        .ws(&format!("/v1/workspaces/{ws}/browser"))
        .await;
    let mut socket = match socket {
        Ok(s) => s,
        Err(e) => {
            attached.release(&key, id);
            return Err(e.to_string());
        }
    };
    let (tx, mut rx) = mpsc::unbounded_channel::<String>();
    if !attached.open(&key, id, tx) {
        let _ = socket.close(None).await;
        return Ok(());
    }
    let (mut sink, mut stream) = socket.split();

    tauri::async_runtime::spawn(async move {
        while let Some(text) = rx.recv().await {
            if sink.send(WsMessage::Text(text.into())).await.is_err() {
                break;
            }
        }
        let _ = sink.close().await;
    });

    tauri::async_runtime::spawn(async move {
        let label = key.0.as_str();
        while let Some(msg) = stream.next().await {
            let data = match msg {
                Ok(WsMessage::Text(t)) => t.as_str().to_owned(),
                Ok(WsMessage::Close(_)) | Err(_) => break,
                Ok(_) => continue,
            };
            let m = Msg {
                ws,
                id,
                data,
                closed: false,
            };
            if app.emit_to(label, "ttyl://browser", m).is_err() {
                break;
            }
        }
        app.state::<Attached>().release(&key, id);
        let closed = Msg {
            ws,
            id,
            data: String::new(),
            closed: true,
        };
        let _ = app.emit_to(label, "ttyl://browser", closed);
    });
    Ok(())
}

/// The person's input for the browser this window attached to, as JSON.
#[tauri::command]
pub fn browser_send(
    window: WebviewWindow,
    attached: tauri::State<'_, Attached>,
    ws: u32,
    msg: String,
) -> Result<(), String> {
    let tx = attached.input(&key(&window, ws)).ok_or("not attached")?;
    tx.send(msg).map_err(|_| "browser view closed".to_string())
}

/// Drops attachment `id`; the browser keeps running in ttyld.
#[tauri::command]
pub fn browser_detach(
    window: WebviewWindow,
    attached: tauri::State<'_, Attached>,
    ws: u32,
    id: u64,
) {
    attached.release(&key(&window, ws), id);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn k() -> Key {
        ("main".into(), 1)
    }

    /// A panel attaches, detaches while the socket is still opening, and
    /// attaches again: the first socket closes when it opens, the second
    /// takes the input, and the first one's end leaves the second alone.
    #[test]
    fn a_detach_while_the_socket_opens_closes_it_and_spares_the_next() {
        let a = Attached::default();
        a.claim(k(), 1);
        a.release(&k(), 1);
        a.claim(k(), 2);

        let (tx1, mut rx1) = mpsc::unbounded_channel();
        assert!(!a.open(&k(), 1, tx1));
        assert!(rx1
            .try_recv()
            .is_err_and(|e| e == mpsc::error::TryRecvError::Disconnected));

        let (tx2, mut rx2) = mpsc::unbounded_channel();
        assert!(a.open(&k(), 2, tx2));
        a.release(&k(), 1);
        a.input(&k()).unwrap().send("click".into()).unwrap();
        assert_eq!(rx2.try_recv().unwrap(), "click");
    }

    /// A newer attach replaces an open one, which closes its socket.
    #[test]
    fn a_newer_attach_closes_the_one_before() {
        let a = Attached::default();
        a.claim(k(), 1);
        let (tx1, mut rx1) = mpsc::unbounded_channel::<String>();
        assert!(a.open(&k(), 1, tx1));
        a.claim(k(), 2);
        assert!(rx1
            .try_recv()
            .is_err_and(|e| e == mpsc::error::TryRecvError::Disconnected));
        assert!(a.input(&k()).is_none());
    }

    /// A socket that ends lets go of its key, so sends fail instead of
    /// reaching a dead socket.
    #[test]
    fn an_ended_socket_lets_go() {
        let a = Attached::default();
        a.claim(k(), 1);
        let (tx, _rx) = mpsc::unbounded_channel::<String>();
        assert!(a.open(&k(), 1, tx));
        a.release(&k(), 1);
        assert!(a.input(&k()).is_none());
    }
}
