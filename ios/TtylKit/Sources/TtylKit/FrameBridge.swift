import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

/// What an artifact's page may do through the bridge (docs/ARTIFACTS-PHASE-3.md,
/// C8). Both are off until the owner allows them, and either can be taken back.
public enum ArtifactGrant: String, Codable, CaseIterable, Sendable, Hashable {
    /// "Message the mate": the page sends its mate a text message.
    case message
    /// "Remember state": a small key-value store kept for the page.
    case state
}

/// A JSON value as a page sends it: what `JSON.stringify` makes and
/// `JSON.parse` reads. Numbers are doubles, as they are in the page.
public enum JSONValue: Equatable, Sendable {
    case null
    case bool(Bool)
    case number(Double)
    case string(String)
    case array([JSONValue])
    case object([String: JSONValue])
}

extension JSONValue: Codable {
    public init(from decoder: Decoder) throws {
        let c = try decoder.singleValueContainer()
        if c.decodeNil() {
            self = .null
        } else if let b = try? c.decode(Bool.self) {
            self = .bool(b)
        } else if let n = try? c.decode(Double.self) {
            self = .number(n)
        } else if let s = try? c.decode(String.self) {
            self = .string(s)
        } else if let a = try? c.decode([JSONValue].self) {
            self = .array(a)
        } else {
            self = .object(try c.decode([String: JSONValue].self))
        }
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.singleValueContainer()
        switch self {
        case .null: try c.encodeNil()
        case .bool(let b): try c.encode(b)
        case .number(let n): try c.encode(n)
        case .string(let s): try c.encode(s)
        case .array(let a): try c.encode(a)
        case .object(let o): try c.encode(o)
        }
    }
}

extension JSONValue: ExpressibleByStringLiteral, ExpressibleByDictionaryLiteral {
    public init(stringLiteral value: String) { self = .string(value) }
    public init(dictionaryLiteral elements: (String, JSONValue)...) {
        self = .object(Dictionary(elements, uniquingKeysWith: { _, b in b }))
    }

    /// As JSON text, the way the page reads it back.
    public var json: String {
        String(decoding: (try? JSONEncoder().encode(self)) ?? Data("null".utf8), as: UTF8.self)
    }
}

/// What the bridge reaches for one frame's page: its artifact's grants,
/// the owner's say, and ttyld.
@MainActor
public protocol FramePort: AnyObject {
    /// Whether the artifact holds `grant` now.
    func granted(_ grant: ArtifactGrant) -> Bool
    /// Asks the owner for `grant`; true once it's allowed.
    func ask(_ grant: ArtifactGrant) async -> Bool
    func message(_ text: String) async throws
    func state() async throws -> [String: JSONValue]
    func setState(_ key: String, _ value: JSONValue) async throws
}

/// The phone's side of the MCP Apps bridge for an artifact's page
/// (docs/ARTIFACTS-PHASE-3.md, C9): the Mac host's methods, grants, checks
/// and answers (app/src/lib/frameHost.ts). The page is the web view's main
/// frame. `script` runs beside it in a content world of its own and hands
/// over only the page's own calls, as JSON text. The app tells the bridge
/// about every load of the frame: after a load the app didn't make, a page
/// that navigated itself, no call gets an answer.
@MainActor
public final class FrameBridge {
    /// The MCP Apps protocol version the host speaks.
    public nonisolated static let protocolVersion = "2026-01-26"
    /// A call bigger than this, as JSON, answers "too large".
    public nonisolated static let maxCallBytes = 64 * 1024
    /// The most a page keeps with "remember state" (ttyld's `MAX_ARTIFACT_STATE_BYTES`).
    public nonisolated static let maxStateBytes = 64 * 1024
    /// The longest message a page sends its mate (ttyld's `MAX_PAGE_MESSAGE_BYTES`).
    public nonisolated static let maxMessageBytes = 16 * 1024

    /// Every method a page may call, with the grant it needs. Anything else,
    /// `__proto__` included, is "method not found".
    public enum Method: String, CaseIterable, Sendable {
        case initialize = "ui/initialize"
        case message = "ui/message"
        case stateGet = "ttyl/state/get"
        case stateSet = "ttyl/state/set"

        public var grant: ArtifactGrant? {
            switch self {
            case .initialize: return nil
            case .message: return .message
            case .stateGet, .stateSet: return .state
            }
        }
    }

