//! The document a page or a diagram becomes inside ttyl's sandboxed frame
//! (docs/ARTIFACTS.md, "isolated frame"), with the [`CSP`] it is served
//! under. The Mac app's `ttyl-artifact:` scheme serves it, and ttyld's
//! `preview` renders exactly the same bytes off-screen, so a mate sees what
//! the person will. The phone keeps a copy (ios/TtylKit ArtifactFrame.swift);
//! channel/test/page-rules.test.ts checks the two agree.

/// Scripts and styles only from these hosts; nothing else leaves the page.
pub const CSP: &str = "default-src 'none'; \
script-src 'unsafe-inline' https://cdnjs.cloudflare.com https://cdn.jsdelivr.net https://unpkg.com; \
style-src 'unsafe-inline' https://cdnjs.cloudflare.com https://cdn.jsdelivr.net https://unpkg.com; \
font-src data: https://cdnjs.cloudflare.com https://cdn.jsdelivr.net https://unpkg.com; \
img-src data: blob:; connect-src 'none'; form-action 'none'; base-uri 'none'; \
frame-src 'none'; worker-src 'none'; sandbox allow-scripts";

/// Put at the top of every page: the app's colour tokens (`--bg`, `--text`,
/// the same names as the phone's), `data-theme` following the system's light
/// or dark, the height reporter the tab sizes the frame by, and links that do
/// nothing.
pub const PRELUDE: &str = include_str!("frame_prelude.html");

/// Lines [`page`] adds before the page's own: a line number in the served
/// document minus this is the line in the mate's file.
pub const PRELUDE_LINES: u32 = {
    let b = PRELUDE.as_bytes();
    let (mut i, mut n) = (0, 0);
    while i < b.len() {
        if b[i] == b'\n' {
            n += 1;
        }
        i += 1;
    }
    n
};

pub const MERMAID: &str = "https://cdn.jsdelivr.net/npm/mermaid@10.9.1/dist/mermaid.min.js";

/// The page as written, with the prelude after its doctype (before it, the
/// page would fall back to quirks mode).
pub fn page(html: &[u8]) -> Vec<u8> {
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

/// A Mermaid file as a page that draws it, in the system's light or dark,
/// drawn again in place when that changes (the Mac's frame URL loads once,
/// so a reload would come back empty). A source Mermaid can't draw shows its
/// error and is logged with `console.error`, so a preview reports it.
/// Drawing is async, so the page fires `ttyl-drawn` each time it is done,
/// which a preview waits for.
pub fn diagram(source: &str) -> String {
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
(function () {{
  var source = document.getElementById('source').textContent
  var dark = matchMedia('(prefers-color-scheme: dark)')
  var drawn = 0
  async function draw() {{
    try {{
      if (!window.mermaid) throw new Error('Mermaid did not load. Is the Mac offline?')
      mermaid.initialize({{ startOnLoad: false, securityLevel: 'strict', theme: dark.matches ? 'dark' : 'default' }})
      document.getElementById('diagram').innerHTML = (await mermaid.render('ttyl-diagram-' + ++drawn, source)).svg
    }} catch (e) {{
      var error = document.getElementById('error')
      error.textContent = (e && e.message ? e.message : String(e)) + '\n\n' + source
      error.hidden = false
      console.error('Mermaid: ' + (e && e.message ? e.message : String(e)))
    }}
    dispatchEvent(new Event('ttyl-drawn'))
  }}
  dark.addEventListener('change', draw)
  draw()
}})()
</script>
"#,
        source = html_escape(source),
    )
}

pub fn html_escape(s: &str) -> String {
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
    fn a_line_of_the_page_is_its_served_line_less_the_prelude() {
        let file = "<!doctype html>\n<p>two</p>\n<script>three()</script>\n";
        let doc = served(file);
        let line = |s: &str| doc[..doc.find(s).unwrap()].matches('\n').count() as u32 + 1;
        assert_eq!(line("three()") - PRELUDE_LINES, 3);
        assert_eq!(line("<p>two") - PRELUDE_LINES, 2);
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
        assert!(html.contains("console.error('Mermaid: '"));
        assert!(html.contains("dispatchEvent(new Event('ttyl-drawn'))"));
        // A reload would ask for the frame URL again, which loads once.
        assert!(!html.contains("location.reload"));
        assert!(html.contains("dark.addEventListener('change', draw)"));
    }
}
