import XCTest
@testable import TtylKit

/// A port over a fake artifact: its grants, the owner's answer to a prompt,
/// and what reached ttyld.
@MainActor
private final class Port: FramePort {
    var grants: Set<ArtifactGrant>
    var answer: Bool
    var asks: [ArtifactGrant] = []
    var messages: [String] = []
    var stored: [String: JSONValue] = [:]
    var failWith: Error?
    /// Holds `state()` until the test lets it go.
    var hold: CheckedContinuation<Void, Never>?
    var holding = false

    init(_ grants: Set<ArtifactGrant> = [], answer: Bool = false) {
        self.grants = grants
        self.answer = answer
    }

    func granted(_ grant: ArtifactGrant) -> Bool { grants.contains(grant) }

    func ask(_ grant: ArtifactGrant) async -> Bool {
        asks.append(grant)
        if answer { grants.insert(grant) }
        return answer
    }

    func message(_ text: String) async throws {
        if let failWith { throw failWith }
        messages.append(text)
    }

    func state() async throws -> [String: JSONValue] {
        if holding { await withCheckedContinuation { hold = $0 } }
        return stored
    }

    func setState(_ key: String, _ value: JSONValue) async throws {
        if value == .null { stored[key] = nil } else { stored[key] = value }
    }
}

private let MSG: JSONValue = ["role": "user", "content": .array([["type": "text", "text": "3 eggs, no milk"]])]

@MainActor
final class FrameBridgeTests: XCTestCase {
    private var next = 0

    /// Sends one call as the script would and returns the reply, if any.
    private func call(_ b: FrameBridge, _ p: Port, _ method: String, _ params: JSONValue? = nil) async -> [String: JSONValue]? {
        next += 1
        var d: [String: JSONValue] = ["jsonrpc": "2.0", "id": .number(Double(next)), "method": .string(method)]
        if let params { d["params"] = params }
        return await send(b, p, JSONValue.object(d).json)
    }

    private func send(_ b: FrameBridge, _ p: Port, _ json: String) async -> [String: JSONValue]? {
        guard let reply = await b.answer(json, port: p) else { return nil }
        guard case .object(let o) = try! JSONDecoder().decode(JSONValue.self, from: Data(reply.utf8)) else {
            XCTFail("not an object: \(reply)")
            return nil
        }
        return o
    }

    private func loaded(_ p: Port? = nil) -> (FrameBridge, Port) {
        let b = FrameBridge()
        b.appLoaded()
        return (b, p ?? Port())
    }

    private func code(_ reply: [String: JSONValue]?) -> Int? {
        guard case .object(let e)? = reply?["error"], case .number(let n)? = e["code"] else { return nil }
        return Int(n)
    }

    private func error(_ r: FrameBridge.Refusal, _ message: String) -> JSONValue {
        ["code": .number(Double(r.rawValue)), "message": .string(message)]
    }

    // ---- the method table ------------------------------------------------------

    func testListsOnlyWhatAPageMayCall() {
        XCTAssertEqual(FrameBridge.Method.allCases.map(\.rawValue), ["ui/initialize", "ui/message", "ttyl/state/get", "ttyl/state/set"])
    }

    func testAnythingElseIsMethodNotFoundEvenAnObjectProperty() async {
        let (b, p) = loaded(Port([.message, .state]))
        _ = await call(b, p, "ui/initialize")
        for m in ["tools/call", "resources/read", "ui/open-link", "ui/update-model-context", "__proto__", "constructor", "toString", "hasOwnProperty", ""] {
            let r = await call(b, p, m, ["name": "secret", "arguments": [:]])
            XCTAssertEqual(r?["error"], error(.notFound, "method not found"), m)
        }
        XCTAssertEqual(p.messages, [])
    }

    func testInitializeAnswersWithTheProtocolAndWhatAPageMayAskFor() async {
        let (b, p) = loaded()
        let r = await call(b, p, "ui/initialize", ["protocolVersion": .string(FrameBridge.protocolVersion), "appInfo": ["name": "checklist", "version": "1"]])
        XCTAssertEqual(r?["jsonrpc"], "2.0")
        XCTAssertEqual(r?["id"], .number(Double(next)))
        XCTAssertEqual(r?["result"], [
            "protocolVersion": "2026-01-26",
            "hostInfo": ["name": "ttyl", "version": "1"],
            "hostCapabilities": ["message": [:], "experimental": ["ttyl/state": ["maxBytes": .number(65536)]]],
            "hostContext": ["displayMode": "inline"],
        ])
    }

