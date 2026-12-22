import AppKit
import WebKit

// A real WKWebView (the engine Tauri ships on macOS) pointed at the Vite demo
// app. It drives the Captain panel, drags a selection with synthesized mouse
// events, runs the web view's `copy:` action (exactly what the Edit menu's Copy
// sends, menus.rs PredefinedMenuItem::copy) and reads the real NSPasteboard
// back. On macOS this is the engine that carries the claim; Chromium
// (select.mjs) is the cross-check. See scripts/verify/README.md.
//
//   scripts/demo.sh &                       # the demo on :5199
//   swiftc -O scripts/verify/wk.swift -o /tmp/ttyl-verify/wk && /tmp/ttyl-verify/wk
//
// Env: PORT (5199), Q (the fixture), OUT for the PNGs, TAG to label them.
// before-after.sh exports an OUT keyed on the worktree; running this on its own,
// pass one, or it falls back to a shared /tmp/ttyl-verify that another mate on
// the same Mac may also be writing. Exits non-zero if a drag copied nothing.

let port = ProcessInfo.processInfo.environment["PORT"] ?? "5199"
let query = ProcessInfo.processInfo.environment["Q"] ?? "?crew&team&seed=prose"
let outDir = ProcessInfo.processInfo.environment["OUT"] ?? "/tmp/ttyl-verify"
try? FileManager.default.createDirectory(atPath: outDir, withIntermediateDirectories: true)

final class Driver: NSObject, WKNavigationDelegate {
  let web: WKWebView
  let window: NSWindow
  var loaded = false

  override init() {
    let cfg = WKWebViewConfiguration()
    cfg.preferences.setValue(true, forKey: "developerExtrasEnabled")
    web = WKWebView(frame: NSRect(x: 0, y: 0, width: 1440, height: 900), configuration: cfg)
    window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1440, height: 900),
                      styleMask: [.titled, .closable, .resizable], backing: .buffered, defer: false)
    super.init()
    web.navigationDelegate = self
    window.contentView = web
    window.makeKeyAndOrderFront(nil)
  }

  func webView(_ w: WKWebView, didFinish n: WKNavigation!) { loaded = true }

  func wait(_ seconds: Double) {
    let until = Date().addingTimeInterval(seconds)
    while Date() < until { RunLoop.current.run(mode: .default, before: Date().addingTimeInterval(0.02)) }
  }

  @discardableResult
  func js(_ source: String) -> String {
    var result = "<<pending>>"
    var done = false
    web.evaluateJavaScript("(() => { try { return String(\(source)) } catch (e) { return 'ERR ' + e.message } })()") { value, error in
      result = error != nil ? "ERR \(error!.localizedDescription)" : String(describing: value ?? "null")
      done = true
    }
    while !done { RunLoop.current.run(mode: .default, before: Date().addingTimeInterval(0.02)) }
    return result
  }

  /// A press-move-release over the web view, in WKWebView's own coordinates (origin bottom-left).
  func drag(from a: NSPoint, to b: NSPoint) {
    let steps = 14
    func event(_ type: NSEvent.EventType, _ p: NSPoint) -> NSEvent? {
      NSEvent.mouseEvent(with: type, location: p, modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime,
                         windowNumber: window.windowNumber, context: nil, eventNumber: 0, clickCount: 1, pressure: 1)
    }
    if let e = event(.mouseMoved, a) { web.mouseMoved(with: e) }
    if let e = event(.leftMouseDown, a) { web.mouseDown(with: e) }
    for i in 1...steps {
      let t = Double(i) / Double(steps)
      let p = NSPoint(x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t)
      if let e = event(.leftMouseDragged, p) { web.mouseDragged(with: e) }
      wait(0.03)
    }
    if let e = event(.leftMouseUp, b) { web.mouseUp(with: e) }
    wait(0.35)
  }

  /// The page point (CSS pixels, top-left origin) as a view point (bottom-left origin).
  func viewPoint(_ x: Double, _ y: Double) -> NSPoint { NSPoint(x: x, y: web.bounds.height - y) }
}

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let d = Driver()
d.web.load(URLRequest(url: URL(string: "http://localhost:\(port)/\(query)")!))
// Give up rather than spin forever: nothing listening on the port, or a server
// that never answers, otherwise hangs here with no output at all.
let deadline = Date().addingTimeInterval(60)
while !d.loaded && Date() < deadline { d.wait(0.05) }
if !d.loaded {
  FileHandle.standardError.write("nothing loaded from http://localhost:\(port)/\(query) in 60 s — is the demo server up?\n".data(using: .utf8)!)
  exit(2)
}
d.wait(3.0)

