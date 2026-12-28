//! A mate's `preview`: its page or diagram rendered off-screen as the Mac's
//! frame shows it, with the console (docs/ARTIFACTS.md, "Preview"). ttyld
//! builds the frame's document itself ([`ttyl_api::frame`], the same bytes
//! and CSP the app serves) and runs the `ttyl-preview` Swift helper once per
//! preview (crates/ttyl-preview), so it works with the app closed.

use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::{Duration, Instant};

use serde::Deserialize;
use tokio::io::AsyncWriteExt;
use ttyl_api::api::{PreviewAnswer, Rendered, Theme};
use ttyl_api::frame;

/// The width the Mac's artifact tab gives a page, about.
pub const WIDTH: u32 = 800;
/// The tallest PNG a preview returns, in CSS pixels; a taller page is clipped.
pub const MAX_HEIGHT: u32 = 2400;
/// The helper gives WebKit up to 5 s to start a page, the page 2.5 s to
/// settle and a diagnosing second load 1.5 s more; past this it is stuck and
/// is killed.
const TIMEOUT: Duration = Duration::from_secs(15);

/// What the frame would show for a file of this name.
enum Shown {
    Page,
    Diagram,
}

fn shown(name: &str) -> Result<Shown, String> {
    let ext = Path::new(name)
        .extension()
        .and_then(|e| e.to_str())
        .map(str::to_ascii_lowercase);
    match ext.as_deref() {
        Some("html" | "htm") => Ok(Shown::Page),
        Some("mmd" | "mermaid") => Ok(Shown::Diagram),
        _ => Err(format!(
            "preview shows a .html page or a .mmd diagram, not `{name}`"
        )),
    }
}

/// The helper: `TTYL_PREVIEW_BIN`, else `ttyl-preview` beside this ttyld
/// (the app's Contents/MacOS), or why there is none.
pub fn helper() -> Result<PathBuf, String> {
    if !cfg!(target_os = "macos") {
        return Err("preview renders with the Mac's WebKit; this ttyld is not on a Mac".into());
    }
    let bin = match std::env::var_os("TTYL_PREVIEW_BIN") {
        Some(p) => PathBuf::from(p),
        None => std::env::current_exe()
            .map_err(|e| e.to_string())?
            .with_file_name("ttyl-preview"),
    };
    if bin.is_file() {
        Ok(bin)
    } else {
        Err(format!("no preview helper at {}", bin.display()))
    }
}

/// What the helper prints: the render, or why it couldn't.
#[derive(Deserialize)]
#[serde(untagged)]
enum HelperAnswer {
    Rendered(Rendered),
    Failed { error: String },
}

/// Renders `bytes`, a file named `name`, with the helper at `bin` (see
/// [`helper`]; its error is the `unavailable` answer). Errors are a file
/// preview can't show, or a helper that failed.
pub async fn render(
    bin: Result<PathBuf, String>,
    name: &str,
    bytes: &[u8],
    theme: Theme,
) -> Result<PreviewAnswer, String> {
    render_at(bin, name, bytes, theme, WIDTH).await
}

