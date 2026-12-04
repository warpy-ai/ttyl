//! `ttyl-artifact://<id>/<n>?nonce=<hex>`: a mate's page or diagram for the
//! artifact tab's `<iframe sandbox="allow-scripts">` (docs/ARTIFACTS.md,
//! "isolated frame"), built by `ttyl_api::frame` as ttyld's `preview` builds
//! it. The answer carries [`CSP`], so the page runs on an opaque origin
//! with no network and no route to the app; the app's own CSP allows frames
//! from this scheme only, which keeps the frame from navigating anywhere else.
//!
//! The tab asks for each frame URL ([`artifact_frame_url`]), and each URL's
//! nonce is served once. A frame that navigates itself, to another artifact
//! or back to its own URL, gets an empty 404, and `on_navigation` refuses it
//! first ([`may_navigate`]). So no page ever runs in a frame the tab gave
//! another load's grants to (docs/ARTIFACTS-PHASE-3.md, "The spike", Mac).

use std::collections::HashMap;
use std::io::Read;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use tauri::http::{header, Request, Response, StatusCode};
use tauri::{Manager, Runtime, UriSchemeContext, UriSchemeResponder};
use ttyl_api::api::{ArtifactKind, ArtifactView};
use ttyl_api::frame::{diagram, html_escape, page, CSP};

use crate::daemon::{self, Daemon};

pub const SCHEME: &str = "ttyl-artifact";

/// How long a frame URL waits for its one load.
const UNUSED_FOR: Duration = Duration::from_secs(60);

/// The frame URLs' nonces not yet served, with when each was made.
#[derive(Default)]
pub struct Nonces(Mutex<HashMap<String, Instant>>);

impl Nonces {
    fn issue(&self, now: Instant) -> String {
        let mut bytes = [0u8; 16];
        std::fs::File::open("/dev/urandom")
            .and_then(|mut f| f.read_exact(&mut bytes))
            .expect("reading /dev/urandom");
        let nonce: String = bytes.iter().map(|b| format!("{b:02x}")).collect();
        let mut all = self.0.lock().unwrap_or_else(|e| e.into_inner());
        all.retain(|_, made| now.duration_since(*made) < UNUSED_FOR);
        all.insert(nonce.clone(), now);
        nonce
    }

    /// Whether `nonce` was made and not yet served.
    fn fresh(&self, nonce: &str, now: Instant) -> bool {
        let all = self.0.lock().unwrap_or_else(|e| e.into_inner());
        all.get(nonce)
            .is_some_and(|made| now.duration_since(*made) < UNUSED_FOR)
    }

    /// Serves `nonce`: true the one time it is fresh.
    fn spend(&self, nonce: &str, now: Instant) -> bool {
        let mut all = self.0.lock().unwrap_or_else(|e| e.into_inner());
        all.remove(nonce)
            .is_some_and(|made| now.duration_since(made) < UNUSED_FOR)
    }
}

/// The URL the tab's frame loads for version `version` of artifact `id`,
/// good for one load.
#[tauri::command]
pub fn artifact_frame_url(
    nonces: tauri::State<'_, Arc<Nonces>>,
    id: String,
    version: u32,
) -> Result<String, String> {
    frame_url(&nonces, &id, version, Instant::now())
}

fn frame_url(nonces: &Nonces, id: &str, version: u32, now: Instant) -> Result<String, String> {
    if !valid_id(id) {
        return Err("bad artifact id".into());
    }
    Ok(format!(
        "{SCHEME}://{id}/{version}?nonce={}",
        nonces.issue(now)
    ))
}

/// What an artifact id looks like (`a_…`).
pub fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
}

/// The window's `on_navigation`: an artifact URL loads only with a fresh
/// nonce; anything else is the app's own business.
pub fn may_navigate(nonces: &Nonces, url: &tauri::Url) -> bool {
    url.scheme() != SCHEME || nonce(url.query()).is_some_and(|n| nonces.fresh(n, Instant::now()))
}

fn nonce(query: Option<&str>) -> Option<&str> {
    query?.split('&').find_map(|kv| kv.strip_prefix("nonce="))
}

pub fn handle<R: Runtime>(
    ctx: UriSchemeContext<'_, R>,
    req: Request<Vec<u8>>,
    responder: UriSchemeResponder,
) {
    let app = ctx.app_handle().clone();
    let uri = req.uri().clone();
    let spent = app
        .try_state::<Arc<Nonces>>()
        .is_some_and(|n| nonce(uri.query()).is_some_and(|x| n.spend(x, Instant::now())));
    if !spent {
        responder.respond(refused());
        return;
    }
    tauri::async_runtime::spawn(async move {
        let answer = match (parse(&uri), app.try_state::<Arc<Daemon>>()) {
            (Some((id, n)), Some(daemon)) => serve(&daemon, &id, n).await,
            _ => Err("not an artifact".into()),
        };
        let (status, body) = match answer {
            Ok(html) => (StatusCode::OK, html),
            Err(why) => (StatusCode::NOT_FOUND, html_escape(&why).into_bytes()),
        };
        responder.respond(answer_with(status, body));
    });
}

fn answer_with(status: StatusCode, body: Vec<u8>) -> Response<Vec<u8>> {
    Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, "text/html; charset=utf-8")
        .header(header::CONTENT_SECURITY_POLICY, CSP)
        // A cached copy would load without spending a nonce.
        .header(header::CACHE_CONTROL, "no-store")
        .body(body)
        .unwrap()
}

