//! `ttyl-artifact://<id>/<n>`: a mate's page or diagram for the artifact
//! tab's `<iframe sandbox="allow-scripts">` (docs/ARTIFACTS.md, "isolated
//! frame"), built by `ttyl_api::frame` as ttyld's `preview` builds it. The
//! answer carries [`CSP`], so the page runs on an opaque origin
//! with no network and no route to the app; the app's own CSP allows frames
//! from this scheme only, which keeps the frame from navigating anywhere else.

use std::sync::Arc;

use tauri::http::{header, Request, Response, StatusCode};
use tauri::{Manager, Runtime, UriSchemeContext, UriSchemeResponder};
use ttyl_api::api::{ArtifactKind, ArtifactView};
use ttyl_api::frame::{diagram, html_escape, page, CSP};

use crate::daemon::{self, Daemon};

pub const SCHEME: &str = "ttyl-artifact";

pub fn handle<R: Runtime>(
    ctx: UriSchemeContext<'_, R>,
    req: Request<Vec<u8>>,
    responder: UriSchemeResponder,
) {
    let app = ctx.app_handle().clone();
    let uri = req.uri().clone();
    tauri::async_runtime::spawn(async move {
        let answer = match (parse(&uri), app.try_state::<Arc<Daemon>>()) {
            (Some((id, n)), Some(daemon)) => serve(&daemon, &id, n).await,
            _ => Err("not an artifact".into()),
        };
        let (status, body) = match answer {
            Ok(html) => (StatusCode::OK, html),
            Err(why) => (StatusCode::NOT_FOUND, html_escape(&why).into_bytes()),
        };
        responder.respond(
            Response::builder()
                .status(status)
                .header(header::CONTENT_TYPE, "text/html; charset=utf-8")
                .header(header::CONTENT_SECURITY_POLICY, CSP)
                .body(body)
                .unwrap(),
        );
    });
}

/// The artifact id and version in `ttyl-artifact://<id>/<n>`.
fn parse(uri: &tauri::http::Uri) -> Option<(String, u32)> {
    let id = uri.host()?;
    let n = uri.path().strip_prefix('/')?.parse().ok()?;
    Some((id.to_owned(), n))
}

async fn serve(daemon: &Daemon, id: &str, n: u32) -> Result<Vec<u8>, String> {
    let path = format!("/v1/artifacts/{id}");
    let (view, bytes) = tokio::join!(
        daemon.client.get::<ArtifactView>(&path),
        daemon::artifact_raw(daemon, id, n)
    );
    let (view, bytes) = (view.map_err(|e| e.to_string())?, bytes?);
    match view.kind {
        ArtifactKind::Page => Ok(page(&bytes)),
        ArtifactKind::Diagram => Ok(diagram(&String::from_utf8_lossy(&bytes)).into_bytes()),
        _ => Err("only a page or a diagram shows in a frame".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_an_id_and_a_version_are_an_artifact() {
        let p = |s: &str| parse(&s.parse().unwrap());
        assert_eq!(p("ttyl-artifact://a_1/3"), Some(("a_1".into(), 3)));
        assert_eq!(p("ttyl-artifact://a_1/3?x=1"), Some(("a_1".into(), 3)));
        assert_eq!(p("ttyl-artifact://a_1/"), None);
        assert_eq!(p("ttyl-artifact://a_1/x"), None);
        assert_eq!(p("ttyl-artifact://a_1/3/4"), None);
    }
}