func say(_ text: String) -> String {
  let esc = text.replacingOccurrences(of: "'", with: "\\'")
  return d.js("""
  (() => {
    const t = document.querySelector('.inline-composer textarea') || document.querySelector('.home-ask textarea')
    if (!t) return 'no composer'
    const set = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set
    t.focus(); set.call(t, '\(esc)'); t.dispatchEvent(new Event('input', { bubbles: true }))
    t.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true }))
    return 'sent'
  })()
  """)
}

var report: [String: String] = [:]

// Open the Captain panel.
_ = d.js("document.body.dispatchEvent(new KeyboardEvent('keydown', { key: '0', code: 'Digit0', metaKey: true, bubbles: true })), 'ok'")
d.wait(1.5)
report["panel"] = d.js("!!document.querySelector('.router-lines')")
report["computedTranscript"] = d.js("getComputedStyle(document.querySelector('.router-lines')).webkitUserSelect")
report["computedComposer"] = d.js("getComputedStyle(document.querySelector('.inline-composer textarea')).webkitUserSelect")

let prose = "[...document.querySelectorAll('.router-lines .router-text')]"

// Probe first: `?seed=prose` already has the paragraphs, so only fall back to
// typing two messages through the composer when the fixture came up empty.
report["proseSeeded"] = d.js("\(prose).length >= 4 ? 'yes' : 'no'")
if report["proseSeeded"] == "no" {
  report["send1"] = say("Where did the queued writes fix land?")
  d.wait(3.0)
  report["send2"] = say("And who is on review this week?")
  d.wait(3.0)
  report["composerCleared"] = d.js("document.querySelector('.inline-composer textarea').value === ''")
}

report["proseCount"] = d.js("\(prose).length")
report["lastLines"] = d.js("JSON.stringify(\(prose).slice(-4).map((e) => e.textContent.trim().slice(0, 40) + ' @' + Math.round(e.getBoundingClientRect().y)))")
if (Int(report["proseCount"] ?? "0") ?? 0) < 4 {
  FileHandle.standardError.write("only \(report["proseCount"] ?? "0") prose paragraphs; the fixture is wrong, not the code. Use ?seed=prose.\n".data(using: .utf8)!)
  exit(2)
}

/// The rect of characters [0, chars) of the nth-from-last prose line.
func rect(_ fromEnd: Int, _ chars: Int) -> (x: Double, y: Double, w: Double, h: Double, text: String)? {
  let raw = d.js("""
  (() => { const a = \(prose); const el = a[a.length - \(fromEnd)]; const n = el.firstChild
    const r = document.createRange(); r.setStart(n, 0); r.setEnd(n, Math.min(\(chars), n.textContent.length))
    const b = r.getBoundingClientRect(); return JSON.stringify([b.x, b.y, b.width, b.height, r.toString()]) })()
  """)
  guard let data = raw.data(using: .utf8),
        let arr = try? JSONSerialization.jsonObject(with: data) as? [Any],
        arr.count == 5, let x = arr[0] as? Double, let y = arr[1] as? Double,
        let w = arr[2] as? Double, let h = arr[3] as? Double, let s = arr[4] as? String else { return nil }
  return (x, y, w, h, s)
}

