// ttyl-preview: renders one page off-screen the way the Mac app's artifact
// tab does, for a mate's `preview` tool (docs/ARTIFACTS.md, "Preview").
// ttyld runs it once per preview, beside itself in Contents/MacOS, and kills
// it if it hangs.
//
// stdin:  {"document", "csp", "width", "theme": "light"|"dark", "max_height",
//          "wait_drawn"}
// stdout: {"png_b64", "width", "height", "content_height", "clipped",
//          "timed_out", "ms", "console": [...]}  or  {"error"}
//
// `document` is already what the frame is served (ttyl_api::frame: the page
// with ttyl's prelude, or a diagram's page) and `csp` the header it is served
// with, so this keeps no copy of either. A host page holds it in
// <iframe sandbox="allow-scripts">, as the app's tab does. No NSApplication
// and no window: it runs under launchd with the app closed.
import AppKit
import WebKit

struct Job: Decodable {
    var document: String
    var csp: String
    var width: Int
    var theme: String
    var max_height: Int
    /// The page fires `ttyl-drawn` when its async drawing is done (a
    /// diagram); not settled before it.
    var wait_drawn: Bool?
}

/// Settled: loaded, sized, then no new height for this long.
let QUIET = 0.15
/// How long a page has to settle, from when WebKit commits it: starting the
/// page's web process is WebKit's time, not the page's, and on a busy Mac
/// it alone can take seconds.
let DEADLINE = 2.5
let DIAGNOSE_DEADLINE = 1.5
/// How long WebKit has to commit the page before the page's time starts
/// anyway.
let STARTUP = 5.0
let MAX_ENTRIES = 200
let MAX_MESSAGE = 2000

let HOST_CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; frame-src ttyl-artifact:"

/// The tab's frame: sized by the page's height messages, from that frame only.
func host(_ diagnose: Bool) -> String { """
<!doctype html><meta charset="utf-8"><style>html,body{margin:0;background:transparent}
iframe{display:block;width:100%;border:0;height:0}</style>
<iframe id="f" sandbox="allow-scripts\(diagnose ? " allow-same-origin" : "")" scrolling="no" src="ttyl-artifact://preview/1"></iframe>
<script>
var f = document.getElementById('f')
addEventListener('message', function (e) {
  if (e.source !== f.contentWindow || !e.data || e.data.kind !== 'height') return
  var h = Math.min(Math.max(0, e.data.height | 0), 20000)
  f.style.height = h + 'px'
  webkit.messageHandlers.ttylHost.postMessage({ kind: 'height', height: h, doc: location.href })
})
</script>
""" }

// Runs in every frame, in the page's world; only the artifact frame reports.
let CAPTURE = """
(function () {
  if (location.protocol !== 'ttyl-artifact:') return
  var post = function (o) { try { window.webkit.messageHandlers.ttylConsole.postMessage(o) } catch (_) {} }
  // WebKit's stack has no message and its lines are the served document's,
  // so an Error is its name and message. JSON has no undefined or function.
  var str = function (a) {
    try {
      if (typeof a === 'string') return a
      if (a instanceof Error) return String(a)
      var s = JSON.stringify(a)
      return s === undefined ? String(a) : s
    } catch (_) { return String(a) }
  }
  ;['error', 'warn'].forEach(function (level) {
    var orig = console[level]
    console[level] = function () {
      post({ kind: 'console', level: level, message: Array.prototype.map.call(arguments, str).join(' ') })
      return orig.apply(console, arguments)
    }
  })
  addEventListener('error', function (e) {
    if (e.target && e.target !== window && e.target.tagName) {
      post({ kind: 'resource', level: 'error', message: 'failed to load ' + (e.target.src || e.target.href || e.target.tagName) })
      return
    }
    post({ kind: 'exception', level: 'error', message: e.message, line: e.lineno, column: e.colno })
  }, true)
  addEventListener('unhandledrejection', function (e) {
    post({ kind: 'rejection', level: 'error', message: str(e.reason) })
  })
  addEventListener('ttyl-drawn', function () { post({ kind: 'drawn' }) })
  document.addEventListener('securitypolicyviolation', function (e) {
    post({ kind: 'csp', level: 'error', directive: e.effectiveDirective, blocked: e.blockedURI, line: e.lineNumber,
           message: 'CSP blocked ' + (e.blockedURI || 'inline') + ' (' + e.effectiveDirective + ')' })
  })
})()
"""

