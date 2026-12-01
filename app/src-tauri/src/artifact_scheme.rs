//! `ttyl-artifact://<id>/<n>`: a mate's page or diagram for the artifact
//! tab's `<iframe sandbox="allow-scripts">` (docs/ARTIFACTS.md, "isolated
//! frame"). The answer carries [`CSP`], so the page runs on an opaque origin
//! with no network and no route to the app; the app's own CSP allows frames
//! from this scheme only, which keeps the frame from navigating anywhere else.

use std::sync::Arc;

use tauri::http::{header, Request, Response, StatusCode};
use tauri::{Manager, Runtime, UriSchemeContext, UriSchemeResponder};
use ttyl_api::api::{ArtifactKind, ArtifactView};

use crate::daemon::{self, Daemon};

pub const SCHEME: &str = "ttyl-artifact";

/// Scripts and styles only from these hosts; nothing else leaves the page.
pub const CSP: &str = "default-src 'none'; \
script-src 'unsafe-inline' https://cdnjs.cloudflare.com https://cdn.jsdelivr.net https://unpkg.com; \
style-src 'unsafe-inline' https://cdnjs.cloudflare.com https://cdn.jsdelivr.net https://unpkg.com; \
font-src data: https://cdnjs.cloudflare.com https://cdn.jsdelivr.net https://unpkg.com; \
img-src data: blob:; connect-src 'none'; form-action 'none'; base-uri 'none'; \
frame-src 'none'; worker-src 'none'; sandbox allow-scripts";

/// Put at the top of every page: the app's colour tokens (`--bg`, `--text`,
/// the same names as the phone's, ios/TtylKit ArtifactFrame.swift), `data-theme`
/// following the system's light or dark, the height reporter the tab sizes
/// the frame by, and links that do nothing.
const PRELUDE: &str = include_str!("artifact_prelude.html");

const MERMAID: &str = "https://cdn.jsdelivr.net/npm/mermaid@10.9.1/dist/mermaid.min.js";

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

/// The page as written, with the prelude after its doctype (before it, the
/// page would fall back to quirks mode).
fn page(html: &[u8]) -> Vec<u8> {
    let start = html
        .iter()
        .position(|b| !b.is_ascii_whitespace())
        .unwrap_or(html.len());
    let doctype = html[start..]
        .get(..9)
        .is_some_and(|s| s.eq_ignore_ascii_case(b"<!doctype"));
    let at = match html[start..].iter().position(|&b| b == b'>') {
        Some(end) if doctype => start + end + 1,
        _ => 0,
    };
    [&html[..at], PRELUDE.as_bytes(), &html[at..]].concat()
}

/// A Mermaid file as a page that draws it, in the system's light or dark.
fn diagram(source: &str) -> String {
    format!(
        r#"<!doctype html>{PRELUDE}<style>
body {{ padding: 12px; }}
#diagram svg {{ display: block; max-width: 100%; height: auto; margin: 0 auto; }}
#error {{ margin: 0; color: var(--error); font: 12px/1.5 var(--mono); white-space: pre-wrap; }}
</style>
<div id="diagram"></div>
<pre id="error" hidden></pre>
<pre id="source" hidden>{source}</pre>
<script src="{MERMAID}"></script>
<script>
(async function () {{
  var source = document.getElementById('source').textContent
  var dark = matchMedia('(prefers-color-scheme: dark)')
  dark.addEventListener('change', function () {{ location.reload() }})
  try {{
    if (!window.mermaid) throw new Error('Mermaid did not load. Is the Mac offline?')
    mermaid.initialize({{ startOnLoad: false, securityLevel: 'strict', theme: dark.matches ? 'dark' : 'default' }})
    document.getElementById('diagram').innerHTML = (await mermaid.render('ttyl-diagram', source)).svg
  }} catch (e) {{
    var error = document.getElementById('error')
    error.textContent = (e && e.message ? e.message : String(e)) + '\n\n' + source
    error.hidden = false
  }}
}})()
</script>
"#,
        source = html_escape(source),
    )
}

fn html_escape(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn served(html: &str) -> String {
        String::from_utf8(page(html.as_bytes())).unwrap()
    }

    #[test]
    fn the_csp_is_the_one_the_spike_measured() {
        let cdn = "https://cdnjs.cloudflare.com https://cdn.jsdelivr.net https://unpkg.com";
        assert_eq!(
            CSP,
            format!(
                "default-src 'none'; script-src 'unsafe-inline' {cdn}; style-src 'unsafe-inline' {cdn}; \
                 font-src data: {cdn}; img-src data: blob:; connect-src 'none'; form-action 'none'; \
                 base-uri 'none'; frame-src 'none'; worker-src 'none'; sandbox allow-scripts"
            )
        );
        assert!(!CSP.contains("unsafe-eval"));
        assert!(!CSP.contains("allow-same-origin"));
    }

    #[test]
    fn the_prelude_follows_the_doctype() {
        let html = served("\n<!DOCTYPE html>\n<html><body>hi</body></html>");
        assert!(html.starts_with("\n<!DOCTYPE html>"));
        assert_eq!(html.find(PRELUDE), Some("\n<!DOCTYPE html>".len()));
        assert!(html.ends_with("\n<html><body>hi</body></html>"));
    }

    #[test]
    fn a_page_without_a_doctype_starts_with_the_prelude() {
        assert_eq!(served("<p>hi</p>"), format!("{PRELUDE}<p>hi</p>"));
        assert_eq!(served(""), PRELUDE);
    }

    #[test]
    fn the_prelude_sets_the_theme_reports_the_height_and_stops_links() {
        assert!(PRELUDE.contains("setAttribute('data-theme'"));
        assert!(PRELUDE.contains("prefers-color-scheme: dark"));
        assert!(PRELUDE.contains("--text:"));
        assert!(PRELUDE.contains("--surface:"));
        assert!(PRELUDE.contains("[data-theme='dark']"));
        assert!(PRELUDE.contains("parent.postMessage({ kind: 'height', height:"));
        assert!(PRELUDE.contains("preventDefault()"));
        // It listens to nothing the app could send.
        assert!(!PRELUDE.contains("'message'"));
    }

    #[test]
    fn a_diagram_cannot_close_its_source_and_run_a_script() {
        let html = diagram("graph TD\n  A --> B</pre><script>alert(1)</script>");
        assert!(html.contains("A --&gt; B&lt;/pre&gt;&lt;script&gt;alert(1)&lt;/script&gt;</pre>"));
        assert!(!html.contains("<script>alert(1)"));
        assert!(html.starts_with("<!doctype html>"));
        assert!(html.contains(MERMAID));
        assert!(MERMAID.contains("mermaid@10.9.1"));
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
}
