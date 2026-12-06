//! The browser panel in the app: a window attaches to a workspace's shared
//! browser view in ttyld (`/v1/workspaces/{n}/browser`), gets its page
//! messages and JPEG frames as `ttyl://browser` events, and sends the
//! person's input back through the same socket. The page itself runs in
//! ttyld's headless Chromium, never in the app's frame.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use futures_util::{SinkExt, StreamExt};
use serde::Serialize;
use tauri::{AppHandle, Emitter, WebviewWindow};
use tokio::sync::mpsc;
use ttyl_client::WsMessage;

use crate::daemon::Daemon;

/// (window label, workspace) → where that window's input goes.
type Senders = HashMap<(String, u32), mpsc::UnboundedSender<String>>;

#[derive(Default)]
pub struct Attached {
    all: Mutex<Senders>,
}

#[derive(Clone, Serialize)]
struct Msg {
    ws: u32,
    /// One JSON message from ttyld, as it sent it.
    data: String,
    /// The socket closed: ttyld went away.
    closed: bool,
}

fn key(window: &WebviewWindow, ws: u32) -> (String, u32) {
    (window.label().to_owned(), ws)
}

/// Attaches `window` to workspace `ws`'s browser: the page it shows first,
/// then each change and frame.
#[tauri::command]
pub async fn browser_attach(
    app: AppHandle,
    window: WebviewWindow,
    daemon: tauri::State<'_, Arc<Daemon>>,
    attached: tauri::State<'_, Attached>,
    ws: u32,
) -> Result<(), String> {
    let socket = daemon
        .client
        .ws(&format!("/v1/workspaces/{ws}/browser"))
        .await
        .map_err(|e| e.to_string())?;
    let (mut sink, mut stream) = socket.split();
    let (tx, mut rx) = mpsc::unbounded_channel::<String>();
    attached.all.lock().unwrap().insert(key(&window, ws), tx);

    tauri::async_runtime::spawn(async move {
        while let Some(text) = rx.recv().await {
            if sink.send(WsMessage::Text(text.into())).await.is_err() {
                break;
            }
        }
        let _ = sink.close().await;
    });

    let label = window.label().to_owned();
    tauri::async_runtime::spawn(async move {
        while let Some(msg) = stream.next().await {
            let data = match msg {
                Ok(WsMessage::Text(t)) => t.as_str().to_owned(),
                Ok(WsMessage::Close(_)) | Err(_) => break,
                Ok(_) => continue,
            };
            let m = Msg {
                ws,
                data,
                closed: false,
            };
            if app.emit_to(label.as_str(), "ttyl://browser", m).is_err() {
                break;
            }
        }
        let _ = app.emit_to(
            label.as_str(),
            "ttyl://browser",
            Msg {
                ws,
                data: String::new(),
                closed: true,
            },
        );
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
    let all = attached.all.lock().unwrap();
    let tx = all.get(&key(&window, ws)).ok_or("not attached")?;
    tx.send(msg).map_err(|_| "browser view closed".to_string())
}

/// Drops this window's attachment; the browser keeps running in ttyld.
#[tauri::command]
pub fn browser_detach(window: WebviewWindow, attached: tauri::State<'_, Attached>, ws: u32) {
    attached.all.lock().unwrap().remove(&key(&window, ws));
}