final class Scheme: NSObject, WKURLSchemeHandler {
    var job: Job!
    var diagnose = false
    func webView(_ w: WKWebView, start task: WKURLSchemeTask) {
        let url = task.request.url!
        let isHost = url.scheme == "ttyl-host"
        let body = Data((isHost ? host(diagnose) : job.document).utf8)
        let policy = isHost ? HOST_CSP : job.csp + (diagnose ? " allow-same-origin" : "")
        let r = HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1",
                                headerFields: ["Content-Type": "text/html; charset=utf-8", "Content-Security-Policy": policy])!
        task.didReceive(r)
        task.didReceive(body)
        task.didFinish()
    }
    func webView(_ w: WKWebView, stop task: WKURLSchemeTask) {}
}

final class Renderer: NSObject, WKNavigationDelegate, WKScriptMessageHandler {
    let scheme = Scheme()
    let job: Job
    var web: WKWebView!
    var logs: [[String: Any]] = []
    var height = 0
    var lastHeightAt = Date()
    var loaded = false
    var drawn = false
    var crashed = false
    // A height or a finish from an earlier load must not count for this one.
    var current: WKNavigation?
    var loadedAt = Date()
    var committedAt: Date?
    var hostURL = ""
    let t0 = Date()

    init(_ job: Job) {
        self.job = job
        super.init()
        scheme.job = job
        let c = WKWebViewConfiguration()
        c.websiteDataStore = .nonPersistent()
        c.setURLSchemeHandler(scheme, forURLScheme: "ttyl-artifact")
        c.setURLSchemeHandler(scheme, forURLScheme: "ttyl-host")
        c.userContentController.add(self, name: "ttylConsole")
        c.userContentController.add(self, name: "ttylHost")
        c.userContentController.addUserScript(WKUserScript(source: CAPTURE, injectionTime: .atDocumentStart, forMainFrameOnly: false))
        web = WKWebView(frame: NSRect(x: 0, y: 0, width: job.width, height: 600), configuration: c)
        web.navigationDelegate = self
        web.appearance = NSAppearance(named: job.theme == "dark" ? .darkAqua : .aqua)
    }

    func load(diagnose: Bool) {
        logs = []; height = 0; loaded = false; drawn = false
        loadedAt = Date(); committedAt = nil
        scheme.diagnose = diagnose
        hostURL = "ttyl-host://preview/\(UUID().uuidString)"
        current = web.load(URLRequest(url: URL(string: hostURL)!))
    }

    func settled() -> Bool {
        loaded && height > 0 && (drawn || job.wait_drawn != true) && Date().timeIntervalSince(lastHeightAt) > QUIET
    }

    /// When a page given `budget` to settle is out of time.
    func deadline(_ budget: TimeInterval) -> Date {
        (committedAt ?? loadedAt.addingTimeInterval(STARTUP)).addingTimeInterval(budget)
    }

