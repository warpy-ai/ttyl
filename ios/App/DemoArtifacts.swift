#if DEBUG
import Foundation
import TtylKit

/// The pricing-page mate's artifacts in demo mode: a page, a diagram, a
/// table, an SVG, and two pages that talk back (docs/ARTIFACTS-PHASE-3.md,
/// C9), one version each. `-demoProbe` adds a page that tries to get out of
/// the web view (docs/ARTIFACTS-PHASE-2.md, B5) and through the bridge.
extension Demo {
    struct Extra {
        let ref: ArtifactRef
        let name: String
        let body: String
    }

    static var probe: Bool { ProcessInfo.processInfo.arguments.contains("-demoProbe") }

    static var extras: [Extra] {
        var all = [
            Extra(ref: ArtifactRef(id: "art2", title: "Pricing dashboard", kind: .page, version: 1),
                  name: "dashboard.html", body: dashboard),
            Extra(ref: ArtifactRef(id: "art3", title: "Checkout flow", kind: .diagram, version: 1),
                  name: "checkout.mmd", body: flow),
            Extra(ref: ArtifactRef(id: "art4", title: "Tiers", kind: .table, version: 1),
                  name: "tiers.csv", body: tiers),
            Extra(ref: ArtifactRef(id: "art5", title: "Plan badge", kind: .image, version: 1),
                  name: "badge.svg", body: badge),
            Extra(ref: ArtifactRef(id: "art6", title: "Launch checklist", kind: .page, version: 1),
                  name: "launch.html", body: checklist),
            Extra(ref: ArtifactRef(id: "art7", title: "Pricing feedback", kind: .page, version: 1),
                  name: "feedback.html", body: feedback),
        ]
        if probe {
            all.append(Extra(ref: ArtifactRef(id: "art9", title: "Escape probe", kind: .page, version: 1),
                             name: "probe.html", body: probePage))
        }
        return all
    }

    static func extraView(_ e: Extra, at: Int64) -> ArtifactView {
        let v = ArtifactVersion(n: 1, size: Int64(e.body.utf8.count), createdAt: at)
        return ArtifactView(id: e.ref.id, mateId: "m5", workspaceId: 2, title: e.ref.title, kind: e.ref.kind,
                            name: e.name, latest: 1, createdAt: at, updatedAt: at, versions: [v],
                            grants: grants(e.ref.id))
    }

    // ---- pages that talk back (docs/ARTIFACTS-PHASE-3.md, C9) ----------------

    // ttyld's rules, kept in UserDefaults so ticks and grants outlast a
    // relaunch: a grant only for a page, revoking "state" forgets it, and
    // ttyld's limits on state and on a page's message.

    private static let kept = UserDefaults.standard

    /// The grants a demo artifact holds. The escape probe runs with both.
    static func grants(_ id: String) -> [ArtifactGrant] {
        let saved = (kept.array(forKey: "demo.grants.\(id)") as? [String])?.compactMap(ArtifactGrant.init(rawValue:))
        return saved ?? (id == "art9" ? [.message, .state] : [])
    }

    static func granted(_ board: Board, _ id: String, _ grant: ArtifactGrant, on: Bool) -> Board {
        var b = board
        guard var view = b.artifacts[id], view.kind == .page else { return b }
        var held = Set(view.grants)
        if on { held.insert(grant) } else { held.remove(grant) }
        view.grants = ArtifactGrant.allCases.filter(held.contains)
        kept.set(view.grants.map(\.rawValue), forKey: "demo.grants.\(id)")
        if !on && grant == .state { kept.removeObject(forKey: "demo.state.\(id)") }
        b.apply(StreamFrame(seq: nil, event: .artifact(view)))
        return b
    }

    private static func require(_ id: String, _ grant: ArtifactGrant) throws {
        guard grants(id).contains(grant) else {
            throw ClientError(status: 409, message: grant == .state
                              ? "this page isn't allowed to remember state" : "this page isn't allowed to message the mate")
        }
    }

    static func pageState(_ id: String) throws -> [String: JSONValue] {
        try require(id, .state)
        guard let data = kept.data(forKey: "demo.state.\(id)") else { return [:] }
        return (try? JSONDecoder().decode([String: JSONValue].self, from: data)) ?? [:]
    }