/// What a URL without a fresh nonce gets: nothing to run.
fn refused() -> Response<Vec<u8>> {
    answer_with(StatusCode::NOT_FOUND, Vec::new())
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

    fn url(s: &str) -> tauri::Url {
        s.parse().unwrap()
    }

    #[test]
    fn only_an_id_and_a_version_are_an_artifact() {
        let p = |s: &str| parse(&s.parse().unwrap());
        assert_eq!(p("ttyl-artifact://a_1/3"), Some(("a_1".into(), 3)));
        assert_eq!(p("ttyl-artifact://a_1/3?x=1"), Some(("a_1".into(), 3)));
        assert_eq!(p("ttyl-artifact://a_1/"), None);
        assert_eq!(p("ttyl-artifact://a_1/x"), None);
        assert_eq!(p("ttyl-artifact://a_1/3/4"), None);
    }

    #[test]
    fn each_frame_url_is_new_and_names_its_artifact() {
        let nonces = Nonces::default();
        let now = Instant::now();
        let a = frame_url(&nonces, "a_1", 3, now).unwrap();
        let b = frame_url(&nonces, "a_1", 3, now).unwrap();
        assert_ne!(a, b);
        assert!(a.starts_with("ttyl-artifact://a_1/3?nonce="));
        let n = nonce(url(&a).query()).unwrap().to_owned();
        assert_eq!(n.len(), 32);
        assert!(n.chars().all(|c| c.is_ascii_hexdigit()));
        assert_eq!(parse(&a.parse().unwrap()), Some(("a_1".into(), 3)));
        for bad in ["", "a/1", "a_1?x", "../a", "a 1"] {
            assert!(frame_url(&nonces, bad, 1, now).is_err(), "{bad}");
        }
    }

    #[test]
    fn a_nonce_is_served_once() {
        let nonces = Nonces::default();
        let now = Instant::now();
        let n = nonce(url(&frame_url(&nonces, "a_1", 1, now).unwrap()).query())
            .unwrap()
            .to_owned();
        assert!(nonces.fresh(&n, now));
        assert!(nonces.spend(&n, now));
        assert!(!nonces.fresh(&n, now));
        assert!(!nonces.spend(&n, now));
        assert!(!nonces.spend("0123456789abcdef0123456789abcdef", now));
        assert!(!nonces.spend("", now));
    }

    #[test]
    fn a_nonce_not_served_within_a_minute_is_dropped() {
        let nonces = Nonces::default();
        let then = Instant::now();
        let made = frame_url(&nonces, "a_1", 1, then).unwrap();
        let n = nonce(url(&made).query()).unwrap().to_owned();
        let later = then + UNUSED_FOR;
        assert!(!nonces.fresh(&n, later));
        assert!(!nonces.spend(&n, later));
        // Making another one clears it out.
        frame_url(&nonces, "a_1", 1, later).unwrap();
        assert_eq!(nonces.0.lock().unwrap().len(), 1);
    }

    #[test]
    fn a_frame_may_navigate_only_to_its_fresh_url() {
        let nonces = Nonces::default();
        let fresh = frame_url(&nonces, "a_1", 2, Instant::now()).unwrap();
        assert!(may_navigate(&nonces, &url(&fresh)));
        let n = nonce(url(&fresh).query()).unwrap().to_owned();
        assert!(nonces.spend(&n, Instant::now()));
        // A reload, or going back to its own URL.
        assert!(!may_navigate(&nonces, &url(&fresh)));
        // Another artifact, with no nonce or a made-up one.
        assert!(!may_navigate(&nonces, &url("ttyl-artifact://a_2/1")));
        assert!(!may_navigate(
            &nonces,
            &url("ttyl-artifact://a_2/1?nonce=0123456789abcdef0123456789abcdef")
        ));
        // The app's own pages are not the frame's to decide.
        assert!(may_navigate(&nonces, &url("tauri://localhost/index.html")));
        assert!(may_navigate(&nonces, &url("http://localhost:1420/")));
    }

    #[test]
    fn a_spent_url_gets_an_empty_sealed_404() {
        let r = refused();
        assert_eq!(r.status(), StatusCode::NOT_FOUND);
        assert!(r.body().is_empty());
        assert_eq!(r.headers()[header::CONTENT_SECURITY_POLICY], CSP);
        assert_eq!(r.headers()[header::CACHE_CONTROL], "no-store");
    }

    #[test]
    fn tauri_conf_locks_frame_src_and_connect_src() {
        let conf: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        let csp = conf["app"]["security"]["csp"].as_str().unwrap();
        let directives: HashMap<&str, &str> = csp
            .split(';')
            .filter_map(|part| {
                let trimmed = part.trim();
                let (k, v) = trimmed.split_once(' ')?;
                Some((k.trim(), v.trim()))
            })
            .collect();
        assert_eq!(
            directives.get("frame-src").copied(),
            Some("ttyl-artifact:"),
            "main window CSP must lock frame-src to ttyl-artifact: only"
        );
        assert_eq!(
            directives.get("connect-src").copied(),
            Some("ipc: http://ipc.localhost"),
            "main window CSP must keep connect-src local to Tauri IPC"
        );
    }
}
