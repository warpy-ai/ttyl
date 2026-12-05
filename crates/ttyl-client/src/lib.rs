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
use ttyl_api::api::{ErrorBody, StreamEvent};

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
        let stream = local::connect(&self.socket).await?;
        let (ws, _) = tokio_tungstenite::client_async("ws://ttyld/v1/stream", stream).await?;
        Ok(Box::pin(ws.filter_map(|msg| async move {
            match msg {
                Ok(tokio_tungstenite::tungstenite::Message::Text(t)) => {
                    Some(serde_json::from_str(&t).map_err(Into::into))
                }
                Ok(_) => None,
                Err(e) => Some(Err(e.into())),
            }
        })))
    }
}
