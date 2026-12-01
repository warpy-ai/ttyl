// ttyl-preview: renders one page off-screen the way the Mac app's artifact
// tab does, for a mate's `preview` tool (docs/ARTIFACTS.md, "Preview").
// ttyld runs it once per preview, beside itself in Contents/MacOS, and kills
// it if it hangs.
//
// stdin:  {"document", "csp", "width", "theme": "light"|"dark", "max_height",
//          "wait_drawn"}
// stdout: {"png_b64", "width", "height", "content_height", "clipped",
//          "timed_out", "ms", "console": [...], "grants": [...]}  or  {"error"}
//
// `document` is already what the frame is served (ttyl_api::frame: the page
// with ttyl's prelude, or a diagram's page) and `csp` the header it is served
// with, so this keeps no copy of either. A host page holds it in
// <iframe sandbox="allow-scripts">, as the app's tab does, and answers the
// page's bridge calls as the app's host does (app/src/lib/frameHost.ts), with
// every grant given. No NSApplication and no window: it runs under launchd
// with the app closed.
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

/// The tab's frame: sized by the page's height messages, from that frame only,
/// and the bridge the app's tab answers the frame with
/// (app/src/lib/frameHost.ts): the same methods, checks, answers and error
/// codes (channel/test/page-rules.test.ts keeps them in step), except that
/// the person says yes to every grant and state lasts this load only. The
/// preview's answer lists the grants the page asked for and every call the
/// app would refuse.
func host(_ diagnose: Bool) -> String { """
<!doctype html><meta charset="utf-8"><style>html,body{margin:0;background:transparent}
iframe{display:block;width:100%;border:0;height:0}</style>
<iframe id="f" sandbox="allow-scripts\(diagnose ? " allow-same-origin" : "")" scrolling="no" src="ttyl-artifact://preview/1"></iframe>
<script>
var f = document.getElementById('f')
var tell = function (o) { o.doc = location.href; webkit.messageHandlers.ttylHost.postMessage(o) }
var MAX = 65536, initialized = false, state = new Map()
var size = function (v) { try { return new TextEncoder().encode(JSON.stringify(v)).length } catch (_) { return Infinity } }
var bad = function (why) { return { code: -32602, message: why } }
var METHODS = new Map([
  ['ui/initialize', [null, function () {
    initialized = true
    return {
      protocolVersion: '2026-01-26',
      hostInfo: { name: 'ttyl', version: '1' },
      hostCapabilities: { message: {}, experimental: { 'ttyl/state': { maxBytes: MAX } } },
      hostContext: { displayMode: 'inline' },
    }
  }]],
  ['ui/message', ['message', function (p) {
    if (p.role !== undefined && p.role !== 'user') throw bad('role must be user')
    var blocks = Array.isArray(p.content) ? p.content : [p.content]
    var text = blocks.map(function (b) {
      if (typeof b !== 'object' || b === null || b.type !== 'text' || typeof b.text !== 'string') throw bad('content must be text')
      return b.text
    }).join(' ').trim()
    if (!text) throw bad('the message is empty')
    if (new TextEncoder().encode(text).length > 16384) throw { code: -32000, message: 'the call failed', why: "a page's message is at most 16 KB" }
    return {}
  }]],
  ['ttyl/state/get', ['state', function () { return { state: Object.fromEntries(state) } }]],
  ['ttyl/state/set', ['state', function (p) {
    if (typeof p.key !== 'string' || !p.key) throw bad('key must be a non-empty string')
    if (p.value === undefined) throw bad('value is missing; null removes the key')
    var next = new Map(state)
    if (p.value === null) next.delete(p.key); else next.set(p.key, p.value)
    if (size(Object.fromEntries(next)) > MAX) throw { code: -32000, message: 'the call failed', why: 'a page keeps at most 64 KB' }
    state = next
    return {}
  }]],
])
addEventListener('message', function (e) {
  if (e.source !== f.contentWindow || !e.data) return
  var d = e.data
  if (d.kind === 'height') {
    var h = Math.min(Math.max(0, d.height | 0), 20000)
    f.style.height = h + 'px'
    tell({ kind: 'height', height: h })
    return
  }
  if (d.jsonrpc !== '2.0' || typeof d.method !== 'string') return
  var id = d.id
  if (id !== undefined && typeof id !== 'string' && typeof id !== 'number') return
  var answer = function (o) { if (id !== undefined) { o.jsonrpc = '2.0'; o.id = id; f.contentWindow.postMessage(o, '*') } }
  var fail = function (code, message, why) {
    tell({ kind: 'bridge', message: d.method + ' answered ' + code + ': ' + (why || message) })
    answer({ error: { code: code, message: message } })
  }
  if (size(d) > MAX) return fail(-32600, 'too large', 'the call is over 64 KB')
  if (id === undefined) return
  var m = METHODS.get(d.method)
  if (!m) return fail(-32601, 'method not found', 'ttyl answers only ' + Array.from(METHODS.keys()).join(', '))
  if (d.method !== 'ui/initialize' && !initialized) return fail(-32002, 'not initialized', 'call ui/initialize first')
  var p = d.params == null ? {} : d.params
  if (typeof p !== 'object' || Array.isArray(p)) return fail(-32602, 'params must be an object')
  if (m[0]) tell({ kind: 'grant', grant: m[0] })
  try { answer({ result: m[1](p) }) } catch (err) { fail(err.code || -32000, err.message || 'the call failed', err.why) }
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
    /// The grants the page's bridge calls needed.
    var grants: Set<String> = []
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
                    "timed_out": timedOut, "grants": self.grants.sorted(),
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
            guard (body["doc"] as? String) == hostURL else { return }
            switch body["kind"] as? String {
            case "height":
                height = body["height"] as? Int ?? 0
                lastHeightAt = Date()
            case "grant":
                if let g = body["grant"] as? String { grants.insert(g) }
            case "bridge":
                if logs.count < MAX_ENTRIES, let s = body["message"] as? String {
                    logs.append(["kind": "bridge", "level": "error", "message": String(s.prefix(MAX_MESSAGE))])
                }
            default:
                return
            }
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