func copySelection() -> (selected: String, pasteboard: String) {
  let selected = d.js("window.getSelection().toString()")
  let pb = NSPasteboard.general
  pb.clearContents()
  pb.setString("<<empty>>", forType: .string)
  // The Edit menu's Copy sends exactly this to the first responder.
  NSApp.activate(ignoringOtherApps: true)
  d.window.makeKeyAndOrderFront(nil)
  d.web.window?.makeFirstResponder(d.web)
  // Exactly what the Edit menu's Copy sends to the web view (menus.rs: PredefinedMenuItem::copy).
  (d.web as NSObject).perform(Selector(("copy:")), with: nil)
  d.wait(0.8)
  return (selected, pb.string(forType: .string) ?? "<<nil>>")
}

// 1. A pointer drag over part of one message.
if let a = rect(4, 1), let b = rect(4, 22) {
  _ = d.js("window.getSelection().removeAllRanges(), 'ok'")
  d.drag(from: d.viewPoint(a.x + 1, a.y + a.h / 2), to: d.viewPoint(b.x + b.w, b.y + b.h / 2))
  let r = copySelection()
  report["dragPartOfOne.want"] = b.text
  report["dragPartOfOne.selected"] = r.selected
  report["dragPartOfOne.pasteboard"] = r.pasteboard
}

// 2. A pointer drag across two messages.
if let a = rect(4, 1), let b = rect(3, 400) {
  _ = d.js("window.getSelection().removeAllRanges(), 'ok'")
  d.drag(from: d.viewPoint(a.x + 1, a.y + a.h / 2), to: d.viewPoint(b.x + b.w, b.y + b.h / 2))
  let r = copySelection()
  report["dragAcrossTwo.selected"] = r.selected
  report["dragAcrossTwo.pasteboard"] = r.pasteboard
  // A picture of the highlight, so a reviewer can see what the drag selected.
  let shotCfg = WKSnapshotConfiguration()
  var full: NSImage? = nil
  var fullDone = false
  d.web.takeSnapshot(with: shotCfg) { image, _ in full = image; fullDone = true }
  while !fullDone { d.wait(0.05) }
  let tag = ProcessInfo.processInfo.environment["TAG"] ?? "run"
  if let img = full, let tiff = img.tiffRepresentation, let rep = NSBitmapImageRep(data: tiff),
     let png = rep.representation(using: .png, properties: [:]) {
    try? png.write(to: URL(fileURLWithPath: "\(outDir)/panel-\(tag).png"))
  }
}

// 3. A programmatic range across all four, for the order.
_ = d.js("""
(() => { const a = \(prose); const r = document.createRange()
  r.setStartBefore(a[a.length - 4]); r.setEndAfter(a[a.length - 1])
  const s = window.getSelection(); s.removeAllRanges(); s.addRange(r); return 'ok' })()
""")
d.wait(0.3)
let four = copySelection()
report["rangeAcrossFour.selected"] = four.selected
report["rangeAcrossFour.pasteboard"] = four.pasteboard

// 4. Paste the pasteboard into a plain text field on the page.
_ = d.js("""
(() => { const t = document.createElement('textarea'); t.id = 'plainsink'
  t.style.cssText = 'position:fixed;left:20px;top:20px;width:600px;height:140px;z-index:99999'
  document.body.appendChild(t); t.focus(); return 'ok' })()
""")
d.wait(0.3)
NSApp.activate(ignoringOtherApps: true)
d.window.makeKeyAndOrderFront(nil)
d.web.window?.makeFirstResponder(d.web)
(d.web as NSObject).perform(Selector(("paste:")), with: nil)
d.wait(0.8)
report["pastedIntoPlainField"] = d.js("document.getElementById('plainsink').value")
_ = d.js("document.getElementById('plainsink').remove(), 'ok'")

