import XCTest
@testable import TtylKit
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

// What the phone's project screen reads and does (docs/PROJECTS-PHASE-6.md, 6.5).
final class ProjectTests: XCTestCase {
    func testDecodesAWorkspacesLead() throws {
        let ws = try Wire.decoder().decode([Workspace].self, from: Data(#"""
        [{"n":1,"name":"ttyl","mates":["m1","m2"],"lead":"m2","team":false},
         {"n":2,"name":"site","mates":[],"lead":null}]
        """#.utf8))
        XCTAssertEqual(ws, [Workspace(n: 1, name: "ttyl", mates: ["m1", "m2"], lead: "m2"),
                            Workspace(n: 2, name: "site")])
    }

    func testDecodesAProjectsBacklog() throws {
        let page = try Wire.decoder().decode([SessionView].self, from: Data(#"""
        [{"id":"se_9","title":"Login redirect loop","state":"backlog","agent":"codex","mate_id":null,
          "run_id":null,"updated_at":7,"last_message":"Fixed.","outcome":null,"workspace":2,
          "imported":{"agent":"codex","folder":"/src/shop","last_active":7,"gone":false}}]
        """#.utf8))
        XCTAssertEqual(page, [SessionView(
            id: "se_9", title: "Login redirect loop", state: .backlog, agent: "codex", mateId: nil,
            updatedAt: 7, lastMessage: "Fixed.", workspace: 2,
            imported: ImportedFrom(agent: "codex", folder: "/src/shop", lastActive: 7))])
    }

    func testEachMethodSendsItsRequest() async throws {
        let client = Client(
            pairing: Pairing(address: "mac.tail1.ts.net", port: 37130, token: "tok", deviceId: "d", macName: "Mac"),
            session: Recorder.session())
        let base = "http://mac.tail1.ts.net:37130"

        _ = try await client.projectSessions(n: 2, state: .backlog, before: 99, limit: 50)
        var r = Recorder.last()
        XCTAssertEqual(r.method, "GET")
        XCTAssertEqual(r.url, "\(base)/v1/workspaces/2/sessions?limit=50&state=backlog&before=99")
        XCTAssertEqual(r.auth, "Bearer tok")

        _ = try await client.projectSessions(n: 3)
        XCTAssertEqual(Recorder.last().url, "\(base)/v1/workspaces/3/sessions?limit=100")

        _ = try await client.pickUp(session: "se_9", mate: "m2")
        r = Recorder.last()
        XCTAssertEqual(r.method, "POST")
        XCTAssertEqual(r.url, "\(base)/v1/sessions/se_9/pickup")
        XCTAssertEqual(try JSONSerialization.jsonObject(with: r.body) as? [String: String], ["mate_id": "m2"])

        _ = try await client.clear(mate: "m2")
        r = Recorder.last()
        XCTAssertEqual(r.method, "POST")
        XCTAssertEqual(r.url, "\(base)/v1/mates/m2/clear")
        XCTAssertTrue(r.body.isEmpty)

        _ = try await client.resume(mate: "m2", session: "se_1")
        r = Recorder.last()
        XCTAssertEqual(r.method, "POST")
        XCTAssertEqual(r.url, "\(base)/v1/mates/m2/sessions/se_1/resume")
        XCTAssertTrue(r.body.isEmpty)
    }
}

/// Answers every request with a session (or a list of one, for a GET) and
/// keeps what was sent.
final class Recorder: URLProtocol {
    struct Sent { var method: String; var url: String; var auth: String?; var body: Data }

    private static let lock = NSLock()
    nonisolated(unsafe) private static var sent: [Sent] = []

    static func session() -> URLSession {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [Recorder.self]
        return URLSession(configuration: config)
    }

    static func last() -> Sent { lock.withLock { sent.last! } }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        var body = request.httpBody ?? Data()
        if body.isEmpty, let stream = request.httpBodyStream {
            stream.open()
            var buf = [UInt8](repeating: 0, count: 4096)
            while stream.hasBytesAvailable {
                let n = stream.read(&buf, maxLength: buf.count)
                if n <= 0 { break }
                body.append(buf, count: n)
            }
            stream.close()
        }
        let r = Sent(method: request.httpMethod ?? "", url: request.url?.absoluteString ?? "",
                     auth: request.value(forHTTPHeaderField: "Authorization"), body: body)
        Recorder.lock.withLock { Recorder.sent.append(r) }
        let one = #"{"id":"se_1","title":"t","state":"active","agent":"claude","mate_id":"m2","updated_at":1,"workspace":2}"#
        let data = Data((r.method == "GET" ? "[\(one)]" : one).utf8)
        let resp = HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil,
                                   headerFields: ["Content-Type": "application/json"])!
        client?.urlProtocol(self, didReceive: resp, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: data)
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}
}
