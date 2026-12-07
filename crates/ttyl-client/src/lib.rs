//! A small client for ttyld's local API (a Unix socket, or a named pipe on
//! Windows; see [`local`]), used by the `ttyl` CLI and the desktop app's
//! Tauri shell.

pub mod local;

pub use hyper::Method;
pub use tokio_tungstenite::tungstenite::Message as WsMessage;

use std::path::{Path, PathBuf};

use anyhow::{anyhow, Context};
use futures_util::StreamExt;
use http_body_util::{BodyExt, Full};
use hyper::body::Bytes;
use hyper::Request;
use hyper_util::rt::TokioIo;
use serde::de::DeserializeOwned;
use serde::Serialize;
use ttyl_api::api::{ErrorBody, StreamEvent, StreamFrame};

use crate::local::LocalStream;

#[derive(Debug, Clone)]
pub struct Client {
    socket: PathBuf,
}

impl Client {
    pub fn new(socket: impl AsRef<Path>) -> Self {
        Self {
            socket: socket.as_ref().to_path_buf(),
        }
    }

    async fn connect(&self) -> anyhow::Result<LocalStream> {
        local::connect(&self.socket).await.with_context(|| {
            format!(
                "can't reach ttyld at {}; is it running?",
                self.socket.display()
            )
        })
    }

    pub async fn request<T: DeserializeOwned>(
        &self,
        method: Method,
        path: &str,
        body: Option<&impl Serialize>,
    ) -> anyhow::Result<T> {
        let bytes = self.raw(method, path, body).await?;
        let bytes = if bytes.is_empty() {
            &b"null"[..]
        } else {
            &bytes[..]
        };
        serde_json::from_slice(bytes).with_context(|| format!("unexpected answer from {path}"))
    }

    pub async fn raw(
        &self,
        method: Method,
        path: &str,
        body: Option<&impl Serialize>,
    ) -> anyhow::Result<Bytes> {
        let stream = self.connect().await?;
        let (mut sender, conn) =
            hyper::client::conn::http1::handshake(TokioIo::new(stream)).await?;
        tokio::spawn(conn);
        let body = match body {
            Some(b) => Full::new(Bytes::from(serde_json::to_vec(b)?)),
            None => Full::new(Bytes::new()),
        };
        let req = Request::builder()
            .method(method)
            .uri(path)
            .header("host", "ttyld")
            .header("content-type", "application/json")
            .body(body)?;
        let res = sender.send_request(req).await?;
        let status = res.status();
        let bytes = res.into_body().collect().await?.to_bytes();
        if !status.is_success() {
            let msg = serde_json::from_slice::<ErrorBody>(&bytes)
                .map(|e| e.error)
                .unwrap_or_else(|_| String::from_utf8_lossy(&bytes).into_owned());
            return Err(anyhow!("{msg}"));
        }
        Ok(bytes)
    }

    pub async fn get<T: DeserializeOwned>(&self, path: &str) -> anyhow::Result<T> {
        self.request(Method::GET, path, None::<&()>).await
    }

    pub async fn post<T: DeserializeOwned>(
        &self,
        path: &str,
        body: &impl Serialize,
    ) -> anyhow::Result<T> {
        self.request(Method::POST, path, Some(body)).await
    }

    /// Opens a WebSocket on ttyld's socket, e.g. a session terminal's
    /// `/v1/terms/{id}/io`.
    pub async fn ws(
        &self,
        path: &str,
    ) -> anyhow::Result<tokio_tungstenite::WebSocketStream<LocalStream>> {
        let stream = self.connect().await?;
        let (ws, _) = tokio_tungstenite::client_async(format!("ws://ttyld{path}"), stream).await?;
        Ok(ws)
    }