    /// The JSON-RPC error codes a refused call answers with.
    public enum Refusal: Int, CaseIterable, Sendable {
        case tooLarge = -32600
        case notFound = -32601
        case badParams = -32602
        case failed = -32000
        case notGranted = -32001
        case notInitialized = -32002
    }

    /// One load of the frame by the app.
    private final class Load {
        /// How many times the frame has loaded since: 1, until the page
        /// navigates itself.
        var count = 1
        var initialized = false
        /// The owner's say on each grant this load needed: asked at most
        /// once, and a revoke stays a no.
        var decided: [ArtifactGrant: Task<Bool, Never>] = [:]
    }

    private var current: Load?

    public init() {}

    /// The app loaded the frame: a new page, which starts again at
    /// `ui/initialize` and is asked again for what it needs.
    public func appLoaded() { current = Load() }

    /// The frame loaded again without the app. Nothing it calls from now on
    /// gets an answer, until the app loads it again.
    public func pageLoaded() { current?.count += 1 }

    /// The answer to one call from the page, as JSON text, or nil when it
    /// gets none.
    public func answer(_ json: String, port: FramePort) async -> String? {
        guard let load = current, load.count == 1 else { return nil }
        let reply = await Self.reply(to: json, load, port)
        // Only to the page that asked: a reply never outlives its load.
        guard let reply, current === load, load.count == 1 else { return nil }
        return reply.json
    }

    private struct BadParams: Error {
        let message: String
        init(_ message: String) { self.message = message }
    }

    private static func reply(to json: String, _ load: Load, _ port: FramePort) async -> JSONValue? {
        guard let parsed = try? JSONDecoder().decode(JSONValue.self, from: Data(json.utf8)) else { return nil }
        // The script sends a call that isn't JSON as `[{jsonrpc, method, id}]`:
        // too large, as on the Mac.
        let d: [String: JSONValue], size: Int
        switch parsed {
        case .object(let o):
            (d, size) = (o, json.utf8.count)
        case .array(let a) where a.count == 1:
            guard case .object(let o) = a[0] else { return nil }
            (d, size) = (o, .max)
        default:
            return nil
        }
        guard d["jsonrpc"] == "2.0", case .string(let name)? = d["method"] else { return nil }
        let id = d["id"]
        switch id {
        case nil, .string?, .number?: break
        default: return nil
        }
        func fail(_ r: Refusal, _ message: String) -> JSONValue? {
            id.map { ["jsonrpc": "2.0", "id": $0, "error": ["code": .number(Double(r.rawValue)), "message": .string(message)]] }
        }
        if size > maxCallBytes { return fail(.tooLarge, "too large") }
        // Notifications (`ui/notifications/initialized` and the rest) need nothing back.
        guard let id else { return nil }
        guard let method = Method(rawValue: name) else { return fail(.notFound, "method not found") }
        if method != .initialize && !load.initialized { return fail(.notInitialized, "not initialized") }
        let params: [String: JSONValue]
        switch d["params"] {
        case nil, .null?: params = [:]
        case .object(let p)?: params = p
        default: return fail(.badParams, "params must be an object")
        }
        if let grant = method.grant, !(await allowed(grant, load, port)) {
            return fail(.notGranted, "not granted: \(grant.rawValue)")
        }
        do {
            return ["jsonrpc": "2.0", "id": id, "result": try await run(method, params, load, port)]
        } catch let e as BadParams {
            return fail(.badParams, e.message)
        } catch {
            // Why ttyld said no stays in the app.
            return fail(.failed, "the call failed")
        }
    }

    private static func run(_ method: Method, _ p: [String: JSONValue], _ load: Load, _ port: FramePort) async throws -> JSONValue {
        switch method {
        case .initialize:
            load.initialized = true
            return [
                "protocolVersion": .string(protocolVersion),
                "hostInfo": ["name": "ttyl", "version": "1"],
                // What a page may ask for. Each still needs the owner's yes.
                "hostCapabilities": ["message": [:], "experimental": ["ttyl/state": ["maxBytes": .number(Double(maxStateBytes))]]],
                "hostContext": ["displayMode": "inline"],
            ]
        case .message:
            try await port.message(messageText(p))
            return [:]
        case .stateGet:
            return ["state": .object(try await port.state())]
        case .stateSet:
            guard case .string(let key)? = p["key"], !key.isEmpty else { throw BadParams("key must be a non-empty string") }
            guard let value = p["value"] else { throw BadParams("value is missing; null removes the key") }
            try await port.setState(key, value)
            return [:]
        }
    }

