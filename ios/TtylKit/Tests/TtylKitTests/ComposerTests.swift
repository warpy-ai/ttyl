import XCTest
@testable import TtylKit

final class ComposerTests: XCTestCase {
    func testDecodesAMatesSettings() throws {
        let json = #"{"id":"m1","number":2,"model":"opus","effort":"high","permission_mode":"accept_edits","commands":["compact","goal"]}"#
        let m = try Wire.decoder().decode(Mate.self, from: Data(json.utf8))
        XCTAssertEqual(m.effort, "high")
        XCTAssertEqual(m.permissionMode, .acceptEdits)
        XCTAssertEqual(m.commands, ["compact", "goal"])
        // An older ttyld, or a mode this phone doesn't know.
        let old = try Wire.decoder().decode(Mate.self, from: Data(#"{"id":"m2","number":3,"permission_mode":"bypass"}"#.utf8))
        XCTAssertNil(old.effort)
        XCTAssertEqual(old.permissionMode, .ask)
        XCTAssertEqual(old.commands, [])
    }

    func testEncodesSettingsPatches() throws {
        func json(_ p: PatchMate) throws -> String { String(decoding: try Wire.encoder().encode(p), as: UTF8.self) }
        XCTAssertEqual(try json(PatchMate(model: "codex/gpt-5.5")), #"{"model":"codex\/gpt-5.5"}"#)
        XCTAssertEqual(try json(PatchMate(model: "")), #"{"model":""}"#)
        XCTAssertEqual(try json(PatchMate(effort: "xhigh")), #"{"effort":"xhigh"}"#)
        XCTAssertEqual(try json(PatchMate(permissionMode: .acceptEdits)), #"{"permission_mode":"accept_edits"}"#)
    }

    func testSendsAttachmentsByPath() throws {
        let with = String(decoding: try Wire.encoder().encode(SendMessage(to: ["m1"], text: "look", attachments: [AttachIn(path: "/u/a.png")])), as: UTF8.self)
        XCTAssertTrue(with.contains(#""attachments":[{"path":"\/u\/a.png"}]"#), with)
        let without = String(decoding: try Wire.encoder().encode(SendMessage(to: ["m1"], text: "hi")), as: UTF8.self)
        XCTAssertFalse(without.contains("attachments"), without)
    }

    func testAnAskAndANewMateCarryTheirAttachments() throws {
        func json(_ m: SendMessage) throws -> String { String(decoding: try Wire.encoder().encode(m), as: UTF8.self) }
        let file = [AttachIn(path: "/u/ci-run.log")]
        let ask = try json(SendMessage(ask: "why does this fail?", project: 2, attachments: file))
        XCTAssertTrue(ask.contains(#""attachments":[{"path":"\/u\/ci-run.log"}]"#), ask)
        XCTAssertTrue(ask.contains(#""route":2"#), ask)
        let new = try json(SendMessage(newMate: "", workspace: 2, model: "codex", attachments: file))
        XCTAssertTrue(new.contains(#""attachments":[{"path":"\/u\/ci-run.log"}]"#), new)
        XCTAssertTrue(new.contains(#""new_model":"codex""#), new)
        XCTAssertFalse(try json(SendMessage(ask: "hi", project: 2)).contains("attachments"))
        XCTAssertFalse(try json(SendMessage(newMate: "hi", workspace: nil, model: nil)).contains("attachments"))
    }

    func testReadsTheCommandBeingTyped() {
        XCTAssertEqual(SlashCommands.typed("/"), "")
        XCTAssertEqual(SlashCommands.typed("/go"), "go")
        XCTAssertNil(SlashCommands.typed("/goal ship it"))
        XCTAssertNil(SlashCommands.typed("fix /goal"))
        XCTAssertNil(SlashCommands.typed(""))
    }

    func testPutsACommandAtTheHeadOfTheDraft() {
        XCTAssertEqual(SlashCommands.insert("goal", into: ""), "/goal ")
        XCTAssertEqual(SlashCommands.insert("goal", into: "/go"), "/goal ")
        XCTAssertEqual(SlashCommands.insert("goal", into: "/review 12"), "/goal 12")
        XCTAssertEqual(SlashCommands.insert("review", into: "  make CI green"), "/review make CI green")
    }

    func testOffersSlashCommandsLikeTheMac() {
        XCTAssertEqual(SlashCommands.offered([]), ["goal", "compact", "context"])
        XCTAssertEqual(SlashCommands.offered(["zeta", "compact", "model", "clear", "plug:x", "goal", "alpha"]),
                       ["goal", "compact", "alpha", "zeta"])
    }

    func testSendRetriesOnTimeoutWithSameIdempotencyKey() async throws {
        var keys: [String] = []
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [FlakyProtocol.self]
        FlakyProtocol.handler = { req in
            let body = req.httpBody ?? req.httpBodyStream.map { Self.readAll($0) } ?? Data()
            if let obj = try? JSONSerialization.jsonObject(with: body) as? [String: Any],
               let key = obj["idempotency_key"] as? String {
                keys.append(key)
            }
            if keys.count == 1 {
                throw URLError(.timedOut)
            }
            let resp = HTTPURLResponse(url: req.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!
            return (resp, Data(#"{"created":[],"deliveries":[{"mate_id":"m1","msg_id":"msg1"}]}"#.utf8))
        }
        let client = Client(
            pairing: Pairing(address: "100.64.0.1", port: 37130, token: "tok", deviceId: "d1", macName: "Mac"),
            session: URLSession(configuration: config),
            retryDelays: [0, 0]
        )
        let result = try await client.send(SendMessage(to: ["m1"], text: "hello", idempotencyKey: "k-123"))
        XCTAssertEqual(result.deliveries, [Delivery(mateId: "m1", msgId: "msg1")])
        XCTAssertEqual(keys, ["k-123", "k-123"])
    }

    func testUploadRetriesOnConnectionLostWithSameIdempotencyKey() async throws {
        var keys: [String] = []
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [FlakyProtocol.self]
        FlakyProtocol.handler = { req in
            let body = req.httpBody ?? req.httpBodyStream.map { Self.readAll($0) } ?? Data()
            if let obj = try? JSONSerialization.jsonObject(with: body) as? [String: Any],
               let key = obj["idempotency_key"] as? String {
                keys.append(key)
            }
            if keys.count == 1 {
                throw URLError(.networkConnectionLost)
            }
            let resp = HTTPURLResponse(url: req.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!
            return (resp, Data(#"{"name":"a.txt","path":"/u/a.txt","kind":"file","size":2}"#.utf8))
        }
        let client = Client(
            pairing: Pairing(address: "100.64.0.1", port: 37130, token: "tok", deviceId: "d1", macName: "Mac"),
            session: URLSession(configuration: config),
            retryDelays: [0, 0]
        )
        let att = try await client.upload(name: "a.txt", data: Data("hi".utf8), idempotencyKey: "up-123")
        XCTAssertEqual(att.path, "/u/a.txt")
        XCTAssertEqual(keys, ["up-123", "up-123"])
    }

    private static func readAll(_ stream: InputStream) -> Data {
        stream.open()
        defer { stream.close() }
        var out = Data()
        var buf = [UInt8](repeating: 0, count: 4096)
        while stream.hasBytesAvailable {
            let n = stream.read(&buf, maxLength: buf.count)
            if n <= 0 { break }
            out.append(buf, count: n)
        }
        return out
    }
}

private final class FlakyProtocol: URLProtocol {
    nonisolated(unsafe) static var handler: ((URLRequest) throws -> (HTTPURLResponse, Data))?

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        do {
            guard let (resp, data) = try Self.handler?(request) else {
                client?.urlProtocol(self, didFailWithError: URLError(.unknown))
                return
            }
            client?.urlProtocol(self, didReceive: resp, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: data)
            client?.urlProtocolDidFinishLoading(self)
        } catch {
            client?.urlProtocol(self, didFailWithError: error)
        }
    }

    override func stopLoading() {}
}