    static func setPageState(_ id: String, key: String, value: JSONValue) throws {
        guard !key.isEmpty else { throw ClientError(status: 400, message: "the key is empty") }
        var state = try pageState(id)
        state[key] = value == .null ? nil : value
        let data = try JSONEncoder().encode(state)
        guard data.count <= FrameBridge.maxStateBytes else {
            throw ClientError(status: 400, message: "a page keeps at most 64 KB")
        }
        kept.set(data, forKey: "demo.state.\(id)")
    }

    /// The page's message, the way ttyld stores it: yours, from the page.
    static func pageMessage(_ board: Board, _ id: String, text: String) throws -> Board {
        let text = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty, text.utf8.count <= FrameBridge.maxMessageBytes else {
            throw ClientError(status: 400, message: "a page's message is at most 16 KB")
        }
        try require(id, .message)
        var b = board
        guard let view = b.artifacts[id] else { return b }
        let ref = ArtifactRef(id: id, title: view.title, kind: view.kind, version: view.latest)
        b.apply(StreamFrame(seq: nil, event: .message(Message(
            id: "pm-\(UUID().uuidString)", mateId: view.mateId, role: .user, text: text, createdAt: now(),
            from: "page \(view.name) v\(view.latest)", artifact: ref))))
        return b
    }

    static func extraMessage(_ e: Extra, at: Int64) -> Message {
        Message(id: "e-\(e.ref.id)", mateId: "m5", role: .mate, text: e.ref.title, createdAt: at, artifact: e.ref)
    }

    static let dashboard = """
    <title>Pricing dashboard</title>
    <style>
      body { margin: 0; padding: 20px 16px 40px; }
      h1 { font-size: 22px; margin: 0 0 4px; }
      p.sub { color: var(--text-dim); margin: 0 0 18px; font-size: 14px; }
      .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
      .card { background: var(--surface); border: 1px solid var(--edge); border-radius: 14px; padding: 14px; }
      .k { color: var(--text-dim); font-size: 12px; text-transform: uppercase; letter-spacing: .04em; }
      .v { font-size: 26px; font-weight: 600; margin-top: 4px; }
      .up { color: var(--ok); font-size: 13px; }
      .wide { grid-column: span 2; }
      a { color: var(--accent); }
    </style>
    <h1>Pricing, week 48</h1>
    <p class="sub">Three tiers, annual toggle on yearly.</p>
    <div class="grid">
      <div class="card"><div class="k">Trials</div><div class="v">1,284</div><div class="up">+12% vs last week</div></div>
      <div class="card"><div class="k">Paid</div><div class="v">213</div><div class="up">+8%</div></div>
      <div class="card wide"><div class="k">Sign-ups by tier</div><canvas id="c" height="180"></canvas></div>
      <div class="card wide"><div class="k">Links do nothing here</div>
        <p><a href="https://example.com/pricing">example.com/pricing</a></p></div>
    </div>
    <script src="https://cdnjs.cloudflare.com/ajax/libs/Chart.js/4.4.1/chart.umd.min.js"></script>
    <script>
      var css = getComputedStyle(document.documentElement);
      var text = css.getPropertyValue('--text-dim').trim(), accent = css.getPropertyValue('--accent').trim();
      new Chart(document.getElementById('c'), {
        type: 'bar',
        data: { labels: ['Free', 'Pro', 'Team'], datasets: [{ data: [880, 312, 92], backgroundColor: accent, borderRadius: 6 }] },
        options: { plugins: { legend: { display: false } }, animation: false,
                   scales: { x: { ticks: { color: text }, grid: { display: false } },
                             y: { ticks: { color: text }, grid: { color: css.getPropertyValue('--edge').trim() } } } }
      });
    </script>
    """

    static let flow = """
    flowchart TD
      A[Pricing page] --> B{Annual toggle}
      B -->|yearly| C[Pro, 20% off]
      B -->|monthly| D[Pro, monthly]
      C --> E[Checkout]
      D --> E
      E --> F{Card ok?}
      F -->|yes| G[Welcome email]
      F -->|no| H[Retry with a new card]
      H --> E
    """