// 5. The composer: type, drag inside it, copy its own text out.
_ = d.js("""
(() => { const t = document.querySelector('.inline-composer textarea')
  const set = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set
  t.focus(); set.call(t, 'a draft the owner is editing'); t.dispatchEvent(new Event('input', { bubbles: true })); return 'ok' })()
""")
d.wait(0.5)
if let f = d.js("(() => { const b = document.querySelector('.inline-composer textarea').getBoundingClientRect(); return JSON.stringify([b.x, b.y, b.width, b.height]) })()").data(using: .utf8),
   let arr = try? JSONSerialization.jsonObject(with: f) as? [Double], arr.count == 4 {
  d.drag(from: d.viewPoint(arr[0] + 4, arr[1] + arr[3] / 2), to: d.viewPoint(arr[0] + 110, arr[1] + arr[3] / 2))
  report["composerDrag"] = d.js("(() => { const t = document.querySelector('.inline-composer textarea'); return t.selectionStart + '..' + t.selectionEnd + ' = ' + JSON.stringify(t.value.slice(t.selectionStart, t.selectionEnd)) })()")
  let c = copySelection()
  report["composerCopy.pasteboard"] = c.pasteboard
  // Is the selection actually painted in the field? Snapshot its rect and count
  // how many pixels carry the theme's selection colour.
  let cfg = WKSnapshotConfiguration()
  cfg.rect = NSRect(x: arr[0], y: arr[1], width: arr[2], height: arr[3])
  var shot: NSImage? = nil
  var shotDone = false
  d.web.takeSnapshot(with: cfg) { image, _ in shot = image; shotDone = true }
  while !shotDone { d.wait(0.05) }
  if let img = shot, let tiff = img.tiffRepresentation, let rep = NSBitmapImageRep(data: tiff) {
    var histogram: [String: Int] = [:]
    for y in 0..<rep.pixelsHigh {
      for x in 0..<rep.pixelsWide {
        if let col = rep.colorAt(x: x, y: y) {
          let key = "\(Int(col.redComponent * 255)),\(Int(col.greenComponent * 255)),\(Int(col.blueComponent * 255))"
          histogram[key, default: 0] += 1
        }
      }
    }
    let top = histogram.sorted { $0.value > $1.value }.prefix(4).map { "\($0.key)x\($0.value)" }.joined(separator: " ")
    report["composerSelectionPixels"] = top
    let tag = ProcessInfo.processInfo.environment["TAG"] ?? "run"
    if let png = rep.representation(using: .png, properties: [:]) {
      try? png.write(to: URL(fileURLWithPath: "\(outDir)/composer-\(tag).png"))
    }
  }
}

// 6. A control in the transcript still activates.
_ = d.js("window.__opened = []; const o = window.open; window.open = (u) => { window.__opened.push(String(u)); return null }; 'ok'")
report["linkClicked"] = d.js("(() => { const b = [...document.querySelectorAll('.router-lines button')].find((x) => (x.textContent || '').includes('#')); if (!b) return 'no link'; b.click(); return b.textContent.trim() })()")
d.wait(0.8)
report["linkOpened"] = d.js("JSON.stringify(window.__opened || [])")
report["buttonSelect"] = d.js("JSON.stringify([...document.querySelectorAll('.router-lines button')].slice(0,4).map((b) => getComputedStyle(b).webkitUserSelect))")

for key in report.keys.sorted() { print("\(key) :: \(report[key]!)") }

// The claim: a pointer drag over the transcript put text on the real pasteboard.
let copied = ["dragPartOfOne.pasteboard", "dragAcrossTwo.pasteboard", "rangeAcrossFour.pasteboard"]
let empty = copied.filter { (report[$0] ?? "<<empty>>").isEmpty || report[$0] == "<<empty>>" || report[$0] == "<<nil>>" }
print("FAILED :: \(empty.isEmpty ? "none" : empty.joined(separator: ", "))")
exit(empty.isEmpty ? 0 : 1)