    /// Opens `/v1/stream` and yields events until the socket closes.
    pub async fn stream(
        &self,
    ) -> anyhow::Result<futures_util::stream::BoxStream<'static, anyhow::Result<StreamEvent>>> {
        let frames = self.stream_from(&StreamCursor::default()).await?;
        Ok(Box::pin(
            frames.map(|f| f.map(|f| f.event).map_err(anyhow::Error::from)),
        ))
    }

    /// Opens `/v1/stream` where `cursor` left off: ttyld replays the
    /// events missed since, or sends a fresh snapshot when it can't.
    /// A frame that doesn't parse (say, an event from a newer ttyld)
    /// comes out as [`StreamError::Malformed`] and the stream goes on;
    /// [`StreamError::Socket`] means it's over.
    pub async fn stream_from(
        &self,
        cursor: &StreamCursor,
    ) -> anyhow::Result<futures_util::stream::BoxStream<'static, Result<StreamFrame, StreamError>>>
    {
        let stream = local::connect(&self.socket).await?;
        let url = format!("ws://ttyld/v1/stream{}", cursor.query());
        let (ws, _) = tokio_tungstenite::client_async(url, stream).await?;
        Ok(Box::pin(ws.filter_map(|msg| async move {
            match msg {
                Ok(WsMessage::Text(t)) => Some(parse_frame(&t)),
                Ok(_) => None,
                Err(e) => Some(Err(StreamError::Socket(e))),
            }
        })))
    }
}

/// One `/v1/stream` text frame. Numbered events carry `seq` beside the
/// event; `hello` isn't numbered and has a `seq` of its own, which the
/// flattened [`StreamFrame`] would take, so it parses as a bare event.
fn parse_frame(text: &str) -> Result<StreamFrame, StreamError> {
    serde_json::from_str::<StreamFrame>(text).or_else(|_| {
        serde_json::from_str::<StreamEvent>(text)
            .map(|event| StreamFrame { seq: None, event })
            .map_err(|error| StreamError::Malformed {
                error,
                frame: text.chars().take(200).collect(),
            })
    })
}

/// Why `/v1/stream` yielded no event.
#[derive(Debug, thiserror::Error)]
pub enum StreamError {
    /// One frame didn't parse; skip it, the rest still comes.
    #[error("unreadable stream frame ({error}): {frame}")]
    Malformed {
        error: serde_json::Error,
        /// The start of the frame, for the log.
        frame: String,
    },
    /// The socket failed; the stream is over.
    #[error("stream socket: {0}")]
    Socket(#[from] tokio_tungstenite::tungstenite::Error),
}

/// Where a reconnecting stream client picks up: the `epoch` and last
/// `seq` it has fully seen. Feed it every frame with [`StreamCursor::see`].
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct StreamCursor {
    /// What to resume from; `None` until a snapshot or a resume lands.
    at: Option<(String, u64)>,
    /// The last hello's `(epoch, seq)`, which its snapshot covers.
    hello: Option<(String, u64)>,
}

impl StreamCursor {
    /// The `?epoch=&since=` to connect with, or nothing for a fresh start.
    pub fn query(&self) -> String {
        match &self.at {
            Some((epoch, since)) => format!("?epoch={epoch}&since={since}"),
            None => String::new(),
        }
    }

    pub fn see(&mut self, frame: &StreamFrame) {
        match &frame.event {
            StreamEvent::Hello { epoch, seq, .. } => {
                // Another epoch: ttyld restarted, nothing to resume until
                // its snapshot arrives. The same epoch: the missed events
                // follow (or a snapshot, if they're gone).
                if self.at.as_ref().is_some_and(|(e, _)| e != epoch) {
                    self.at = None;
                }
                self.hello = Some((epoch.clone(), *seq));
            }
            StreamEvent::Snapshot { .. } => {
                if let Some(h) = self.hello.take() {
                    self.at = Some(h);
                }
            }
            _ => {
                if let (Some(seq), Some((_, at))) = (frame.seq, self.at.as_mut()) {
                    *at = (*at).max(seq);
                }
            }
        }
    }
}

#[cfg(test)]
mod tests;