    func wait(_ budget: TimeInterval, _ k: @escaping (Bool) -> Void) {
        if settled() || crashed { return k(false) }
        if Date() > deadline(budget) { return k(true) }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.02) { self.wait(budget, k) }
    }

    func run() {
        load(diagnose: false)
        wait(DEADLINE) { timedOut in self.snap(timedOut) }
    }

    func snap(_ timedOut: Bool) {
        if crashed { return fail("the page's web process crashed") }
        let width = CGFloat(job.width)
        let content = height
        let h = CGFloat(min(max(content, 1), job.max_height))
        web.frame = NSRect(x: 0, y: 0, width: width, height: h)
        // Two frames after resizing so layout and paint catch up.
        web.evaluateJavaScript("new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r(1))))") { _, _ in
            // It grew or shrank meanwhile: settle again, so the picture and
            // the height agree.
            if self.height != content, !timedOut, Date() < self.deadline(DEADLINE) {
                return self.wait(DEADLINE) { t in self.snap(t) }
            }
            let cfg = WKSnapshotConfiguration()
            cfg.rect = NSRect(x: 0, y: 0, width: width, height: h)
            cfg.afterScreenUpdates = true
            cfg.snapshotWidth = NSNumber(value: Double(width))
            self.web.takeSnapshot(with: cfg) { img, err in
                guard let img, let raw = img.cgImage(forProposedRect: nil, context: nil, hints: nil),
                      let cg = Self.resized(raw, Int(width)),
                      let png = NSBitmapImageRep(cgImage: cg).representation(using: .png, properties: [:])
                else { return self.fail("no snapshot: \(err.map { String(describing: $0) } ?? "no image")") }
                var out: [String: Any] = [
                    "png_b64": png.base64EncodedString(), "width": cg.width, "height": cg.height,
                    "content_height": content, "clipped": content > self.job.max_height,
                    "timed_out": timedOut,
                ]
                let first = self.logs
                if first.contains(where: Self.muted) {
                    self.diagnose(first) { out["console"] = $0; self.finish(out) }
                } else {
                    out["console"] = first
                    self.finish(out)
                }
            }
        }
    }

    /// An uncaught error in an opaque origin reads "Script error." with no
    /// line. Load again with the origin opened up only to learn what it was;
    /// keep only that pass's exceptions, marked as such.
    func diagnose(_ first: [[String: Any]], _ k: @escaping ([[String: Any]]) -> Void) {
        load(diagnose: true)
        wait(DIAGNOSE_DEADLINE) { _ in
            let real = self.logs.filter { ($0["kind"] as? String) == "exception" && !Self.muted($0) }
                .map { e -> [String: Any] in var e = e; e["diagnose"] = true; return e }
            k(real.isEmpty ? first : real + first.filter { !Self.muted($0) })
        }
    }

    static func muted(_ e: [String: Any]) -> Bool {
        (e["kind"] as? String) == "exception" && (e["message"] as? String) == "Script error."
    }

    func finish(_ o: [String: Any]) {
        var out = o
        out["ms"] = Int(Date().timeIntervalSince(t0) * 1000)
        emit(out)
        exit(0)
    }

    func fail(_ why: String) {
        emit(["error": why])
        exit(1)
    }

    static func resized(_ cg: CGImage, _ w: Int) -> CGImage? {
        if cg.width == w { return cg }
        let h = Int((Double(cg.height) * Double(w) / Double(cg.width)).rounded())
        guard let ctx = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 0,
                                  space: CGColorSpace(name: CGColorSpace.sRGB)!,
                                  bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return nil }
        ctx.interpolationQuality = .high
        ctx.draw(cg, in: CGRect(x: 0, y: 0, width: w, height: h))
        return ctx.makeImage()
    }

    func userContentController(_ u: WKUserContentController, didReceive m: WKScriptMessage) {
        guard let body = m.body as? [String: Any] else { return }
        if m.name == "ttylHost" {
            guard (body["kind"] as? String) == "height", (body["doc"] as? String) == hostURL else { return }
            height = body["height"] as? Int ?? 0
            lastHeightAt = Date()
        } else if m.name == "ttylConsole", (body["kind"] as? String) == "drawn" {
            // Its new height comes a frame later: be quiet from here.
            drawn = true
            lastHeightAt = Date()
        } else if m.name == "ttylConsole", logs.count < MAX_ENTRIES {
            var e = body
            if let s = e["message"] as? String, s.count > MAX_MESSAGE { e["message"] = String(s.prefix(MAX_MESSAGE)) + "…" }
            logs.append(e)
        }
    }

    func webView(_ w: WKWebView, decidePolicyFor a: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        let url = a.request.url
        let s = url?.scheme ?? ""
        if s == "ttyl-host" || s == "ttyl-artifact" || url?.absoluteString == "about:blank" {
            decisionHandler(.allow)
        } else {
            if logs.count < MAX_ENTRIES {
                logs.append(["kind": "navigation", "level": "error",
                             "message": "the page tried to open \(url?.absoluteString ?? "?"); links and navigation do nothing in ttyl"])
            }
            decisionHandler(.cancel)
        }
    }

    func webView(_ w: WKWebView, didCommit n: WKNavigation!) {
        if n == current { committedAt = Date() }
    }

    func webView(_ w: WKWebView, didFinish n: WKNavigation!) {
        if n == current { loaded = true }
    }

    func webViewWebContentProcessDidTerminate(_ w: WKWebView) { crashed = true }
}

func emit(_ o: [String: Any]) {
    let d = (try? JSONSerialization.data(withJSONObject: o)) ?? Data(#"{"error":"answer did not serialize"}"#.utf8)
    FileHandle.standardOutput.write(d + Data("\n".utf8))
}

let input = FileHandle.standardInput.readDataToEndOfFile()
guard let job = try? JSONDecoder().decode(Job.self, from: input) else {
    emit(["error": "expected {document, csp, width, theme, max_height} on stdin"])
    exit(2)
}
var renderer: Renderer?
DispatchQueue.main.async {
    renderer = Renderer(job)
    renderer!.run()
}
RunLoop.main.run()
