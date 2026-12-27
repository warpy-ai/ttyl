import XCTest
@testable import TtylKit

final class WireTests: XCTestCase {
    // Shaped like ttyld's serde output (crates/ttyl-api/src/api.rs).
    let mateJSON = """
    {"id":"m1","number":3,"name":"inbox","profile":"default","slot":2,"status":"ask",
     "status_note":"wants to push","suggested_name":null,"unread":1,"window":null,
     "workspace":1,"model":null,"permission_mode":"ask","created_at":1,"status_since":50,
     "queued":[{"id":"q1","text":"yes","created_at":2,"hold_until":99}],
     "attention":"needs_you","last_reply":"Tests pass.","some_future_field":{"x":1}}
    """

    func testDecodesAMate() throws {
        let m = try Wire.decoder().decode(Mate.self, from: Data(mateJSON.utf8))
        XCTAssertEqual(m.id, "m1")
        XCTAssertEqual(m.label, "inbox")
        XCTAssertEqual(m.status, .ask)
        XCTAssertEqual(m.attention, .needsYou)
        XCTAssertEqual(m.statusNote, "wants to push")
        XCTAssertEqual(m.queued.first?.holdUntil, 99)
        XCTAssertTrue(m.isHeld)
        XCTAssertFalse(m.isHelper)
    }

