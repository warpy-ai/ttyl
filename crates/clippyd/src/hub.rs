//! The channel hub: a WebSocket on 127.0.0.1 that every running
//! `clippy-channel` connects to. A channel must authenticate with its
//! clippy's id and secret in the first frame.

use std::sync::Arc;
use std::time::Duration;

use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::State;
use axum::response::Response;
use axum::routing::get;
use axum::Router;
use clippy_api::channel::{ChannelFrame, DaemonFrame, PROTOCOL_VERSION};
use futures_util::{SinkExt, StreamExt};
use tokio::sync::mpsc;

use crate::core::Core;

pub fn router(core: Arc<Core>) -> Router {
    Router::new()
        .route("/channel", get(upgrade))
        .with_state(core)
}

/// Binds the hub on a random loopback port and returns its URL.
pub async fn serve(core: Arc<Core>, port: u16) -> anyhow::Result<String> {
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", port)).await?;
    let url = format!("ws://{}/channel", listener.local_addr()?);
    let app = router(core);
    tokio::spawn(async move {
        if let Err(e) = axum::serve(listener, app).await {
            tracing::error!("channel hub stopped: {e}");
        }
    });
    Ok(url)
}

async fn upgrade(ws: WebSocketUpgrade, State(core): State<Arc<Core>>) -> Response {
    ws.max_message_size(40 * 1024 * 1024)
        .on_upgrade(move |socket| handle(socket, core))
}

async fn handle(socket: WebSocket, core: Arc<Core>) {
    let (mut sink, mut stream) = socket.split();

    let hello = tokio::time::timeout(Duration::from_secs(5), stream.next()).await;
    let Ok(Some(Ok(Message::Text(text)))) = hello else {
        return;
    };
    let Ok(ChannelFrame::Hello {
        clippy_id,
        secret,
        version,
    }) = serde_json::from_str::<ChannelFrame>(&text)
    else {
        return;
    };
    if version != PROTOCOL_VERSION {
        tracing::warn!(%clippy_id, version, "channel speaks another protocol version");
        return;
    }

    let (tx, mut rx) = mpsc::unbounded_channel::<DaemonFrame>();
    let Some(conn) = core.channel_hello(&clippy_id, &secret, tx.clone()) else {
        tracing::warn!(%clippy_id, "channel failed authentication");
        return;
    };
    tracing::info!(%clippy_id, conn, "channel connected");

    let writer = tokio::spawn(async move {
        while let Some(frame) = rx.recv().await {
            let text = serde_json::to_string(&frame).expect("frames serialize");
            if sink.send(Message::Text(text.into())).await.is_err() {
                break;
            }
        }
    });

    while let Some(Ok(msg)) = stream.next().await {
        let text = match msg {
            Message::Text(t) => t,
            Message::Close(_) => break,
            _ => continue,
        };
        match serde_json::from_str::<ChannelFrame>(&text) {
            Ok(frame) => {
                if let Some(ack) = core.channel_frame(&clippy_id, conn, frame) {
                    let _ = tx.send(ack);
                }
            }
            Err(e) => tracing::warn!(%clippy_id, "bad frame from channel: {e}"),
        }
    }

    writer.abort();
    core.channel_closed(&clippy_id, conn);
    tracing::info!(%clippy_id, conn, "channel disconnected");
}