    /// The text of a `ui/message`: its text blocks, one after another.
    private static func messageText(_ p: [String: JSONValue]) throws -> String {
        if let role = p["role"], role != "user" { throw BadParams("role must be user") }
        let blocks: [JSONValue]
        if case .array(let a)? = p["content"] { blocks = a } else { blocks = [p["content"] ?? .null] }
        let texts = try blocks.map { b -> String in
            guard case .object(let o) = b, o["type"] == "text", case .string(let text)? = o["text"] else {
                throw BadParams("content must be text")
            }
            return text
        }
        let text = texts.joined(separator: "\n\n").trimmingCharacters(in: .whitespacesAndNewlines)
        if text.isEmpty { throw BadParams("the message is empty") }
        return text
    }

    /// Whether the page may use `grant`, asking the owner the first time
    /// this load needs it.
    private static func allowed(_ grant: ArtifactGrant, _ load: Load, _ port: FramePort) async -> Bool {
        if port.granted(grant) {
            if load.decided[grant] == nil { load.decided[grant] = Task { true } }
            return true
        }
        let decided = load.decided[grant] ?? {
            let asked = Task { await port.ask(grant) }
            load.decided[grant] = asked
            return asked
        }()
        return await decided.value && port.granted(grant)
    }

    /// Runs in the `ttyl-bridge` content world, main frame only, from the
    /// document's start (the spike, "iPhone", shape A). The page's world has
    /// no `window.webkit` at all. Only a trusted message the page posted to
    /// its own window, JSON-RPC 2.0, goes on to the `bridge` handler; one
    /// the page built itself, or one from a child frame, doesn't. The page
    /// never sees its own call come back, as on the Mac, where it goes to
    /// the parent: so a page's `call` helper waits for the answer.
    public nonisolated static let script = """
    (function () {
      'use strict';
      var bridge = window.webkit.messageHandlers.bridge;
      window.addEventListener('message', function (e) {
        var d = e.data;
        if (!e.isTrusted || e.source !== window || typeof d !== 'object' || d === null ||
            d.jsonrpc !== '2.0' || typeof d.method !== 'string') return;
        e.stopImmediatePropagation();
        var json;
        try {
          json = JSON.stringify(d);
        } catch (_) {
          var id = typeof d.id === 'string' || typeof d.id === 'number' ? d.id : null;
          json = JSON.stringify([{ jsonrpc: '2.0', method: d.method, id: id }]);
        }
        bridge.postMessage(json).then(function (reply) {
          if (typeof reply === 'string') window.postMessage(JSON.parse(reply), '*');
        }, function () {});
      }, true);
    })();
    """
}

// ---- ttyld's side ------------------------------------------------------------

private struct PageState: Codable {
    var state: [String: JSONValue]
}

private struct SetPageState: Codable {
    var key: String
    var value: JSONValue
}

extension Client {
    /// Lets an artifact's page do `grant`, or takes it back. Taking "state"
    /// back forgets what the page kept. Answers the artifact after.
    public func setGrant(_ id: String, _ grant: ArtifactGrant, on: Bool) async throws -> ArtifactView {
        let data = try await raw(on ? "PUT" : "DELETE", "/v1/artifacts/\(id)/grants/\(grant.rawValue)")
        return try Wire.decoder().decode(ArtifactView.self, from: data)
    }

    // The page's own keys and values pass as they are: no snake_case here.

    /// What the page keeps with "remember state".
    public func pageState(_ id: String) async throws -> [String: JSONValue] {
        try JSONDecoder().decode(PageState.self, from: try await raw("GET", "/v1/artifacts/\(id)/state")).state
    }

    /// Sets one key of what the page keeps; `null` removes it. Answers all of it.
    @discardableResult
    public func setPageState(_ id: String, key: String, value: JSONValue) async throws -> [String: JSONValue] {
        let body = try JSONEncoder().encode(SetPageState(key: key, value: value))
        return try JSONDecoder().decode(PageState.self, from: try await raw("PUT", "/v1/artifacts/\(id)/state", body: body)).state
    }

    /// The page's text message to the mate that made it. Answers the message
    /// as stored, shown as from the page.
    @discardableResult
    public func pageMessage(_ id: String, text: String) async throws -> Message {
        let body = try JSONEncoder().encode(["text": text])
        return try Wire.decoder().decode(Message.self, from: try await raw("POST", "/v1/artifacts/\(id)/message", body: body))
    }
}