    func testASleepingMateWhoseMessageWaitsForRoomSaysWhy() throws {
        let json = #"{"id":"m","number":1,"status":"running","asleep":true,"status_note":"memory is under pressure; 1 mate finishing first"}"#
        let m = try Wire.decoder().decode(Mate.self, from: Data(json.utf8))
        XCTAssertTrue(m.waitsForRoom)
        // Awake and working, or asleep with nothing to do, it doesn't wait.
        let awake = try Wire.decoder().decode(Mate.self, from: Data(#"{"id":"m","number":1,"status":"running"}"#.utf8))
        XCTAssertFalse(awake.waitsForRoom)
        let idle = try Wire.decoder().decode(Mate.self, from: Data(#"{"id":"m","number":1,"status":"waiting","asleep":true}"#.utf8))
        XCTAssertFalse(idle.waitsForRoom)
    }

    func testUnknownValuesFallBack() throws {
        let json = #"{"id":"m","number":1,"status":"dreaming","attention":"elsewhere"}"#
        let m = try Wire.decoder().decode(Mate.self, from: Data(json.utf8))
        XCTAssertEqual(m.status, .waiting)
        XCTAssertEqual(m.attention, .settled)
        XCTAssertEqual(m.workspace, 1)
    }

    func testFinishedPrOnlyShowsOnceMerged() throws {
        func pr(_ state: PrState) -> PrLink { PrLink(repo: "o/r", number: 1, url: "https://x", state: state) }
        var m = Mate(id: "m", number: 1, attention: .settled, prs: [pr(.merged)])
        XCTAssertEqual(m.finishedPr?.state, .merged)

        m.prs = [pr(.open)]
        XCTAssertNil(m.finishedPr)

        m.prs = [pr(.closed)]
        XCTAssertNil(m.finishedPr)

        m.prs = [pr(.draft)]
        XCTAssertNil(m.finishedPr)

        // Still working, even with a merged PR already linked: not finished yet.
        m.prs = [pr(.merged)]
        m.attention = .working
        XCTAssertNil(m.finishedPr)

        // No PR at all.
        m.attention = .settled
        m.prs = []
        XCTAssertNil(m.finishedPr)
    }

    func testDecodesFrames() {
        let hello = StreamFrame.parse(#"{"type":"hello","protocol":2,"epoch":"e1","seq":7,"caps":["resume","alerts"],"host":"Lucas's Mac"}"#)
        XCTAssertEqual(hello?.event, .hello(Hello(protocolVersion: 2, epoch: "e1", seq: 7, caps: ["resume", "alerts"], host: "Lucas's Mac")))

        let approval = StreamFrame.parse(#"{"seq":8,"type":"approval","approval":{"id":"a1","mate_id":"m1","tool_name":"Bash","description":"git push","input_preview":"git push origin x","created_at":5}}"#)
        XCTAssertEqual(approval?.seq, 8)
        if case .approval(let a)? = approval?.event {
            XCTAssertEqual(a.mateId, "m1")
            XCTAssertEqual(a.inputPreview, "git push origin x")
        } else { XCTFail("not an approval") }

        let alert = StreamFrame.parse(#"{"seq":9,"type":"alert","alert":{"id":"al","kind":"approval","mate_id":"m1","title":"inbox needs a yes","body":"Bash","at":3}}"#)
        if case .alert(let a)? = alert?.event { XCTAssertEqual(a.kind, .approval) } else { XCTFail() }

        let artifact = StreamFrame.parse(#"{"seq":11,"type":"artifact","artifact":{"id":"a1","mate_id":"m1","workspace_id":2,"title":"Meal plan","kind":"doc","name":"meal-plan.md","latest":3,"created_at":1,"updated_at":4,"versions":[{"n":1,"size":8,"created_at":1},{"n":3,"size":9,"created_at":4}]}}"#)
        if case .artifact(let a)? = artifact?.event {
            XCTAssertEqual(a.workspaceId, 2)
            XCTAssertEqual(a.kind, .doc)
            XCTAssertEqual(a.name, "meal-plan.md")
            XCTAssertEqual(a.versions.map(\.n), [1, 3])
        } else { XCTFail("not an artifact") }

        let merge = StreamFrame.parse(#"{"seq":12,"type":"merge","merge":{"id":"g1","mate_id":"m1","repo":"warpy-ai/ttyl","number":601,"url":"https://github.com/warpy-ai/ttyl/pull/601","summary":"Ready","state":"open","created_at":2}}"#)
        XCTAssertEqual(merge?.seq, 12)
        if case .merge(let m)? = merge?.event {
            XCTAssertEqual(m.mateId, "m1")
            XCTAssertEqual(m.pr, "warpy-ai/ttyl#601")
            XCTAssertEqual(m.state, .open)
            XCTAssertTrue(m.set.isEmpty)
        } else { XCTFail("not a merge") }

        XCTAssertEqual(StreamFrame.parse(#"{"seq":10,"type":"plugins","plugins":[]}"#)?.event, .other("plugins"))
        XCTAssertNil(StreamFrame.parse("not json"))
    }

    func testDecodesAMergeWithASet() throws {
        let json = #"""
        {"id":"g1","mate_id":"m1","run":"r1","repo":"warpy-ai/ttyl","number":601,
         "url":"https://github.com/warpy-ai/ttyl/pull/601","summary":"Ships both repos.",
         "state":"open","created_at":2,
         "set":[{"repo":"warpy-ai/ttyl","number":601,"url":"https://github.com/warpy-ai/ttyl/pull/601","state":"open","green":true},
                {"repo":"warpy-ai/site","number":12,"url":"https://github.com/warpy-ai/site/pull/12","state":"open","green":false}]}
        """#
        let m = try Wire.decoder().decode(MergeView.self, from: Data(json.utf8))
        XCTAssertEqual(m.run, "r1")
        XCTAssertEqual(m.set.count, 2)
        XCTAssertEqual(m.setChoice, .mixed)
        XCTAssertFalse(m.waiting)

        let allGreenJSON = json.replacingOccurrences(of: "\"green\":false", with: "\"green\":true")
        let ready = try Wire.decoder().decode(MergeView.self, from: Data(allGreenJSON.utf8))
        XCTAssertEqual(ready.setChoice, .ready)

        let lone = try Wire.decoder().decode(MergeView.self, from: Data(#"{"id":"g2","mate_id":"m1","repo":"a/b","number":1,"url":"x","summary":"s","state":"open","created_at":1}"#.utf8))
        XCTAssertEqual(lone.setChoice, .lone)
    }

    func testDecodesAMessageWithAnArtifact() throws {
        let json = #"{"id":"x","mate_id":"m1","role":"mate","text":"Sales","file":null,"created_at":3,"artifact":{"id":"a1","title":"Sales","kind":"chart","version":2}}"#
        let m = try Wire.decoder().decode(Message.self, from: Data(json.utf8))
        XCTAssertEqual(m.artifact, ArtifactRef(id: "a1", title: "Sales", kind: .code, version: 2))
        let plain = try Wire.decoder().decode(Message.self, from: Data(#"{"id":"y","mate_id":"m1","text":"hi"}"#.utf8))
        XCTAssertNil(plain.artifact)
        let diagram = try Wire.decoder().decode(ArtifactRef.self, from: Data(#"{"id":"a2","title":"Tea","kind":"diagram","version":1}"#.utf8))
        XCTAssertEqual(diagram.kind, .diagram)
    }

    func testEncodesRequestsInSnakeCase() throws {
        let send = SendMessage(newMate: "fix the OG image", workspace: 2, model: "codex")
        let s = String(decoding: try Wire.encoder().encode(send), as: UTF8.self)
        XCTAssertTrue(s.contains(#""new_workspace":2"#), s)
        XCTAssertTrue(s.contains(#""new_model":"codex""#), s)
        XCTAssertTrue(s.contains(#""at_reset":false"#), s)
        XCTAssertTrue(s.contains(#""via":"new""#), s)
        let reply = String(decoding: try Wire.encoder().encode(SendMessage(to: ["m1"], text: "yes")), as: UTF8.self)
        XCTAssertTrue(reply.contains(#""via":"box""#), reply)

        let later = String(decoding: try Wire.encoder().encode(PatchMate(later: .changes)), as: UTF8.self)
        XCTAssertEqual(later, #"{"later":"changes"}"#)
        let until = String(decoding: try Wire.encoder().encode(PatchMate(later: .until(5))), as: UTF8.self)
        XCTAssertEqual(until, #"{"later":{"until":5}}"#)
        let move = String(decoding: try Wire.encoder().encode(PatchMate(workspace: 3)), as: UTF8.self)
        XCTAssertEqual(move, #"{"workspace":3}"#)
    }
}

final class BoardTests: XCTestCase {
    func mate(_ id: String, _ n: Int, _ status: MateStatus, _ att: Attention, since: Int64 = 0, parent: String? = nil) -> Mate {
        Mate(id: id, number: n, status: status, statusSince: since, parent: parent, attention: att)
    }

    func testSnapshotThenEvents() {
        var b = Board()
        b.apply(StreamFrame(seq: nil, event: .hello(Hello(protocolVersion: 2, epoch: "e", seq: 4, caps: [], host: "Mac"))))
        XCTAssertEqual(b.resume, Resume(epoch: "e", since: 4))
        b.apply(StreamFrame(seq: nil, event: .snapshot(mates: [mate("a", 1, .running, .working)], approvals: [])))
        b.apply(StreamFrame(seq: 5, event: .mate(mate("b", 2, .ask, .needsYou))))
        XCTAssertEqual(b.mates.count, 2)
        XCTAssertEqual(b.resume?.since, 5)

        b.load(messages: [Message(id: "1", mateId: "a", role: .user, text: "hi", createdAt: 1)], for: "a")
        b.apply(StreamFrame(seq: 6, event: .message(Message(id: "2", mateId: "a", role: .mate, text: "yo", createdAt: 2))))
        b.apply(StreamFrame(seq: 7, event: .message(Message(id: "2", mateId: "a", role: .mate, text: "yo!", createdAt: 2))))
        b.apply(StreamFrame(seq: 8, event: .message(Message(id: "3", mateId: "b", role: .mate, text: "unloaded", createdAt: 2))))
        XCTAssertEqual(b.messages["a"]?.map(\.text), ["hi", "yo!"])
        XCTAssertNil(b.messages["b"])

        b.apply(StreamFrame(seq: 9, event: .approval(Approval(id: "ap", mateId: "b", toolName: "Bash", description: "", inputPreview: "ls", createdAt: 1))))
        XCTAssertEqual(b.approval(for: "b")?.id, "ap")
        b.apply(StreamFrame(seq: 10, event: .approvalResolved(id: "ap", mateId: "b")))
        XCTAssertNil(b.approval(for: "b"))

        b.apply(StreamFrame(seq: 11, event: .mateClosed(id: "a")))
        XCTAssertNil(b.mates["a"])
        XCTAssertNil(b.messages["a"])
    }

    func testBoardKeepsAMergeCardFromTheStreamUntilAnsweredOrTheMateCloses() {
        var b = Board()
        b.mates["b"] = mate("b", 2, .waiting, .settled)
        XCTAssertEqual(b.priority(of: b.mates["b"]!), 4)

        let g = MergeView(id: "g1", mateId: "b", repo: "warpy-ai/ttyl", number: 601,
                          url: "https://github.com/warpy-ai/ttyl/pull/601", summary: "Ready",
                          state: .open, createdAt: 1)
        b.apply(StreamFrame(seq: 1, event: .merge(g)))
        XCTAssertEqual(b.merge(for: "b")?.id, "g1")
        // A pending merge card asks for you, same as an approval.
        XCTAssertEqual(b.priority(of: b.mates["b"]!), 0)

        // Merging, still pending; merged, no longer shown.
        var merging = g
        merging.state = .merging
        b.apply(StreamFrame(seq: 2, event: .merge(merging)))
        XCTAssertEqual(b.merge(for: "b")?.state, .merging)

        var merged = g
        merged.state = .merged
        b.apply(StreamFrame(seq: 3, event: .merge(merged)))
        XCTAssertNil(b.merge(for: "b"))
        XCTAssertEqual(b.priority(of: b.mates["b"]!), 4)

        // Another card closes with the mate.
        var open2 = g
        open2.id = "g2"
        open2.state = .open
        b.apply(StreamFrame(seq: 4, event: .merge(open2)))
        XCTAssertNotNil(b.merge(for: "b"))
        b.apply(StreamFrame(seq: 5, event: .mateClosed(id: "b")))
        XCTAssertNil(b.merges["g2"])
    }

    func msg(_ id: String, _ text: String, at t: Int64, seq: Int64? = nil, mate: String = "a") -> Message {
        Message(id: id, mateId: mate, role: .mate, text: text, createdAt: t, seq: seq)
    }

    func testWhatTheStreamSendsWhileAConversationLoadsIsKept() {
        var b = Board()
        b.beginLoad(of: "a")
        // The GET was answered before these: the page doesn't have them.
        b.apply(StreamFrame(seq: 1, event: .message(msg("3", "the answer", at: 30, seq: 3))))
        b.apply(StreamFrame(seq: 2, event: .message(msg("2", "working… done", at: 20, seq: 2))))
        b.apply(StreamFrame(seq: 3, event: .messageDeleted(id: "1", mateId: "a")))
        b.load(messages: [msg("1", "withdrawn ask", at: 10, seq: 1), msg("2", "working…", at: 20, seq: 2)], for: "a")
        XCTAssertEqual(b.messages["a"]?.map(\.text), ["working… done", "the answer"])

        // Once loaded, a later load's page is the truth again.
        b.load(messages: [msg("2", "working… done!", at: 20, seq: 2), msg("3", "the answer", at: 30, seq: 3)], for: "a")
        XCTAssertEqual(b.messages["a"]?.map(\.text), ["working… done!", "the answer"])
    }

    func testARatingPatchesTheReplyFromAnyDevice() {
        var b = Board()
        b.beginLoad(of: "a")
        b.load(messages: [msg("r", "Deployed.", at: 10, seq: 1)], for: "a")
        let rated = StreamFrame.parse(#"{"seq":4,"type":"message_rated","id":"r","mate_id":"a","rating":"down"}"#)
        XCTAssertEqual(rated?.event, .messageRated(id: "r", mateId: "a", rating: .down))
        b.apply(rated!)
        XCTAssertEqual(b.messages["a"]?.first?.rating, .down)
        b.apply(StreamFrame.parse(#"{"seq":5,"type":"message_rated","id":"r","mate_id":"a","rating":null}"#)!)
        XCTAssertNil(b.messages["a"]?.first?.rating)
        // A rating is no new reply: it never alerts.
        XCTAssertEqual(b.apply(StreamFrame(seq: 6, event: .messageRated(id: "r", mateId: "a", rating: .up))), [])
        XCTAssertEqual(b.messages["a"]?.map(\.text), ["Deployed."])
    }

    func testALoadKeepsTtydsOrderNotTheTimeSent() {
        var b = Board()
        b.beginLoad(of: "a")
        // A picked-up session's history: sent earlier, shown after (seq).
        b.load(messages: [msg("new", "mine", at: 50, seq: 4), msg("old", "picked up", at: 10, seq: 9)], for: "a")
        XCTAssertEqual(b.messages["a"]?.map(\.id), ["new", "old"])
    }

    func testAMessageReassignedWhileLoadingDoesNotComeBack() {
        var b = Board()
        b.beginLoad(of: "a")
        b.apply(StreamFrame(seq: 1, event: .message(msg("x", "moved", at: 10, seq: 5, mate: "b"))))
        b.load(messages: [msg("x", "moved", at: 10, seq: 1)], for: "a")
        XCTAssertEqual(b.messages["a"]?.map(\.id), [])
    }

    func testANewEpochResetsTheResumePoint() {
        var b = Board()
        b.resume = Resume(epoch: "old", since: 900)
        b.apply(StreamFrame(seq: nil, event: .hello(Hello(protocolVersion: 2, epoch: "new", seq: 3, caps: [], host: "Mac"))))
        XCTAssertEqual(b.resume, Resume(epoch: "new", since: 3))
        b.apply(StreamFrame(seq: nil, event: .hello(Hello(protocolVersion: 2, epoch: "new", seq: 10, caps: [], host: "Mac"))))
        XCTAssertEqual(b.resume, Resume(epoch: "new", since: 3), "same epoch keeps our own position")
    }

    func testPriorityOrdersTheHoneycomb() {
        var b = Board()
        for m in [
            mate("settled", 1, .waiting, .settled, since: 10),
            mate("working", 2, .running, .working, since: 20),
            mate("err", 3, .error, .needsYou, since: 30),
            mate("ask-new", 4, .ask, .needsYou, since: 40),
            mate("ask-old", 5, .ask, .needsYou, since: 5),
            mate("reply", 6, .waiting, .needsYou, since: 50),
            mate("later", 7, .ask, .later, since: 1),
            mate("helper", 8, .ask, .needsYou, parent: "working"),
        ] { b.mates[m.id] = m }
        XCTAssertEqual(b.byPriority.map(\.id), ["ask-old", "ask-new", "err", "reply", "working", "settled", "later"])
        XCTAssertEqual(b.helpers(of: "working").map(\.id), ["helper"])
        XCTAssertEqual(b.needsYouCount, 4)
        XCTAssertEqual(b.workspaceGroups.first?.mates.count, 7)
    }
}

final class HoneycombTests: XCTestCase {
    func testSpiral() {
        let c = Honeycomb.cells(19)
        XCTAssertEqual(c.count, 19)
        XCTAssertEqual(c[0].q, 0); XCTAssertEqual(c[0].r, 0)
        // Ring 1 cells are all one step from the center.
        for cell in c[1...6] { XCTAssertEqual(max(abs(cell.q), abs(cell.r), abs(-cell.q - cell.r)), 1) }
        for cell in c[7...18] { XCTAssertEqual(max(abs(cell.q), abs(cell.r), abs(-cell.q - cell.r)), 2) }
        XCTAssertEqual(Set(c.map { "\($0.q),\($0.r)" }).count, 19)
    }

    func testRingMatchesTheSpiral() {
        XCTAssertEqual(Honeycomb.ring(0), 0)
        XCTAssertEqual((1...6).map(Honeycomb.ring), Array(repeating: 1, count: 6))
        XCTAssertEqual((7...18).map(Honeycomb.ring), Array(repeating: 2, count: 12))
        for (i, cell) in Honeycomb.cells(37).enumerated() {
            XCTAssertEqual(Honeycomb.ring(i), max(abs(cell.q), abs(cell.r), abs(-cell.q - cell.r)))
        }
    }

    func testLensShrinksAndFadesOutward() {
        let mid = Honeycomb.lens(distance: 0, falloff: 200)
        let edge = Honeycomb.lens(distance: 200, falloff: 200)
        let far = Honeycomb.lens(distance: 1000, falloff: 200)
        XCTAssertEqual(mid.scale, 1)
        XCTAssertEqual(mid.opacity, 1)
        XCTAssertLessThan(edge.scale, 0.5)
        XCTAssertGreaterThanOrEqual(far.scale, 0.34)
        XCTAssertGreaterThanOrEqual(far.opacity, 0.22)
    }

    func testFloatStaysSmall() {
        for i in 0..<20 {
            for t in stride(from: 0.0, to: 10, by: 0.37) {
                let f = Honeycomb.float(index: i, time: t, amplitude: 3)
                XCTAssertLessThanOrEqual(abs(f.dx), 3)
                XCTAssertLessThanOrEqual(abs(f.dy), 3)
            }
        }
        XCTAssertNotEqual(Honeycomb.float(index: 0, time: 1, amplitude: 3).dy,
                          Honeycomb.float(index: 1, time: 1, amplitude: 3).dy)
    }

    func testNearest() {
        let cells = Honeycomb.cells(7)
        let p = Honeycomb.point(q: cells[3].q, r: cells[3].r, spacing: 70)
        XCTAssertEqual(Honeycomb.nearest(to: p.x + 5, p.y - 4, cells: cells, spacing: 70), 3)
    }
}

final class PairLinkTests: XCTestCase {
    func testParsesTheQRCode() {
        let l = PairLink(string: "ttyl://pair?host=mac.tail1.ts.net&ip=100.64.0.1&port=37130&code=AB12CD&name=Lucas%27s%20Mac")
        XCTAssertEqual(l, PairLink(host: "mac.tail1.ts.net", ip: "100.64.0.1", port: 37130, code: "AB12CD", name: "Lucas's Mac"))
        XCTAssertEqual(l?.address, "mac.tail1.ts.net")
        XCTAssertNil(PairLink(string: "https://example.com/pair?code=1"))
        XCTAssertNil(PairLink(string: "ttyl://pair?host=x"))
        XCTAssertEqual(l?.addresses, ["mac.tail1.ts.net", "100.64.0.1"])
        XCTAssertEqual(PairLink(host: "", ip: "100.64.0.1", code: "A").addresses, ["100.64.0.1"])
        XCTAssertEqual(PairLink.normalize(code: "ab-12 cd"), "AB12CD")
    }

    func testBuildsURLs() {
        let p = Pairing(address: "mac.tail1.ts.net", port: 37130, token: "t", deviceId: "d", macName: "Mac")
        XCTAssertEqual(p.url("/v1/stream", query: Resume(epoch: "e", since: 4).query, scheme: "ws")?.absoluteString,
                       "ws://mac.tail1.ts.net:37130/v1/stream?epoch=e&since=4")
        XCTAssertEqual(Client(pairing: p).streamRequest(resume: nil)?.url?.absoluteString,
                       "ws://mac.tail1.ts.net:37130/v1/stream")
    }
}

final class GlyphTests: XCTestCase {
    func testEveryGlyphParses() {
        XCTAssertEqual(Glyph.all.count, 9)
        for (i, shapes) in (Glyph.all + [[.path(Glyph.captain)]]).enumerated() {
            for s in shapes {
                guard case .path(let d) = s else { continue }
                let ops = SVGPath.parse(d)
                XCTAssertFalse(ops.isEmpty, "glyph \(i)")
                if case .move = ops[0] {} else { XCTFail("glyph \(i) starts with \(ops[0])") }
                for op in ops {
                    switch op {
                    case .move(let x, let y), .line(let x, let y), .cubic(_, _, _, _, let x, let y):
                        XCTAssert((0...24).contains(x) && (0...24).contains(y), "glyph \(i): \(op)")
                    case .close: break
                    }
                }
            }
        }
    }

    func testRelativeAndShorthand() {
        XCTAssertEqual(SVGPath.parse("M10 4h4"), [.move(10, 4), .line(14, 4)])
        XCTAssertEqual(SVGPath.parse("M1 1 2 2l1-1z"), [.move(1, 1), .line(2, 2), .line(3, 1), .close])
        XCTAssertEqual(SVGPath.parse("M.5.5V-1.5"), [.move(0.5, 0.5), .line(0.5, -1.5)])
    }

    func testArcEndsWhereItShould() {
        let ops = SVGPath.parse("M9.5 16.5a2.5 2.5 0 0 0 5 0")
        guard case .cubic(_, _, _, _, let x, let y)? = ops.last else { return XCTFail() }
        XCTAssertEqual(x, 14.5, accuracy: 1e-9)
        XCTAssertEqual(y, 16.5, accuracy: 1e-9)
        // A half circle below the line dips to y = 19.
        let lowest = ops.compactMap { op -> Double? in
            if case .cubic(_, let y1, _, let y2, _, _) = op { return max(y1, y2) } else { return nil }
        }.max() ?? 0
        XCTAssertGreaterThan(lowest, 18)
    }
}

final class BubbleTests: XCTestCase {
    func testStates() {
        var b = Board()
        var held = Mate(id: "h", number: 1, status: .waiting, attention: .settled)
        held.queued = [QueuedMessage(id: "q", text: "x", createdAt: 1, holdUntil: 5)]
        b.mates = ["h": held]
        XCTAssertEqual(b.bubble(of: held), .held)
        XCTAssertFalse(BubbleState.held.floats)
        let parent = Mate(id: "p", number: 2, status: .running, attention: .working)
        b.mates["p"] = parent
        b.approvals["a"] = Approval(id: "a", mateId: "p", toolName: "Bash", description: "", inputPreview: "", createdAt: 1)
        XCTAssertEqual(b.bubble(of: parent), .ask)
    }
}

final class TurnTests: XCTestCase {
    func testDecodesTurnFrames() {
        let f = StreamFrame.parse(#"{"seq":12,"type":"turn","mate_id":"m1","turn":"u1","started_at":100,"entries":[{"kind":"tool","text":"Bash bun test","at":101,"id":"toolu_1","status":"running"},{"kind":"plan","text":"?","at":102}],"updates":[{"id":"toolu_0","status":"failed","exit_code":1,"ended_at":99}],"draft":{"kind":"text","text":"Tests pa"}}"#)
        guard case .turn(let u)? = f?.event else { return XCTFail("not a turn") }
        XCTAssertEqual(u.mateId, "m1")
        XCTAssertEqual(u.entries.map(\.kind), [.tool, .text])
        XCTAssertEqual(u.draft, .set(TurnDraft(kind: .text, text: "Tests pa")))

        let cleared = StreamFrame.parse(#"{"seq":13,"type":"turn","mate_id":"m1","turn":"u1","started_at":100,"draft":null}"#)
        guard case .turn(let c)? = cleared?.event else { return XCTFail("not a turn") }
        XCTAssertEqual(c.draft, .clear)

        let kept = StreamFrame.parse(#"{"seq":14,"type":"turn","mate_id":"m1","turn":"u1","started_at":100,"ended_at":190}"#)
        guard case .turn(let k)? = kept?.event else { return XCTFail("not a turn") }
        XCTAssertEqual(k.draft, .keep)
        XCTAssertEqual(k.endedAt, 190)
    }

    func testDraftGrowsByAppendsThatFollowIt() {
        var t = Turn(id: "u1", startedAt: 1)
        let frame = { (json: String) -> TurnUpdate in
            guard case .turn(let u)? = StreamFrame.parse(json)?.event else { fatalError("not a turn") }
            return u
        }
        t.apply(frame(#"{"type":"turn","mate_id":"m1","turn":"u1","started_at":1,"draft":{"kind":"text","text":"Hel","rev":1}}"#))
        t.apply(frame(#"{"type":"turn","mate_id":"m1","turn":"u1","started_at":1,"draft_append":{"rev":2,"text":"lo"}}"#))
        XCTAssertEqual(t.draft, TurnDraft(kind: .text, text: "Hello", rev: 2))
        // A missed append: the next one waits for a whole draft.
        t.apply(frame(#"{"type":"turn","mate_id":"m1","turn":"u1","started_at":1,"draft_append":{"rev":4,"text":"!"}}"#))
        XCTAssertEqual(t.draft?.text, "Hello")
        t.apply(frame(#"{"type":"turn","mate_id":"m1","turn":"u1","started_at":1,"draft":{"kind":"text","text":"Hello there","rev":5}}"#))
        XCTAssertEqual(t.draft?.text, "Hello there")
    }

    private func turnFrame(_ seq: UInt64, _ draft: TurnUpdate.DraftChange = .keep, append: DraftAppend? = nil,
                           turn: String = "u1", ended: Int64? = nil) -> StreamFrame {
        StreamFrame(seq: seq, event: .turn(TurnUpdate(
            mateId: "m1", turn: turn, startedAt: 1, draft: draft, draftAppend: append, endedAt: ended
        )))
    }

    func testASkippedRevReadsTheTurnsAgainThenLaterAppendsLand() {
        var b = Board()
        b.apply(StreamFrame(seq: nil, event: .snapshot(mates: [Mate(id: "m1", number: 1)], approvals: [])))
        b.apply(turnFrame(1, .set(TurnDraft(kind: .text, text: "Hel", rev: 1))))
        b.apply(turnFrame(2, append: DraftAppend(rev: 2, text: "lo")))
        XCTAssertEqual(b.takeStaleTurns(), [])
        // rev 3 never arrives.
        b.apply(turnFrame(4, append: DraftAppend(rev: 4, text: " the")))
        XCTAssertEqual(b.turns["m1"]?.draft?.text, "Hello", "a gap changes nothing by itself")
        XCTAssertEqual(b.takeStaleTurns(), ["m1"])
        XCTAssertEqual(b.takeStaleTurns(), [], "taken once")

        // The app begins one read; what streams meanwhile is held, not flagged.
        b.beginLoadTurns(of: "m1")
        b.apply(turnFrame(5, append: DraftAppend(rev: 5, text: "re")))
        XCTAssertEqual(b.takeStaleTurns(), [])
        b.load(turns: [Turn(id: "u1", startedAt: 1, draft: TurnDraft(kind: .text, text: "Hello the", rev: 4))], for: "m1")
        XCTAssertEqual(b.turns["m1"]?.draft, TurnDraft(kind: .text, text: "Hello there", rev: 5))

        b.apply(turnFrame(6, append: DraftAppend(rev: 6, text: "!")))
        XCTAssertEqual(b.turns["m1"]?.draft?.text, "Hello there!")
        XCTAssertEqual(b.takeStaleTurns(), [])
    }

    func testARepeatedAppendIsAppliedOnceAndIsNoGap() {
        var b = Board()
        b.apply(StreamFrame(seq: nil, event: .snapshot(mates: [Mate(id: "m1", number: 1)], approvals: [])))
        b.apply(turnFrame(1, .set(TurnDraft(kind: .text, text: "Hel", rev: 1))))
        b.apply(turnFrame(2, append: DraftAppend(rev: 2, text: "lo")))
        b.apply(turnFrame(2, append: DraftAppend(rev: 2, text: "lo")))
        XCTAssertEqual(b.turns["m1"]?.draft, TurnDraft(kind: .text, text: "Hello", rev: 2))
        XCTAssertEqual(b.takeStaleTurns(), [])
    }

    func testAReplayedOlderWholeDraftDoesNotRollBack() {
        var t = Turn(id: "u1", startedAt: 1, draft: TurnDraft(kind: .text, text: "Hello there", rev: 5))
        t.apply(TurnUpdate(mateId: "m1", turn: "u1", startedAt: 1, draft: .set(TurnDraft(kind: .text, text: "Hello", rev: 3))))
        XCTAssertEqual(t.draft, TurnDraft(kind: .text, text: "Hello there", rev: 5))
        t.apply(TurnUpdate(mateId: "m1", turn: "u1", startedAt: 1, draftAppend: DraftAppend(rev: 6, text: "!")))
        XCTAssertEqual(t.draft?.text, "Hello there!")
        // A null draft still clears it.
        t.apply(TurnUpdate(mateId: "m1", turn: "u1", startedAt: 1, draft: .clear))
        XCTAssertNil(t.draft)
    }

    func testWhatCountsAsAMissedDraft() {
        let running = Turn(id: "u1", startedAt: 1, draft: TurnDraft(kind: .text, text: "Hi", rev: 2))
        let ap = { (rev: UInt32, turn: String) in
            TurnUpdate(mateId: "m1", turn: turn, startedAt: 1, draftAppend: DraftAppend(rev: rev, text: "x"))
        }
        XCTAssertFalse(Turn.missesDraft(running, ap(3, "u1")), "the next one")
        XCTAssertFalse(Turn.missesDraft(running, ap(2, "u1")), "a repeat")
        XCTAssertTrue(Turn.missesDraft(running, ap(4, "u1")), "one skipped")
        XCTAssertTrue(Turn.missesDraft(nil, ap(4, "u1")), "no turn yet")
        XCTAssertTrue(Turn.missesDraft(running, ap(2, "u2")), "a turn whose start was missed")
        XCTAssertTrue(Turn.missesDraft(Turn(id: "u1", startedAt: 1), ap(2, "u1")), "no draft to extend")
        XCTAssertFalse(Turn.missesDraft(Turn(id: "u1", startedAt: 1, endedAt: 5), ap(2, "u1")), "the turn ended")
        let whole = TurnUpdate(mateId: "m1", turn: "u1", startedAt: 1, draft: .set(TurnDraft(kind: .text, text: "Hi!", rev: 9)))
        XCTAssertFalse(Turn.missesDraft(running, whole), "a whole draft")
    }

    func testBoardKeepsTheLatestTurn() {
        var b = Board()
        b.apply(StreamFrame(seq: nil, event: .snapshot(mates: [Mate(id: "m1", number: 1)], approvals: [])))
        let step = TurnEntry(kind: .tool, text: "Edit a.swift", at: 2)
        b.apply(StreamFrame(seq: 1, event: .turn(TurnUpdate(mateId: "m1", turn: "u1", startedAt: 1, entries: [step], draft: .set(TurnDraft(kind: .text, text: "Do"))))))
        b.apply(StreamFrame(seq: 2, event: .turn(TurnUpdate(mateId: "m1", turn: "u1", startedAt: 1, entries: [step]))))
        XCTAssertEqual(b.turns["m1"]?.steps, 2)
        XCTAssertEqual(b.turns["m1"]?.draft?.text, "Do")
        XCTAssertEqual(b.turns["m1"]?.isRunning, true)

        b.apply(StreamFrame(seq: 3, event: .turn(TurnUpdate(mateId: "m1", turn: "u1", startedAt: 1, endedAt: 9))))
        XCTAssertEqual(b.turns["m1"]?.isRunning, false)
        XCTAssertNil(b.turns["m1"]?.draft)

        // The next turn replaces the last one.
        b.apply(StreamFrame(seq: 4, event: .turn(TurnUpdate(mateId: "m1", turn: "u2", startedAt: 20))))
        XCTAssertEqual(b.turns["m1"]?.id, "u2")
        XCTAssertEqual(b.turns["m1"]?.entries, [])

        b.apply(StreamFrame(seq: 5, event: .mateClosed(id: "m1")))
        XCTAssertNil(b.turns["m1"])
    }

    func testSnapshotClearsStaleTurnsAndOldApprovals() {
        var b = Board()
        b.apply(StreamFrame(seq: nil, event: .snapshot(
            mates: [Mate(id: "m1", number: 1, status: .running, attention: .working)], approvals: [])))
        let step = TurnEntry(kind: .tool, text: "Bash cargo test", at: 2)
        b.apply(StreamFrame(seq: 1, event: .turn(TurnUpdate(mateId: "m1", turn: "u1", startedAt: 1, entries: [step], draft: .set(TurnDraft(kind: .text, text: "Working"))))))
        b.apply(StreamFrame(seq: 2, event: .approval(Approval(id: "old", mateId: "m1", toolName: "Bash", description: "", inputPreview: "rm", createdAt: 1))))
        XCTAssertNotNil(b.turns["m1"])
        XCTAssertNotNil(b.approvals["old"])

        let fresh = Approval(id: "cur", mateId: "m1", toolName: "Edit", description: "", inputPreview: "a.swift", createdAt: 5)
        b.apply(StreamFrame(seq: nil, event: .snapshot(
            mates: [Mate(id: "m1", number: 1, status: .ask, attention: .needsYou)], approvals: [fresh])))
        XCTAssertNil(b.turns["m1"], "a fresh snapshot drops stale pre-reconnect turns")
        XCTAssertNil(b.approvals["old"])
        XCTAssertEqual(b.approvals["cur"], fresh)
        XCTAssertEqual(b.mates["m1"]?.status, .ask)
    }

    func testAllowOnANotificationOpensTheAskInsteadOfApproving() {
        var b = Board()
        let ask = Approval(id: "a1", mateId: "m1", toolName: "Bash", description: "",
                           inputPreview: "git push\n--force", createdAt: 1)
        b.apply(StreamFrame(seq: nil, event: .snapshot(
            mates: [Mate(id: "m1", number: 1, status: .ask, attention: .needsYou)], approvals: [ask])))

        XCTAssertEqual(b.response(to: .allow, mate: "m1", about: "a1"), .review(mateId: "m1"))
        XCTAssertEqual(b.response(to: nil, mate: "m1", about: "a1"), .review(mateId: "m1"))
        XCTAssertEqual(b.response(to: .deny, mate: "m1", about: "a1"), .deny(ask))

        // Answered elsewhere already: Allow opens the conversation, Deny does nothing.
        XCTAssertEqual(b.response(to: .allow, mate: "m1", about: "gone"), .conversation(mateId: "m1"))
        XCTAssertNil(b.response(to: .deny, mate: "m1", about: "gone"))
    }

    func testBoardKeepsTheNewestArtifact() {
        func view(_ latest: Int, title: String = "Meal plan", mate: String = "m1") -> ArtifactView {
            ArtifactView(id: "a1", mateId: mate, workspaceId: 1, title: title, kind: .doc, name: "meal-plan.md",
                         latest: latest, createdAt: 1, updatedAt: Int64(latest), versions: [])
        }
        var b = Board()
        b.apply(StreamFrame(seq: nil, event: .snapshot(mates: [Mate(id: "m1", number: 1)], approvals: [])))
        b.merge(artifact: view(2))
        b.apply(StreamFrame(seq: 1, event: .artifact(view(3))))
        XCTAssertEqual(b.artifacts["a1"]?.latest, 3)

        // A list that loaded before v3 was published doesn't take it back.
        b.merge(artifact: view(2))
        XCTAssertEqual(b.artifacts["a1"]?.latest, 3)

        // The same version with a new title replaces it.
        b.apply(StreamFrame(seq: 2, event: .artifact(view(3, title: "Meals"))))
        XCTAssertEqual(b.artifacts["a1"]?.title, "Meals")

        b.apply(StreamFrame(seq: 3, event: .mateClosed(id: "m1")))
        XCTAssertNil(b.artifacts["a1"])
    }

    func testAViewerOnTheLatestMovesToANewVersion() {
        let shown = ArtifactShown.open(at: 2, latest: 2)
        XCTAssertTrue(shown.follow)
        XCTAssertEqual(shown.onLatest(2), shown)
        let moved = shown.onLatest(3)
        XCTAssertEqual(moved, ArtifactShown(version: 3, follow: true, moved: true))
        XCTAssertNil(moved.available(3))
    }

    func testAViewerOnAnOlderVersionStaysAndOffersTheLatest() {
        // Opened from an older card, or picked from the menu.
        let shown = ArtifactShown.open(at: 1, latest: 2)
        XCTAssertFalse(shown.follow)
        XCTAssertEqual(shown.available(2), 2)
        let after = shown.onLatest(3)
        XCTAssertEqual(after, shown)
        XCTAssertEqual(after.available(3), 3)
        // Not known yet: taken as the latest.
        XCTAssertTrue(ArtifactShown.open(at: 4).follow)
    }

    func testTurnKeepsTheNewestSteps() {
        var t = Turn(id: "u", startedAt: 0)
        let many = (0..<(Turn.keep + 5)).map { TurnEntry(kind: .tool, text: "s\($0)", at: Int64($0)) }
        t.apply(TurnUpdate(mateId: "m", turn: "u", startedAt: 0, entries: many))
        XCTAssertEqual(t.entries.count, Turn.keep)
        XCTAssertEqual(t.entries.first?.text, "s5")
    }

    func testAskKinds() {
        XCTAssertEqual(AskKind(tool: "Bash"), .command)
        XCTAssertEqual(AskKind(tool: "MultiEdit"), .edit)
        XCTAssertEqual(AskKind(tool: "WebFetch"), .internet)
        XCTAssertEqual(AskKind(tool: "mcp__github__create_pr"), .connector("Github"))
        XCTAssertEqual(AskKind(tool: "Task"), .tool("Task"))
    }

    func testDecodesTurnsFromRestEndpoint() throws {
        let json = """
        [
          {
            "turn": "u1",
            "started_at": 1000,
            "entries": [
              {"kind": "tool", "text": "Read Board.swift", "at": 1100, "id": "c1", "status": "done"},
              {"kind": "text", "text": "Checking turns", "at": 1200}
            ],
            "draft": {"kind": "text", "text": "Almost", "rev": 3},
            "plan": [{"text": "step 1", "state": "running"}],
            "ended_at": null
          }
        ]
        """
        let list = try Wire.decoder().decode([Turn].self, from: Data(json.utf8))
        XCTAssertEqual(list.count, 1)
        XCTAssertEqual(list[0].id, "u1")
        XCTAssertEqual(list[0].startedAt, 1000)
        XCTAssertEqual(list[0].entries.count, 2)
        XCTAssertEqual(list[0].draft, TurnDraft(kind: .text, text: "Almost", rev: 3))
        XCTAssertTrue(list[0].isRunning)
    }

    func testLoadTurnsHydratesAndReplaysInFlightUpdatesWithoutDuplicates() {
        var b = Board()
        b.apply(StreamFrame(seq: nil, event: .snapshot(mates: [Mate(id: "m1", number: 1)], approvals: [])))
        b.beginLoadTurns(of: "m1")

        // Stream delivers step 2 (already in the GET answer) and step 3 (newer) while GET is in flight.
        let s1 = TurnEntry(kind: .tool, text: "Read a", at: 100)
        let s2 = TurnEntry(kind: .tool, text: "Read b", at: 200)
        let s3 = TurnEntry(kind: .tool, text: "Edit b", at: 300)
        b.apply(StreamFrame(seq: 1, event: .turn(TurnUpdate(
            mateId: "m1", turn: "t1", startedAt: 50, entries: [s2], draft: .set(TurnDraft(kind: .text, text: "hi", rev: 1))
        ))))
        b.apply(StreamFrame(seq: 2, event: .turn(TurnUpdate(
            mateId: "m1", turn: "t1", startedAt: 50, entries: [s3], draftAppend: DraftAppend(rev: 2, text: " there")
        ))))

        let fetched = [Turn(id: "t1", startedAt: 50, entries: [s1, s2], draft: TurnDraft(kind: .text, text: "hi", rev: 1))]
        b.load(turns: fetched, for: "m1")

        let turn = b.turns["m1"]
        XCTAssertEqual(turn?.id, "t1")
        XCTAssertEqual(turn?.entries, [s1, s2, s3])
        XCTAssertEqual(turn?.draft, TurnDraft(kind: .text, text: "hi there", rev: 2))
    }

    func testHelloVersionHandshake() {
        let withLevels = StreamFrame.parse(
            #"{"type":"hello","protocol":2,"epoch":"e1","seq":4,"caps":["resume"],"host":"Mac","api_level":5,"min_client_level":1}"#
        )
        guard case .hello(let h) = withLevels?.event else { return XCTFail("expected hello") }
        XCTAssertEqual(h.apiLevel, 5)
        XCTAssertEqual(h.minClientLevel, 1)
        XCTAssertEqual(h.compatibility(clientProtocol: 2, clientApiLevel: 5, minServerApiLevel: 1), .ok)
        XCTAssertEqual(h.compatibility(clientProtocol: 2, clientApiLevel: 5, minServerApiLevel: 6), .updateMac)

        let requiresNewerApp = Hello(protocolVersion: 2, epoch: "e1", seq: 0, caps: [], host: "Mac", apiLevel: 9, minClientLevel: 6)
        XCTAssertEqual(requiresNewerApp.compatibility(clientProtocol: 2, clientApiLevel: 5, minServerApiLevel: 1), .updateApp)

        let olderProtocol = Hello(protocolVersion: 1, epoch: "e1", seq: 0, caps: [], host: "Mac")
        XCTAssertEqual(olderProtocol.compatibility(clientProtocol: 2, clientApiLevel: 5, minServerApiLevel: 1), .updateMac)

        let newerProtocol = Hello(protocolVersion: 3, epoch: "e1", seq: 0, caps: [], host: "Mac")
        XCTAssertEqual(newerProtocol.compatibility(clientProtocol: 2, clientApiLevel: 5, minServerApiLevel: 1), .updateApp)

        // Older Macs omit api_level and min_client_level and stay compatible.
        let legacy = StreamFrame.parse(
            #"{"type":"hello","protocol":2,"epoch":"e1","seq":0,"caps":[],"host":"Mac"}"#
        )
        guard case .hello(let old) = legacy?.event else { return XCTFail("expected legacy hello") }
        XCTAssertNil(old.apiLevel)
        XCTAssertNil(old.minClientLevel)
        XCTAssertEqual(old.compatibility(), .ok)
    }
}