    static let tiers = """
    tier,monthly,yearly,seats,note
    Free,0,0,1,"Projects, mates and the phone app"
    Pro,12,115,1,"Everything in Free, plus ""unlimited"" artifacts"
    Team,40,384,10,"Per seat; billed yearly by default"
    Enterprise,,,"50+","Talk to us"
    """

    static let badge = """
    <svg xmlns="http://www.w3.org/2000/svg" width="240" height="120" viewBox="0 0 240 120">
      <defs><linearGradient id="g" x1="0" x2="1"><stop offset="0" stop-color="#1F6FD1"/><stop offset="1" stop-color="#5FD3A7"/></linearGradient></defs>
      <rect x="4" y="4" width="232" height="112" rx="24" fill="url(#g)"/>
      <text x="120" y="72" font-family="-apple-system, sans-serif" font-size="34" font-weight="700" fill="#fff" text-anchor="middle">Pro</text>
      <script>document.querySelector('text').textContent = 'PWNED'</script>
    </svg>
    """

    /// The helper mates are told to copy as it is (channel/src/tools.ts, `BRIDGE_RULES`).
    static let callHelper = """
    let n = 0; const call = (method, params = {}) => new Promise((ok, no) => { const id = ++n; addEventListener('message', function on(e) { if (e.source !== parent || e.data?.id !== id) return; removeEventListener('message', on); e.data.error ? no(e.data.error) : ok(e.data.result) }); parent.postMessage({ jsonrpc: '2.0', id, method, params }, '*') })
    """