/// [`render`] in a frame `width` px wide.
pub async fn render_at(
    bin: Result<PathBuf, String>,
    name: &str,
    bytes: &[u8],
    theme: Theme,
    width: u32,
) -> Result<PreviewAnswer, String> {
    let shown = shown(name)?;
    let bin = match bin {
        Ok(bin) => bin,
        Err(unavailable) => return Ok(PreviewAnswer::Unavailable { unavailable }),
    };
    let started = Instant::now();
    let document = match shown {
        Shown::Page => String::from_utf8_lossy(&frame::page(bytes)).into_owned(),
        Shown::Diagram => frame::diagram(&String::from_utf8_lossy(bytes)),
    };
    let request = serde_json::json!({
        "document": document,
        "csp": frame::CSP,
        "width": width,
        "theme": theme,
        "max_height": MAX_HEIGHT,
        // A diagram draws after it loads; wait for its `ttyl-drawn`.
        "wait_drawn": matches!(shown, Shown::Diagram),
    });
    let mut child = tokio::process::Command::new(&bin)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .map_err(|e| format!("can't start {}: {e}", bin.display()))?;
    let mut stdin = child.stdin.take().expect("piped");
    stdin
        .write_all(&serde_json::to_vec(&request).expect("serializes"))
        .await
        .map_err(|e| format!("preview helper: {e}"))?;
    drop(stdin);
    let out = tokio::time::timeout(TIMEOUT, child.wait_with_output())
        .await
        .map_err(|_| format!("the preview helper took over {} s", TIMEOUT.as_secs()))?
        .map_err(|e| format!("preview helper: {e}"))?;
    let mut rendered = match serde_json::from_slice::<HelperAnswer>(&out.stdout) {
        Ok(HelperAnswer::Rendered(r)) => r,
        Ok(HelperAnswer::Failed { error }) => return Err(format!("preview failed: {error}")),
        Err(e) => {
            return Err(format!(
                "the preview helper exited with {} and an answer that didn't parse: {e}",
                out.status
            ))
        }
    };
    for e in &mut rendered.console {
        // Lines are the served document's: past the prelude for a page, and
        // meaningless for a diagram, whose page ttyl wrote.
        e.line = match shown {
            Shown::Page => e
                .line
                .filter(|&l| l > frame::PRELUDE_LINES)
                .map(|l| l - frame::PRELUDE_LINES),
            Shown::Diagram => None,
        };
        if e.line.is_none() {
            e.column = None;
        }
    }
    rendered.ms = started.elapsed().as_millis() as u32;
    Ok(PreviewAnswer::Rendered(rendered))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[cfg(unix)]
    use ttyl_api::api::{ArtifactGrant, ConsoleKind, ConsoleLevel};

    #[tokio::test]
    async fn without_a_helper_a_page_is_unavailable_and_says_why() {
        let answer = render(
            Err("no preview helper at /x".into()),
            "a.html",
            b"<p>hi",
            Theme::Light,
        )
        .await
        .unwrap();
        assert_eq!(
            answer,
            PreviewAnswer::Unavailable {
                unavailable: "no preview helper at /x".into()
            }
        );
    }

    #[tokio::test]
    async fn only_a_page_or_a_diagram_previews() {
        for name in ["notes.md", "data.csv", "logo.svg", "html"] {
            let err = render(Err("none".into()), name, b"x", Theme::Light)
                .await
                .unwrap_err();
            assert!(
                err.contains(".html page or a .mmd diagram"),
                "{name}: {err}"
            );
        }
        for name in ["a.HTML", "a.htm", "flow.mmd", "flow.mermaid"] {
            assert!(
                render(Err("none".into()), name, b"x", Theme::Light)
                    .await
                    .is_ok(),
                "{name}"
            );
        }
    }

    #[test]
    fn a_missing_helper_named_by_the_variable_is_unavailable() {
        // The only test that touches the variable.
        std::env::set_var("TTYL_PREVIEW_BIN", "/nonexistent/ttyl-preview");
        let why = helper().unwrap_err();
        std::env::remove_var("TTYL_PREVIEW_BIN");
        if cfg!(target_os = "macos") {
            assert_eq!(why, "no preview helper at /nonexistent/ttyl-preview");
        } else {
            assert!(why.contains("not on a Mac"));
        }
    }

    /// A stand-in helper: a script that checks what it was sent and prints
    /// an answer with lines in the served document's numbering.
    #[cfg(unix)]
    #[tokio::test]
    async fn a_page_is_served_with_the_prelude_and_csp_and_lines_are_the_files() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let bin = dir.path().join("ttyl-preview");
        let line = frame::PRELUDE_LINES + 3;
        std::fs::write(
            &bin,
            format!(
                r#"#!/bin/sh
req=$(cat)
case "$req" in *'ttyl-tokens'*'boom()'*) ;; *) echo '{{"error":"no prelude"}}'; exit 1 ;; esac
case "$req" in *"sandbox allow-scripts"*'"width":800'*|*'"width":800'*"sandbox allow-scripts"*) ;; *) echo '{{"error":"no csp"}}'; exit 1 ;; esac
echo '{{"png_b64":"iVBO","width":800,"height":90,"content_height":90,"clipped":false,"timed_out":false,"ms":5,"console":[{{"kind":"exception","level":"error","message":"boom","line":{line},"column":4}},{{"kind":"csp","level":"error","message":"CSP","line":0,"column":0}},{{"kind":"console","level":"warn","message":"in prelude","line":2}}],"grants":["state"]}}'
"#
            ),
        )
        .unwrap();
        std::fs::set_permissions(&bin, std::fs::Permissions::from_mode(0o755)).unwrap();
        let page = b"<!doctype html>\n<p>hi</p>\n<script>boom()</script>\n";
        let PreviewAnswer::Rendered(r) =
            render(Ok(bin), "a.html", page, Theme::Dark).await.unwrap()
        else {
            panic!("unavailable")
        };
        assert_eq!((r.width, r.height), (800, 90));
        let lines: Vec<_> = r.console.iter().map(|e| (e.line, e.column)).collect();
        assert_eq!(lines, [(Some(3), Some(4)), (None, None), (None, None)]);
        assert_eq!(r.console[0].kind, ConsoleKind::Exception);
        assert_eq!(r.console[2].level, ConsoleLevel::Warn);
        assert_eq!(r.grants, [ArtifactGrant::State]);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_helper_that_fails_is_an_error() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let bin = dir.path().join("ttyl-preview");
        std::fs::write(
            &bin,
            "#!/bin/sh\ncat >/dev/null\necho '{\"error\":\"crashed\"}'\nexit 1\n",
        )
        .unwrap();
        std::fs::set_permissions(&bin, std::fs::Permissions::from_mode(0o755)).unwrap();
        let err = render(Ok(bin), "a.html", b"x", Theme::Light)
            .await
            .unwrap_err();
        assert_eq!(err, "preview failed: crashed");
    }

    /// The real helper, built from crates/ttyl-preview into `dir`.
    #[cfg(target_os = "macos")]
    fn real_helper(dir: &Path) -> PathBuf {
        let bin = dir.join("ttyl-preview");
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
        let arch = if cfg!(target_arch = "aarch64") {
            "aarch64-apple-darwin"
        } else {
            "x86_64-apple-darwin"
        };
        let built = std::process::Command::new("sh")
            .arg(root.join("scripts/build-preview.sh"))
            .args([arch.as_ref(), bin.as_os_str()])
            .status()
            .unwrap();
        assert!(built.success());
        bin
    }

    #[cfg(target_os = "macos")]
    async fn rendered(bin: &Path, page: &str) -> Rendered {
        match render(Ok(bin.to_owned()), "a.html", page.as_bytes(), Theme::Light).await {
            Ok(PreviewAnswer::Rendered(r)) => r,
            other => panic!("{page}: {other:?}"),
        }
    }

    /// The call a mate is told to use (channel/src/tools.ts, `BRIDGE_RULES`).
    #[cfg(target_os = "macos")]
    const CALL: &str = "let n = 0; const call = (method, params = {}) => new Promise((ok, no) => { const id = ++n; addEventListener('message', function on(e) { if (e.source !== parent || e.data?.id !== id) return; removeEventListener('message', on); e.data.error ? no(e.data.error) : ok(e.data.result) }); parent.postMessage({ jsonrpc: '2.0', id, method, params }, '*') })";

    /// The real helper answers a page's bridge calls as the app does, with
    /// the grant given: a checklist keeps its tick for the load, and the
    /// answer names the grant the app would ask the person for.
    #[cfg(target_os = "macos")]
    #[tokio::test]
    async fn the_real_helper_answers_the_bridge_and_names_its_grants() {
        let dir = tempfile::tempdir().unwrap();
        let bin = real_helper(dir.path());
        let checklist = format!(
            "<!doctype html><p>Packing</p><script>{CALL}
call('ui/initialize')
  .then(() => call('ttyl/state/get'))
  .then(({{ state }}) => Object.keys(state).length && console.error('state was not empty'))
  .then(() => call('ttyl/state/set', {{ key: 'tent', value: true }}))
  .then(() => call('ttyl/state/get'))
  .then(({{ state }}) => state.tent === true || console.error('the tick was lost'))
  .catch((e) => console.error('refused', JSON.stringify(e)))
</script>"
        );
        let r = rendered(&bin, &checklist).await;
        assert_eq!(r.grants, [ArtifactGrant::State]);
        assert!(r.console.is_empty(), "{:?}", r.console);

        let message = format!(
            "<!doctype html><p>Form</p><script>{CALL}
call('ui/initialize').then(() => call('ui/message', {{ role: 'user', content: [{{ type: 'text', text: 'done' }}] }}))
  .catch((e) => console.error('refused', JSON.stringify(e)))
</script>"
        );
        let r = rendered(&bin, &message).await;
        assert_eq!(r.grants, [ArtifactGrant::Message]);
        assert!(r.console.is_empty(), "{:?}", r.console);

        let plain = rendered(&bin, "<!doctype html><p>No bridge</p>").await;
        assert!(plain.grants.is_empty() && plain.console.is_empty());
    }

    /// Each call the app's host would refuse is a console error naming the
    /// method and the code the page got.
    #[cfg(target_os = "macos")]
    #[tokio::test]
    async fn the_real_helper_reports_what_the_app_would_refuse() {
        let dir = tempfile::tempdir().unwrap();
        let bin = real_helper(dir.path());
        let page = "<!doctype html><p>Wrong</p><script>
const post = (id, method, params) => parent.postMessage({ jsonrpc: '2.0', id, method, params }, '*')
post(1, 'ttyl/state/get')
post(2, 'tools/call')
post(3, 'ui/initialize')
post(4, 'ttyl/state/set', { value: 1 })
post(5, 'ui/message', { content: [{ type: 'text', text: 'x'.repeat(70000) }] })
post(6, 'ttyl/state/set', { key: 'big', value: 'x'.repeat(65000) })
post(7, 'ttyl/state/set', { key: 'more', value: 'x'.repeat(1000) })
post(8, 'ui/message', { content: [{ type: 'text', text: 'x'.repeat(17000) }] })
</script>";
        let r = rendered(&bin, page).await;
        let said: Vec<_> = r.console.iter().map(|e| e.message.as_str()).collect();
        assert_eq!(
            said,
            [
                "ttyl/state/get answered -32002: call ui/initialize first",
                "tools/call answered -32601: ttyl answers only ui/initialize, ui/message, ttyl/state/get, ttyl/state/set",
                "ttyl/state/set answered -32602: key must be a non-empty string",
                "ui/message answered -32600: the call is over 64 KB",
                "ttyl/state/set answered -32000: a page keeps at most 64 KB",
                "ui/message answered -32000: a page's message is at most 16 KB",
            ],
            "{:?}",
            r.console
        );
        assert!(r
            .console
            .iter()
            .all(|e| e.kind == ConsoleKind::Bridge && e.level == ConsoleLevel::Error));
        assert_eq!(r.grants, [ArtifactGrant::Message, ArtifactGrant::State]);
    }

    /// The real helper: what a page throws or logs reaches the mate as its
    /// message, whatever was thrown.
    #[cfg(target_os = "macos")]
    #[tokio::test]
    async fn the_real_helper_reports_what_a_page_threw() {
        let dir = tempfile::tempdir().unwrap();
        let bin = real_helper(dir.path());
        for (script, says) in [
            ("Promise.reject(new Error('async nope'))", "async nope"),
            ("console.error(new Error('logged nope'))", "logged nope"),
            ("Promise.reject()", "undefined"),
        ] {
            let page = format!("<!doctype html><p>hi</p><script>{script}</script>");
            let answer = render(Ok(bin.clone()), "a.html", page.as_bytes(), Theme::Light)
                .await
                .unwrap_or_else(|e| panic!("{script}: {e}"));
            let PreviewAnswer::Rendered(r) = answer else {
                panic!("unavailable")
            };
            assert!(
                r.console.iter().any(|e| e.message.contains(says)),
                "{script}: {:?}",
                r.console
            );
        }
    }
}