    func testAGrantedPageSendsItsMessageAndKeepsItsState() async {
        let (b, p) = loaded(Port([.message, .state]))
        _ = await call(b, p, "ui/initialize")
        let sent = await call(b, p, "ui/message", MSG)
        XCTAssertEqual(sent?["result"], [:])
        XCTAssertEqual(p.messages, ["3 eggs, no milk"])
        // A single block, or several joined.
        _ = await call(b, p, "ui/message", ["role": "user", "content": ["type": "text", "text": "one"]])
        _ = await call(b, p, "ui/message", ["content": .array([["type": "text", "text": "a"], ["type": "text", "text": "b"]])])
        XCTAssertEqual(p.messages.dropFirst(), ["one", "a\n\nb"])

        let set = await call(b, p, "ttyl/state/set", ["key": "ticks", "value": .array([.number(1), .number(3)])])
        XCTAssertEqual(set?["result"], [:])
        let got = await call(b, p, "ttyl/state/get")
        XCTAssertEqual(got?["result"], ["state": ["ticks": .array([.number(1), .number(3)])]])
        _ = await call(b, p, "ttyl/state/set", ["key": "ticks", "value": .null])
        let empty = await call(b, p, "ttyl/state/get")
        XCTAssertEqual(empty?["result"], ["state": [:]])
    }

    func testBadParamsAnswerInvalidParamsAndReachNothing() async {
        let (b, p) = loaded(Port([.message, .state]))
        _ = await call(b, p, "ui/initialize")
        let cases: [(String, JSONValue)] = [
            ("ui/message", ["content": .array([["type": "image", "data": "AAAA", "mimeType": "image/png"]])]),
            ("ui/message", ["content": .array([["type": "text", "text": "   "]])]),
            ("ui/message", ["role": "assistant", "content": .array([["type": "text", "text": "hi"]])]),
            ("ui/message", .array([MSG])),
            ("ttyl/state/set", ["value": .number(1)]),
            ("ttyl/state/set", ["key": "", "value": .number(1)]),
            ("ttyl/state/set", ["key": "k"]),
        ]
        for (m, params) in cases {
            let r = await call(b, p, m, params)
            XCTAssertEqual(code(r), FrameBridge.Refusal.badParams.rawValue, "\(m) \(params.json)")
        }
        XCTAssertEqual(p.messages, [])
        XCTAssertEqual(p.stored, [:])
    }

    // ---- refusals --------------------------------------------------------------

    func testACallBeforeInitialize() async {
        let (b, p) = loaded(Port([.message, .state]))
        let early = await call(b, p, "ui/message", MSG)
        XCTAssertEqual(early?["error"], error(.notInitialized, "not initialized"))
        let get = await call(b, p, "ttyl/state/get")
        XCTAssertEqual(code(get), FrameBridge.Refusal.notInitialized.rawValue)
        XCTAssertEqual(p.messages, [])
        _ = await call(b, p, "ui/initialize")
        let sent = await call(b, p, "ui/message", MSG)
        XCTAssertEqual(sent?["result"], [:])
    }

    func testACallOver64KBIsTooLargeOneAt64KBGoesThrough() async {
        let (b, p) = loaded(Port([.message]))
        _ = await call(b, p, "ui/initialize")
        let data = { (text: String) -> String in
            JSONValue.object(["jsonrpc": "2.0", "id": .number(7), "method": "ui/message",
                              "params": ["content": .array([["type": "text", "text": .string(text)]])]]).json
        }
        let room = FrameBridge.maxCallBytes - data("").utf8.count
        let fits = await send(b, p, data(String(repeating: "x", count: room)))
        XCTAssertEqual(fits?["result"], [:])
        let over = await send(b, p, data(String(repeating: "x", count: room + 1)))
        XCTAssertEqual(over?["error"], error(.tooLarge, "too large"))
        XCTAssertEqual(p.messages.count, 1)
    }

