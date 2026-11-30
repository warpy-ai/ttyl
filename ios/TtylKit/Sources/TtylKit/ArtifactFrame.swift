import Foundation

/// The locked-down page a `page`, `diagram` or SVG is drawn in
/// (docs/ARTIFACTS-PHASE-2.md, B5): the document the `ttyl-artifact:` scheme
/// serves, the CSP it sends with it, and the content rules that keep every
/// other load out. The Mac's frame (B4) sends the same CSP.
public enum ArtifactFrame {
    public static let scheme = "ttyl-artifact"

    /// The only hosts a page may load scripts, styles and fonts from.
    public static let cdnHosts = ["cdnjs.cloudflare.com", "cdn.jsdelivr.net", "unpkg.com"]

    public static let csp: String = {
        let cdn = cdnHosts.map { "https://" + $0 }.joined(separator: " ")
        return "default-src 'none'; script-src 'unsafe-inline' \(cdn); style-src 'unsafe-inline' \(cdn); "
            + "font-src data: \(cdn); img-src data: blob:; connect-src 'none'; form-action 'none'; "
            + "base-uri 'none'; frame-src 'none'; worker-src 'none'; sandbox allow-scripts"
    }()

    /// Mermaid, pinned; the spike rendered this version under the CSP.
    public static let mermaid = "https://cdn.jsdelivr.net/npm/mermaid@10.9.1/dist/mermaid.min.js"

    /// A `WKContentRuleList`: block every load, then let back in the frame's
    /// own scheme, inline `data:` and `blob:` URLs, and the CDN hosts.
    public static let contentRules: String = {
        var rules: [[String: Any]] = [rule(".*", "block")]
        let allowed = ["^\(scheme):", "^data:", "^blob:"]
            + cdnHosts.map { "^https://" + NSRegularExpression.escapedPattern(for: $0) + "/" }
        rules += allowed.map { rule($0, "ignore-previous-rules") }
        let data = try! JSONSerialization.data(withJSONObject: rules, options: [.sortedKeys])
        return String(decoding: data, as: UTF8.self)
    }()

    private static func rule(_ filter: String, _ action: String) -> [String: Any] {
        ["trigger": ["url-filter": filter], "action": ["type": action]]
    }

    public enum Appearance: String, Sendable {
        case light, dark
    }

    /// What the frame shows.
    public enum Content: Equatable, Sendable {
        /// An HTML file, served as written after the prelude.
        case page(String)
        /// Mermaid source, rendered by the pinned Mermaid.
        case diagram(String)
        /// An SVG, as an image: its scripts never run and it loads nothing.
        case svg(Data)
    }

    /// The whole document for `content`.
    public static func document(_ content: Content, _ appearance: Appearance) -> String {
        switch content {
        case .page(let html):
            return prelude(appearance) + html
        case .diagram(let source):
            let theme = appearance == .dark ? "dark" : "default"
            return prelude(appearance) + """
            <style>body{margin:0;padding:16px}pre.mermaid{margin:0;background:none;display:flex;justify-content:center}
            .ttyl-error{color:var(--error);font:13px/1.4 var(--mono);white-space:pre-wrap}</style>
            <pre class="mermaid">\(escape(source))</pre>
            <script src="\(mermaid)"></script>
            <script>
            (async function(){
              try {
                mermaid.initialize({ startOnLoad: false, theme: '\(theme)', securityLevel: 'strict' });
                await mermaid.run({ querySelector: 'pre.mermaid' });
              } catch (e) {
                var p = document.createElement('p'); p.className = 'ttyl-error';
                p.textContent = String(e && e.message || e);
                document.body.appendChild(p);
              }
            })();
            </script>
            """
        case .svg(let data):
            return prelude(appearance) + """
            <style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center}
            img{max-width:100%;max-height:100vh;padding:16px;box-sizing:border-box}</style>
            <img alt="" src="data:image/svg+xml;base64,\(data.base64EncodedString())">
            """
        }
    }

    /// What every document starts with: the theme on `<html data-theme>`,
    /// the app's colour tokens for both themes, and a phone viewport. The
    /// values are the phone's `Theme` colours.
    public static func prelude(_ appearance: Appearance) -> String {
        """
        <!doctype html><html data-theme="\(appearance.rawValue)"><head><meta charset="utf-8">
        <meta name="viewport" content="width=device-width, initial-scale=1">
        <style id="ttyl-tokens">
        :root{--font:-apple-system,system-ui,sans-serif;--mono:ui-monospace,Menlo,monospace}
        :root[data-theme=light]{color-scheme:light;--bg:#F2EEEA;--surface:#FCFAF8;--text:#1C1714;--text-dim:#62574F;\
        --edge:rgba(40,20,10,0.09);--fill:rgba(40,20,10,0.08);--accent:#1F6FD1;--ok:#16845C;--ask:#A86400;--error:#C2413B}
        :root[data-theme=dark]{color-scheme:dark;--bg:#16110F;--surface:#221A17;--text:#EFE6DF;--text-dim:#A8988D;\
        --edge:rgba(255,220,200,0.09);--fill:rgba(255,235,220,0.08);--accent:#6CB4FF;--ok:#5FD3A7;--ask:#FFB020;--error:#FF6B6F}
        html,body{background:var(--bg);color:var(--text);font-family:var(--font)}
        </style></head><body>

        """
    }

    private static func escape(_ s: String) -> String {
        s.replacingOccurrences(of: "&", with: "&amp;")
            .replacingOccurrences(of: "<", with: "&lt;")
            .replacingOccurrences(of: ">", with: "&gt;")
    }
}
