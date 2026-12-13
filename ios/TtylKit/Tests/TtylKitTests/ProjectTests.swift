import XCTest
@testable import TtylKit
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

// What the phone's project screen reads and does (docs/PROJECTS-PHASE-6.md, 6.5).
final class ProjectTests: XCTestCase {
    func testDecodesAWorkspacesLead() throws {
        let ws = try Wire.decoder().decode([Workspace].self, from: Data(#"""
        [{"n":1,"name":"ttyl","mates":["m1","m2"],"lead":"m2","team":false,"dir":"/Users/alice/ttyl"},
         {"n":2,"name":"site","mates":[],"lead":null}]
        """#.utf8))
        XCTAssertEqual(ws, [Workspace(n: 1, name: "ttyl", mates: ["m1", "m2"], lead: "m2", folder: "/Users/alice/ttyl"),
                            Workspace(n: 2, name: "site")])
    }

    func testShortHomePathTildifiesTheHomeDirectory() {
        XCTAssertEqual(shortHomePath("/Users/alice/projects/ttyl"), "~/projects/ttyl")
        XCTAssertEqual(shortHomePath("/Volumes/WD_2TB/warpy/ttyl"), "/Volumes/WD_2TB/warpy/ttyl")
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

    // ---- the project screen (6.6) --------------------------------------------

    /// The Mac's roster cases, from the file its own test reads.
    func testOrdersTheRosterAsTheMacDoes() throws {
        struct Fixture: Decodable {
            struct Case: Decodable { var why: String; var n: Int; var lead: String?; var want: [[Want]] }
            enum Want: Decodable, Equatable {
                case id(String), flag(Bool)
                init(from d: Decoder) throws {
                    let c = try d.singleValueContainer()
                    if let b = try? c.decode(Bool.self) { self = .flag(b) } else { self = .id(try c.decode(String.self)) }
                }
            }
            var mates: [Mate]
            var cases: [Case]
        }
        let file = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("app/src/lib/project-roster.json")
        let fx = try Wire.decoder().decode(Fixture.self, from: Data(contentsOf: file))
        XCTAssertFalse(fx.cases.isEmpty)
        for c in fx.cases {
            let got = projectRoster(c.n, pick: c.lead, mates: fx.mates).map { [Fixture.Want.id($0.mate.id), .flag($0.lead), .flag($0.guest)] }
            XCTAssertEqual(got, c.want, c.why)
        }
    }

    func testTheProjectListsItsBacklogApartAndAPickupMovesItToSessions() {
        var b = Board()
        b.workspaces[2] = Workspace(n: 2, name: "shop", lead: "m7")
        for m in [Mate(id: "m4", number: 4, workspace: 2), Mate(id: "m7", number: 7, workspace: 2),
                  Mate(id: "m3", number: 3, workspace: 1, invited: [2])] { b.mates[m.id] = m }
        let codex = { (at: Int64) in ImportedFrom(agent: "codex", folder: "/src/shop", lastActive: at) }
        b.load(project: 2, [
            SessionView(id: "b_old", title: "CSV export", state: .backlog, mateId: nil, updatedAt: 900, workspace: 2, imported: codex(100)),
            SessionView(id: "b_new", title: "Redirect loop", state: .backlog, mateId: nil, updatedAt: 100, workspace: 2, imported: codex(800)),
            SessionView(id: "se_7", title: "login fix", state: .active, mateId: "m7", updatedAt: 50, workspace: 2),
            SessionView(id: "se_4", title: "roadmap", state: .waiting, mateId: "m4", updatedAt: 70, workspace: 2),
            SessionView(id: "other", title: "elsewhere", mateId: "m3", updatedAt: 99, workspace: 1),
        ])
        var p = b.project(2)
        XCTAssertEqual(p.name, "shop")
        XCTAssertEqual(p.roster.map { [$0.mate.id, "\($0.lead)", "\($0.guest)"] },
                       [["m7", "true", "false"], ["m4", "false", "false"], ["m3", "false", "true"]])
        XCTAssertEqual(p.backlog.map(\.id), ["b_new", "b_old"])
        XCTAssertEqual(p.sessions.map(\.id), ["se_4", "se_7"])

        // ttyld answers a pickup with the session, now the mate's.
        b.merge(session: SessionView(id: "b_new", title: "Redirect loop", state: .waiting, agent: "codex", mateId: "m4",
                                     updatedAt: 1000, workspace: 2, imported: codex(800)))
        p = b.project(2)
        XCTAssertEqual(p.backlog.map(\.id), ["b_old"])
        XCTAssertEqual(p.sessions.map(\.id), ["b_new", "se_4", "se_7"])
        // A session moved to another project leaves this one.
        b.merge(session: SessionView(id: "se_4", title: "roadmap", mateId: "m4", updatedAt: 1001, workspace: 1))
        XCTAssertEqual(b.project(2).sessions.map(\.id), ["b_new", "se_7"])
        // A project the phone never opened stays unloaded.
        XCTAssertNil(b.projectSessions[1])
    }

    func testAPickupAClearAndAResumeCallTheClientWithTheirIds() async throws {
        let client = Client(
            pairing: Pairing(address: "mac.tail1.ts.net", port: 37130, token: "tok", deviceId: "d", macName: "Mac"),
            session: Recorder.session())
        let base = "http://mac.tail1.ts.net:37130"

        _ = try await client.move(.pickUp(session: "se_9", mate: "m2"))
        var r = Recorder.last()
        XCTAssertEqual([r.method, r.url], ["POST", "\(base)/v1/sessions/se_9/pickup"])
        XCTAssertEqual(try JSONSerialization.jsonObject(with: r.body) as? [String: String], ["mate_id": "m2"])

        _ = try await client.move(.resume(mate: "m2", session: "se_1"))
        r = Recorder.last()
        XCTAssertEqual([r.method, r.url], ["POST", "\(base)/v1/mates/m2/sessions/se_1/resume"])

        _ = try await client.move(.clear(mate: "m2"))
        r = Recorder.last()
        XCTAssertEqual([r.method, r.url], ["POST", "\(base)/v1/mates/m2/clear"])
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