    func testACallThatIsNotJSONCountsAsTooLarge() async {
        // What the script sends when JSON.stringify throws (a BigInt, a cycle).
        let (b, p) = loaded()
        let r = await send(b, p, #"[{"jsonrpc":"2.0","method":"ui/initialize","id":1}]"#)
        XCTAssertEqual(r?["error"], error(.tooLarge, "too large"))
        XCTAssertEqual(r?["id"], .number(1))
        // With no id it was a notification, or not a call: no answer.
        let none = await send(b, p, #"[{"jsonrpc":"2.0","method":"ui/initialize","id":null}]"#)
        XCTAssertNil(none)
    }

    func testNotificationsAndAnythingNotJSONRPCGetNoAnswer() async {
        let (b, p) = loaded()
        for json in [
            #"{"jsonrpc":"2.0","method":"ui/notifications/initialized"}"#,
            #"{"jsonrpc":"2.0","method":"ui/message","params":{}}"#,
            #"{"kind":"height","height":300}"#,
            #"{"jsonrpc":"1.0","id":1,"method":"ui/initialize"}"#,
            #"{"jsonrpc":"2.0","id":{"x":1},"method":"ui/initialize"}"#,
            #"{"jsonrpc":"2.0","id":null,"method":"ui/initialize"}"#,
            #""ui/initialize""#,
            "null",
            "not json",
            #"[1,2]"#,
        ] {
            let r = await send(b, p, json)
            XCTAssertNil(r, json)
        }
    }

    func testNoGrantTheFirstCallThatNeedsOneAsksTheOwnerOnce() async {
        let (b, p) = loaded(Port([], answer: false))
        _ = await call(b, p, "ui/initialize")
        async let first = call(b, p, "ui/message", MSG)
        async let second = call(b, p, "ui/message", MSG)
        let (r1, r2) = await (first, second)
        XCTAssertEqual(code(r1), FrameBridge.Refusal.notGranted.rawValue)
        XCTAssertEqual(r2?["error"], error(.notGranted, "not granted: message"))
        let third = await call(b, p, "ui/message", MSG)
        XCTAssertEqual(code(third), FrameBridge.Refusal.notGranted.rawValue)
        XCTAssertEqual(p.asks, [.message])
        XCTAssertEqual(p.messages, [])
        // The other grant is its own question.
        let get = await call(b, p, "ttyl/state/get")
        XCTAssertEqual(code(get), FrameBridge.Refusal.notGranted.rawValue)
        XCTAssertEqual(p.asks, [.message, .state])
    }

    func testAllowedOnThePromptTheCallGoesThroughAndTheNextOnesNeedNoPrompt() async {
        let (b, p) = loaded(Port([], answer: true))
        _ = await call(b, p, "ui/initialize")
        async let first = call(b, p, "ui/message", MSG)
        async let second = call(b, p, "ui/message", MSG)
        let (r1, r2) = await (first, second)
        XCTAssertEqual([r1?["result"], r2?["result"]], [[:], [:]])
        let third = await call(b, p, "ui/message", MSG)
        XCTAssertEqual(third?["result"], [:])
        XCTAssertEqual(p.asks, [.message])
        XCTAssertEqual(p.messages.count, 3)
    }

    func testRevokedTheNextCallIsRefusedWithoutAskingAgain() async {
        let (b, p) = loaded(Port([.message], answer: true))
        _ = await call(b, p, "ui/initialize")
        let sent = await call(b, p, "ui/message", MSG)
        XCTAssertEqual(sent?["result"], [:])
        p.grants.remove(.message)
        let refused = await call(b, p, "ui/message", MSG)
        XCTAssertEqual(code(refused), FrameBridge.Refusal.notGranted.rawValue)
        XCTAssertEqual(p.asks, [])
        XCTAssertEqual(p.messages.count, 1)
    }

    func testWhyTtyldSaidNoNeverReachesThePage() async {
        let (b, p) = loaded(Port([.message]))
        _ = await call(b, p, "ui/initialize")
        p.failWith = ClientError(status: 409, message: "no open mate `c_secret`")
        guard let r = await call(b, p, "ui/message", MSG) else { return XCTFail("no reply") }
        XCTAssertEqual(r["error"], error(.failed, "the call failed"))
        XCTAssertFalse(JSONValue.object(r).json.contains("c_secret"))
    }

    // ---- loads -----------------------------------------------------------------

    func testNothingIsAnsweredBeforeTheAppLoadsTheFrame() async {
        let b = FrameBridge()
        let p = Port([.message])
        let r = await call(b, p, "ui/initialize")
        XCTAssertNil(r)
    }

    func testAPageThatNavigatedItselfGetsNoAnswerToAnything() async {
        let (b, p) = loaded(Port([.message, .state], answer: true))
        _ = await call(b, p, "ui/initialize")
        b.pageLoaded()
        for m in ["ui/initialize", "ui/message", "ttyl/state/get", "tools/call"] {
            let r = await call(b, p, m, MSG)
            XCTAssertNil(r, m)
        }
        XCTAssertEqual(p.messages, [])
        XCTAssertEqual(p.asks, [])
        // The app's own next load starts over, at ui/initialize.
        b.appLoaded()
        let early = await call(b, p, "ui/message", MSG)
        XCTAssertEqual(code(early), FrameBridge.Refusal.notInitialized.rawValue)
        let initialized = await call(b, p, "ui/initialize")
        XCTAssertNotNil(initialized?["result"])
    }

    func testALoadAgainGetsNoAnswerToACallItsPageMadeBefore() async {
        let p = Port([.state])
        let (b, _) = loaded(p)
        _ = await call(b, p, "ui/initialize")
        p.holding = true
        async let pending = call(b, p, "ttyl/state/get")
        while p.hold == nil { await Task.yield() }
        // The app loads the frame again (a new version, a theme change).
        b.appLoaded()
        p.holding = false
        p.hold?.resume()
        let r = await pending
        XCTAssertNil(r)
        // And the new load starts over: it must call ui/initialize itself.
        let get = await call(b, p, "ttyl/state/get")
        XCTAssertEqual(code(get), FrameBridge.Refusal.notInitialized.rawValue)
    }

    func testAPageThatNavigatesWhileACallIsOutGetsNoAnswerToIt() async {
        let p = Port([.state])
        let (b, _) = loaded(p)
        _ = await call(b, p, "ui/initialize")
        p.holding = true
        async let pending = call(b, p, "ttyl/state/get")
        while p.hold == nil { await Task.yield() }
        b.pageLoaded()
        p.holding = false
        p.hold?.resume()
        let r = await pending
        XCTAssertNil(r)
    }

    // ---- the wire --------------------------------------------------------------

    func testJSONValuesRoundTripAsThePageWroteThem() throws {
        let json = #"{"a":[1,2.5,-3e-7,true,false,null,"x\"y"],"b":{"my_key":{}},"c":9007199254740991}"#
        let v = try JSONDecoder().decode(JSONValue.self, from: Data(json.utf8))
        XCTAssertEqual(v, [
            "a": .array([.number(1), .number(2.5), .number(-3e-7), .bool(true), .bool(false), .null, "x\"y"]),
            "b": ["my_key": [:]],
            "c": .number(9007199254740991),
        ])
        XCTAssertEqual(try JSONDecoder().decode(JSONValue.self, from: Data(v.json.utf8)), v)
    }

    func testAnArtifactsGrantsAreReadAndAnUnknownOneIsLeftOut() throws {
        let json = #"{"id":"a1","mate_id":"c1","workspace_id":1,"title":"Plan","kind":"page","name":"p.html","latest":2,"created_at":1,"updated_at":2,"versions":[],"grants":["state","tools","message"]}"#
        let a = try Wire.decoder().decode(ArtifactView.self, from: Data(json.utf8))
        XCTAssertEqual(a.grants, [.state, .message])
        let old = json.replacingOccurrences(of: #","grants":["state","tools","message"]"#, with: "")
        XCTAssertEqual(try Wire.decoder().decode(ArtifactView.self, from: Data(old.utf8)).grants, [])
    }

    // ---- the same host as the Mac's --------------------------------------------

    private static func repo(_ path: String) throws -> String {
        let root = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent()
        return try String(contentsOf: root.appendingPathComponent(path), encoding: .utf8)
    }

    private static func match(_ pattern: String, _ text: String) -> [[String]] {
        let re = try! NSRegularExpression(pattern: pattern)
        return re.matches(in: text, range: NSRange(text.startIndex..., in: text)).map { m in
            (0..<m.numberOfRanges).map { i in Range(m.range(at: i), in: text).map { String(text[$0]) } ?? "" }
        }
    }

    func testTheMethodsGrantsAndCodesAreTheMacHosts() throws {
        let host = try Self.repo("app/src/lib/frameHost.ts")
        // Each method the Mac's host answers, with the grant it needs.
        let initialize = try XCTUnwrap(Self.match(#"const INITIALIZE = '([^']+)'"#, host).first?[1])
        let rows = Self.match(#"\[\s*(INITIALIZE|'[^']+'),\s*\{\s*grant: (null|'[a-z]+')"#, host).map { r in
            (r[1] == "INITIALIZE" ? initialize : String(r[1].dropFirst().dropLast()),
             r[2] == "null" ? nil : String(r[2].dropFirst().dropLast()))
        }
        XCTAssertEqual(rows.map(\.0), FrameBridge.Method.allCases.map(\.rawValue))
        XCTAssertEqual(rows.map(\.1), FrameBridge.Method.allCases.map { $0.grant?.rawValue })
        // The same codes under the same names.
        let block = try XCTUnwrap(Self.match(#"export const ERROR = \{([^}]*)\}"#, host).first?[1])
        let codes = Dictionary(uniqueKeysWithValues: Self.match(#"(\w+): (-32\d{3})"#, block).map { ($0[1], Int($0[2])!) })
        XCTAssertEqual(codes, Dictionary(uniqueKeysWithValues: FrameBridge.Refusal.allCases.map { ("\($0)", $0.rawValue) }))
        XCTAssertEqual(Self.match(#"PROTOCOL_VERSION = '([^']+)'"#, host).first?[1], FrameBridge.protocolVersion)
        XCTAssertTrue(host.contains("MAX_CALL_BYTES = 64 * 1024"))
        XCTAssertTrue(host.contains("MAX_STATE_BYTES = 64 * 1024"))
        XCTAssertEqual(FrameBridge.maxCallBytes, 64 * 1024)
        XCTAssertEqual(FrameBridge.maxStateBytes, 64 * 1024)
        XCTAssertTrue(host.contains("hostInfo: { name: 'ttyl', version: '1' }"))
        XCTAssertTrue(host.contains("hostCapabilities: { message: {}, experimental: { 'ttyl/state': { maxBytes: MAX_STATE_BYTES } } }"))
        XCTAssertTrue(host.contains("hostContext: { displayMode: 'inline' }"))
        // ttyld's limits, which the demo keeps too.
        XCTAssertTrue(try Self.repo("crates/ttyl-api/src/api.rs").contains("MAX_ARTIFACT_STATE_BYTES: usize = 64 * 1024"))
        XCTAssertTrue(try Self.repo("crates/ttyld/src/core/grants.rs").contains("MAX_PAGE_MESSAGE_BYTES: usize = 16 * 1024"))
        XCTAssertEqual(FrameBridge.maxMessageBytes, 16 * 1024)
    }

    func testEveryAnswerTheBridgeGivesIsOneTheMacsHostGives() async throws {
        let host = try Self.repo("app/src/lib/frameHost.ts")
        let (b, p) = loaded(Port([.state]))
        var said: Set<String> = []
        func note(_ r: [String: JSONValue]?) {
            if case .object(let e)? = r?["error"], case .string(let m)? = e["message"] { said.insert(m) }
        }
        note(await call(b, p, "ui/message", MSG))
        _ = await call(b, p, "ui/initialize")
        note(await call(b, p, "tools/call"))
        note(await call(b, p, "ui/message", MSG))
        note(await call(b, p, "ttyl/state/set", .array([])))
        for params: JSONValue in [["key": ""], ["key": "k"]] { note(await call(b, p, "ttyl/state/set", params)) }
        // Said no to "message" for that load: the next load, with it.
        p.grants.insert(.message)
        b.appLoaded()
        _ = await call(b, p, "ui/initialize")
        for params: JSONValue in [["role": "assistant"], ["content": .array([])], ["content": .array([.number(1)])]] {
            note(await call(b, p, "ui/message", params))
        }
        p.failWith = ClientError(status: 500, message: "x")
        note(await call(b, p, "ui/message", MSG))
        note(await send(b, p, #"[{"jsonrpc":"2.0","method":"ui/message","id":1}]"#))
        XCTAssertEqual(said.count, 11)
        for m in said {
            let literal = m.hasPrefix("not granted: ") ? "not granted: ${method.grant}" : m
            XCTAssertTrue(host.contains("'\(literal)'") || host.contains("`\(literal)`"), m)
        }
    }
}
