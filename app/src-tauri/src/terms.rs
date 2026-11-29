//! Session terminals in the app: a window attaches to a ttyld terminal's io
//! WebSocket, gets the bytes as `ttyl://term` events (base64), and writes
//! keystrokes back through the same socket. One attachment per window and
//! terminal; attaching again replaces it, so a reload starts clean.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use base64::Engine;
use futures_util::{SinkExt, StreamExt};
use serde::Serialize;
use tauri::{AppHandle, Emitter, WebviewWindow};
use tokio::sync::mpsc;
use ttyl_client::WsMessage;

use crate::daemon::Daemon;

/// (window label, terminal id) → where that window's keystrokes go.
type Writers = HashMap<(String, String), mpsc::UnboundedSender<Vec<u8>>>;

#[derive(Default)]
pub struct Attached {
    all: Mutex<Writers>,
}

#[derive(Clone, Serialize)]
struct Chunk<'a> {
    id: &'a str,
    /// Base64 of the raw terminal bytes.
    data: String,
    /// The socket closed: the terminal ended or ttyld went away.
    closed: bool,
}

fn key(window: &WebviewWindow, id: &str) -> (String, String) {
    (window.label().to_owned(), id.to_owned())
}

fn valid(id: &str) -> Result<(), String> {
    if id.is_empty()
        || !id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return Err("bad terminal id".into());
    }
    Ok(())
}

/// Attaches `window` to terminal `id`: its scrollback arrives first, then
/// live output.
#[tauri::command]
pub async fn term_attach(
    app: AppHandle,
    window: WebviewWindow,
    daemon: tauri::State<'_, Arc<Daemon>>,
    attached: tauri::State<'_, Attached>,
    id: String,
) -> Result<(), String> {
    valid(&id)?;
    let ws = daemon
        .client
        .ws(&format!("/v1/terms/{id}/io"))
        .await
        .map_err(|e| e.to_string())?;
    let (mut sink, mut stream) = ws.split();
    let (tx, mut rx) = mpsc::unbounded_channel::<Vec<u8>>();
    attached.all.lock().unwrap().insert(key(&window, &id), tx);

    tauri::async_runtime::spawn(async move {
        while let Some(bytes) = rx.recv().await {
            if sink.send(WsMessage::Binary(bytes.into())).await.is_err() {
                break;
            }
        }
        let _ = sink.close().await;
    });

    let label = window.label().to_owned();
    tauri::async_runtime::spawn(async move {
        let b64 = base64::engine::general_purpose::STANDARD;
        while let Some(msg) = stream.next().await {
            let bytes = match msg {
                Ok(WsMessage::Binary(b)) => b.to_vec(),
                Ok(WsMessage::Text(t)) => t.as_str().as_bytes().to_vec(),
                Ok(WsMessage::Close(_)) | Err(_) => break,
                Ok(_) => continue,
            };
            let chunk = Chunk {
                id: &id,
                data: b64.encode(bytes),
                closed: false,
            };
            if app.emit_to(label.as_str(), "ttyl://term", chunk).is_err() {
                break;
            }
        }
        let _ = app.emit_to(
            label.as_str(),
            "ttyl://term",
            Chunk {
                id: &id,
                data: String::new(),
                closed: true,
            },
        );
    });
    Ok(())
}

/// Sends keystrokes (or pasted text) to a terminal this window attached to.
#[tauri::command]
pub fn term_write(
    window: WebviewWindow,
    attached: tauri::State<'_, Attached>,
    id: String,
    data: String,
) -> Result<(), String> {
    let all = attached.all.lock().unwrap();
    let tx = all.get(&key(&window, &id)).ok_or("not attached")?;
    tx.send(data.into_bytes())
        .map_err(|_| "terminal closed".to_string())
}

/// Drops this window's attachment; the terminal keeps running in ttyld.
#[tauri::command]
pub fn term_detach(window: WebviewWindow, attached: tauri::State<'_, Attached>, id: String) {
    attached.all.lock().unwrap().remove(&key(&window, &id));
}