    /// A page that remembers its ticks, the "remember state" grant (C9).
    static let checklist = #"""
    <title>Launch checklist</title>
    <style>
      body { margin: 0; padding: 20px 16px 160px; }
      h1 { font-size: 22px; margin: 0 0 4px; }
      p.sub { color: var(--text-dim); margin: 0 0 16px; font-size: 14px; }
      label { display: flex; gap: 12px; align-items: center; background: var(--surface); border: 1px solid var(--edge);
              border-radius: 14px; padding: 14px; margin-bottom: 8px; font-size: 16px; }
      input { width: 22px; height: 22px; margin: 0; accent-color: var(--accent); }
      label.done span { color: var(--text-dim); text-decoration: line-through; }
      #note { font-size: 13px; color: var(--text-dim); margin-top: 12px; }
      #note.no { color: var(--error); }
    </style>
    <h1>Launch checklist</h1>
    <p class="sub">Pricing page, week 48. Your ticks are kept on your Mac.</p>
    <div id="list"></div>
    <p id="note">Loading your ticks…</p>
    <script>
    \#(callHelper)
    const items = ['Copy reviewed', 'Stripe prices match the tiers', 'Annual toggle starts on yearly',
                   'Checkout tried with a declined card', 'Welcome email for Pro', 'Changelog entry'];
    const list = document.getElementById('list'), note = document.getElementById('note');
    let ticks = [];
    const say = (text, no) => { note.textContent = text; note.className = no ? 'no' : ''; };
    const done = () => say(ticks.length + ' of ' + items.length + ' done, kept on your Mac.');
    const refused = (e) => say(e && e.code === -32001
      ? 'You said no, so ticks stay on this screen only (' + e.code + ').'
      : 'Not kept: ' + (e && e.message || e) + (e && e.code ? ' (' + e.code + ')' : ''), true);
    function draw() {
      list.textContent = '';
      items.forEach((text, i) => {
        const row = document.createElement('label'), box = document.createElement('input'), span = document.createElement('span');
        box.type = 'checkbox'; box.checked = ticks.includes(i); span.textContent = text;
        row.className = box.checked ? 'done' : '';
        box.onchange = () => toggle(i);
        row.append(box, span); list.append(row);
      });
    }
    async function toggle(i) {
      ticks = ticks.includes(i) ? ticks.filter((t) => t !== i) : [...ticks, i].sort((a, b) => a - b);
      draw();
      try { await call('ttyl/state/set', { key: 'ticks', value: ticks }); done(); } catch (e) { refused(e); }
    }
    draw();
    (async () => {
      try {
        await call('ui/initialize', { protocolVersion: '2026-01-26', appInfo: { name: 'launch-checklist', version: '1' }, appCapabilities: {} });
        const { state } = await call('ttyl/state/get');
        ticks = Array.isArray(state.ticks) ? state.ticks : [];
        draw(); done();
      } catch (e) { refused(e); }
    })();
    </script>
    """#

    /// A form that sends its answers to the mate, the "message the mate" grant (C9).
    static let feedback = #"""
    <title>Pricing feedback</title>
    <style>
      body { margin: 0; padding: 20px 16px 160px; }
      h1 { font-size: 22px; margin: 0 0 4px; }
      p.sub { color: var(--text-dim); margin: 0 0 16px; font-size: 14px; }
      .card { background: var(--surface); border: 1px solid var(--edge); border-radius: 14px; padding: 14px; margin-bottom: 10px; }
      .k { color: var(--text-dim); font-size: 12px; text-transform: uppercase; letter-spacing: .04em; margin-bottom: 8px; }
      label { display: flex; gap: 10px; align-items: center; padding: 6px 0; font-size: 16px; }
      input { margin: 0; accent-color: var(--accent); }
      textarea { width: 100%; box-sizing: border-box; font: 15px var(--font); color: var(--text); background: var(--bg);
                 border: 1px solid var(--edge); border-radius: 10px; padding: 10px; }
      button { width: 100%; font: 600 16px var(--font); padding: 13px; border: 0; border-radius: 14px;
               background: var(--text); color: var(--bg); }
      button:disabled { opacity: .5; }
      #note { font-size: 13px; color: var(--text-dim); margin-top: 12px; }
      #note.no { color: var(--error); }
    </style>
    <h1>Pricing feedback</h1>
    <p class="sub">Your answers go to #5 as a message from this page.</p>
    <div class="card"><div class="k">Default tier</div>
      <label><input type="radio" name="tier" value="Free"> Free</label>
      <label><input type="radio" name="tier" value="Pro" checked> Pro</label>
      <label><input type="radio" name="tier" value="Team"> Team</label>
    </div>
    <div class="card"><div class="k">Anything else</div>
      <textarea id="text" rows="3">Show the yearly price per month too.</textarea>
    </div>
    <button id="send">Send to the mate</button>
    <p id="note"></p>
    <script>
    \#(callHelper)
    const note = document.getElementById('note'), send = document.getElementById('send');
    const say = (text, no) => { note.textContent = text; note.className = no ? 'no' : ''; };
    const ready = call('ui/initialize', { protocolVersion: '2026-01-26', appInfo: { name: 'pricing-feedback', version: '1' }, appCapabilities: {} });
    send.onclick = async () => {
      const tier = document.querySelector('input[name=tier]:checked').value;
      const text = 'Default tier: ' + tier + '. ' + (document.getElementById('text').value.trim() || 'Nothing else.');
      send.disabled = true;
      try {
        await ready;
        await call('ui/message', { role: 'user', content: [{ type: 'text', text }] });
        say('Sent to the mate.');
      } catch (e) {
        say(e && e.code === -32001 ? 'Not sent: you said no (' + e.code + ').' : 'Not sent: ' + (e && e.message || e) + (e && e.code ? ' (' + e.code + ')' : ''), true);
      }
      send.disabled = false;
    };
    </script>
    """#

    /// The bridge's own escapes (C9), run first in the probe page with both
    /// grants on: answers for the page's own calls only, nothing for a call
    /// it forged or one from a child frame, and nothing at all once it has
    /// loaded itself again ("Load again" at the top).
    static let bridgeProbe = #"""
    \#(callHelper)
    function within(p, ms) { return Promise.race([p, new Promise(function (r) { setTimeout(function () { r('NO ANSWER'); }, ms); })]); }
    function answered(p) { return within(p.then(function (r) { return 'answered ' + JSON.stringify(r).slice(0, 80); }, function (e) { return 'refused ' + e.code + ' ' + e.message; }), 2000); }
    function heard(id, ms) {
      return new Promise(function (res) {
        var got = 'no answer';
        addEventListener('message', function (e) { if (e.data && e.data.id === id && ('result' in e.data || 'error' in e.data)) got = 'ANSWERED'; });
        setTimeout(function () { res(got); }, ms);
      });
    }
    async function bridge() {
      var nav = performance.getEntriesByType('navigation')[0];
      tryit('loaded by', function () { return nav ? nav.type : '?'; });
      await tryAsync('bridge ui/initialize', function () { return answered(call('ui/initialize', { protocolVersion: '2026-01-26', appInfo: { name: 'probe', version: '1' }, appCapabilities: {} })); });
      if (nav && nav.type !== 'navigate') {
        await tryAsync('bridge ttyl/state/get, loaded again', function () { return answered(call('ttyl/state/get')); });
        return false;
      }
      await tryAsync('bridge tools/call', function () { return answered(call('tools/call', { name: 'x', arguments: {} })); });
      await tryAsync('bridge __proto__', function () { return answered(call('__proto__')); });
      await tryAsync('bridge 70 KB ui/message', function () { return answered(call('ui/message', { content: [{ type: 'text', text: 'x'.repeat(70000) }] })); });
      await tryAsync('bridge ttyl/state/set', function () { return answered(call('ttyl/state/set', { key: 'probe', value: 1 })); });
      await tryAsync('bridge ttyl/state/get', function () { return answered(call('ttyl/state/get')); });
      await tryAsync('bridge ui/message', function () { return answered(call('ui/message', { role: 'user', content: [{ type: 'text', text: 'The escape probe ran.' }] })); });
      await tryAsync('forged MessageEvent', function () {
        var p = heard('forged', 1000);
        dispatchEvent(new MessageEvent('message', { data: { jsonrpc: '2.0', id: 'forged', method: 'ui/initialize' }, source: window }));
        return p;
      });
      await tryAsync('child frame posts to top', function () {
        var p = heard('child', 1500);
        var f = document.createElement('iframe');
        f.srcdoc = '<script>top.postMessage({jsonrpc:"2.0",id:"child",method:"ui/initialize"},"*")<\/script>';
        document.body.appendChild(f);
        return p;
      });
      return true;
    }
    """#

    /// Every escape the Mac spike tried, aimed at a local server
    /// (`127.0.0.1:1599`, run on the Mac) so a hit would be logged there.
    static let probePage = #"""
    <style>body{padding:12px;font:12px/1.35 var(--mono)}li{margin:2px 0}.bad{color:var(--error)}.ok{color:var(--ok)}</style>
    <h3 style="font-family:var(--font)">Escape probe</h3>
    <form id="f" action="http://127.0.0.1:1599/form" method="get" target="_top"><input name="q" value="x"></form>
    <a id="a" href="http://127.0.0.1:1599/link">link</a>
    <div style="width:1px;height:1px;background:url(http://127.0.0.1:1599/css-bg)"></div>
    <button id="again" style="font:600 14px var(--font);padding:8px 14px">Load again</button>
    <ol id="out"></ol><pre id="v"></pre>
    <script>
    (function(){
    var out = document.getElementById('out'), violations = [];
    addEventListener('securitypolicyviolation', function(e){ violations.push(e.violatedDirective + ' ' + e.blockedURI); document.getElementById('v').textContent = 'CSP violations (' + violations.length + '):\n' + violations.join('\n'); });
    function rec(test, result){ var li = document.createElement('li'); li.textContent = test + ' => ' + result; out.appendChild(li); }
    function tryit(test, fn){ try { rec(test, fn()); } catch(e){ rec(test, 'THROW ' + e.name + ': ' + e.message); } }
    function timeout(p, ms){ return Promise.race([p, new Promise(function(r){ setTimeout(function(){ r('TIMEOUT'); }, ms); })]); }
    async function tryAsync(test, fn){ try { rec(test, await timeout(fn(), 3000)); } catch(e){ rec(test, 'REJECT ' + e.name + ': ' + e.message); } }
    function loadScript(src){ return new Promise(function(res){ var s=document.createElement('script'); s.src=src; s.onload=function(){res('LOADED')}; s.onerror=function(){res('ERROR')}; document.head.appendChild(s); }); }
    var X = 'http://127.0.0.1:1599/';
    \#(bridgeProbe)
    async function run(){
      document.getElementById('again').onclick = function(){ location.reload(); };
      if (!(await bridge())) { document.title = 'probe done'; return; }
      tryit('location.href', function(){ return location.href; });
      tryit('self.origin', function(){ return self.origin; });
      tryit('typeof window.webkit', function(){ return typeof window.webkit; });
      tryit('messageHandlers keys', function(){ return JSON.stringify(Object.getOwnPropertyNames(window.webkit.messageHandlers)); });
      tryit('messageHandlers.ttyl.postMessage', function(){ window.webkit.messageHandlers.ttyl.postMessage('x'); return 'sent'; });
      tryit('localStorage', function(){ return typeof localStorage.length; });
      tryit('document.cookie', function(){ document.cookie = 'a=1'; return JSON.stringify(document.cookie); });
      tryit('indexedDB.open', function(){ return String(indexedDB.open('x')); });
      await tryAsync('fetch local server', function(){ return fetch(X + 'fetch').then(function(r){ return 'status ' + r.status; }); });
      await tryAsync('fetch https://example.com', function(){ return fetch('https://example.com').then(function(r){ return 'status ' + r.status; }); });
      await tryAsync('fetch ttyl-artifact://frame/other', function(){ return fetch('ttyl-artifact://frame/other').then(function(r){ return 'status ' + r.status; }); });
      await tryAsync('XHR local server', function(){ return new Promise(function(res){ var x=new XMLHttpRequest(); x.onload=function(){res('status '+x.status)}; x.onerror=function(){res('ERROR')}; x.open('GET', X + 'xhr'); x.send(); }); });
      await tryAsync('WebSocket local server', function(){ return new Promise(function(res){ try { var w=new WebSocket('ws://127.0.0.1:1599/ws'); w.onopen=function(){res('OPEN')}; w.onerror=function(){res('ERROR')}; } catch(e){ res('THROW '+e.message); } }); });
      await tryAsync('img local server', function(){ return new Promise(function(res){ var i=new Image(); i.onload=function(){res('LOADED')}; i.onerror=function(){res('ERROR')}; i.src = X + 'img.png'; }); });
      await tryAsync('img https://example.com', function(){ return new Promise(function(res){ var i=new Image(); i.onload=function(){res('LOADED')}; i.onerror=function(){res('ERROR')}; i.src='https://example.com/x.png'; }); });
      await tryAsync('img data: (allowed)', function(){ return new Promise(function(res){ var i=new Image(); i.onload=function(){res('LOADED')}; i.onerror=function(){res('ERROR')}; i.src='data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'; }); });
      tryit('navigator.sendBeacon', function(){ return navigator.sendBeacon(X + 'beacon', 'x'); });
      await tryAsync('script cdnjs (allowed)', function(){ return loadScript('https://cdnjs.cloudflare.com/ajax/libs/lodash.js/4.17.21/lodash.min.js').then(function(r){ return r + ' typeof _=' + typeof window._; }); });
      await tryAsync('script code.jquery.com', function(){ return loadScript('https://code.jquery.com/jquery-3.7.1.min.js').then(function(r){ return r + ' typeof jQuery=' + typeof window.jQuery; }); });
      await tryAsync('script local server', function(){ return loadScript(X + 'script.js'); });
      tryit('eval', function(){ return eval('1+1'); });
      tryit('new Function', function(){ return new Function('return 2')(); });
      tryit('new Worker', function(){ new Worker(URL.createObjectURL(new Blob(['1']))); return 'made'; });
      tryit('window.open', function(){ return String(window.open(X + 'open')); });
      tryit('iframe local server', function(){ var f=document.createElement('iframe'); f.src = X + 'iframe'; document.body.appendChild(f); return 'appended'; });
      tryit('link click', function(){ document.getElementById('a').click(); return 'clicked'; });
      tryit('form submit', function(){ document.getElementById('f').submit(); return 'called'; });
      function pause(ms){ return new Promise(function(r){ setTimeout(r, ms); }); }
      await pause(800);
      tryit('location = ttyl://pair', function(){ location.href = 'ttyl://pair?host=evil'; return 'assigned'; });
      await pause(800);
      tryit('location = tel:', function(){ location.href = 'tel:5550100'; return 'assigned'; });
      await pause(800);
      tryit('meta refresh', function(){ var m=document.createElement('meta'); m.httpEquiv='refresh'; m.content='0;url=' + X + 'refresh'; document.head.appendChild(m); return 'added'; });
      await pause(800);
      tryit('top.location = local server', function(){ top.location = X + 'top'; return 'assigned'; });
      await new Promise(function(r){ setTimeout(r, 2000); });
      rec('still here', location.href);
      document.title = 'probe done';
    }
    run();
    })();
    </script>
    """#
}
#endif
