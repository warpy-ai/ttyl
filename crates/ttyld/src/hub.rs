//! The channel hub: a WebSocket on 127.0.0.1 that every running
//! `ttyl-channel` connects to. A channel must authenticate with its
//! mate's id and secret in the first frame.

use std::sync::Arc;
use std::time::Duration;

use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::State;
use axum::response::Response;
use axum::routing::get;
use axum::Router;
use futures_util::{SinkExt, StreamExt};
use tokio::sync::mpsc;
use ttyl_api::channel::{ChannelFrame, DaemonFrame, PROTOCOL_VERSION};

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
        mate_id,
        secret,
        version,
        session,
    }) = serde_json::from_str::<ChannelFrame>(&text)
    else {
        return;
    };
    if version != PROTOCOL_VERSION {
        tracing::warn!(%mate_id, version, "channel speaks another protocol version");
        return;
    }

    let (tx, mut rx) = mpsc::unbounded_channel::<DaemonFrame>();
    // A lane's worker (core/lanes.rs) is its own connection: its frames
    // aren't routed yet, so it is only kept while it is connected.
    if let Some(session) = session {
        let Some(conn) = core.channel_lane_hello(&mate_id, &session, &secret, tx.clone()) else {
            tracing::warn!(%mate_id, %session, "lane failed authentication");
            return;
        };
        tracing::info!(%mate_id, %session, conn, "lane connected");
        let writer = tokio::spawn(async move {
            while let Some(frame) = rx.recv().await {
                let text = serde_json::to_string(&frame).expect("frames serialize");
                if sink.send(Message::Text(text.into())).await.is_err() {
                    break;
                }
            }
        });
        while let Some(Ok(msg)) = stream.next().await {
            if matches!(msg, Message::Close(_)) {
                break;
            }
        }
        writer.abort();
        core.channel_lane_closed(&mate_id, &session, conn);
        tracing::info!(%mate_id, %session, conn, "lane disconnected");
        return;
    }
    let Some(conn) = core.channel_hello(&mate_id, &secret, tx.clone()) else {
        tracing::warn!(%mate_id, "channel failed authentication");
        return;
    };
    tracing::info!(%mate_id, conn, "channel connected");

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
            // Branching fetches every repository: off the async threads.
            Ok(ChannelFrame::StartBranch { req, name }) => {
                let (core, tx, mate_id) = (core.clone(), tx.clone(), mate_id.clone());
                tokio::task::spawn_blocking(move || {
                    let _ = tx.send(core.on_start_branch(&mate_id, conn, req, &name));
                });
            }
            // A preview runs a renderer for a second or two: off the reader.
            Ok(ChannelFrame::Preview {
                req,
                name,
                data_b64,
                theme,
            }) => {
                let (core, tx, mate_id) = (core.clone(), tx.clone(), mate_id.clone());
                tokio::spawn(async move {
                    let answer = core
                        .on_preview(&mate_id, conn, req, &name, &data_b64, theme)
                        .await;
                    if let Some(answer) = answer {
                        let _ = tx.send(answer);
                    }
                });
            }
            // A browser call waits on pages loading: off the reader.
            Ok(ChannelFrame::Browser { req, call }) => {
                let (core, tx, mate_id) = (core.clone(), tx.clone(), mate_id.clone());
                tokio::spawn(async move {
                    if let Some(answer) = core.on_browser(&mate_id, conn, req, call).await {
                        let _ = tx.send(answer);
                    }
                });
            }
            // A handoff may run edge guards (`gh`, a command: up to a minute
            // or two): off the reader, on a blocking thread.
            Ok(frame @ ChannelFrame::Handoff { .. }) => {
                let (core, tx, mate_id) = (core.clone(), tx.clone(), mate_id.clone());
                tokio::task::spawn_blocking(move || {
                    if let Some(ack) = core.channel_frame(&mate_id, conn, frame) {
                        let _ = tx.send(ack);
                    }
                });
            }
            Ok(ChannelFrame::Call { req, call }) => {
                if let Some(answer) = core.on_call(&mate_id, conn, req, call) {
                    let _ = tx.send(answer);
                }
            }
            Ok(frame) => {
                if let Some(ack) = core.channel_frame(&mate_id, conn, frame) {
                    let _ = tx.send(ack);
                }
            }
            Err(e) => tracing::warn!(%mate_id, "bad frame from channel: {e}"),
        }
    }

    writer.abort();
    core.channel_closed(&mate_id, conn);
    tracing::info!(%mate_id, conn, "channel disconnected");
}
