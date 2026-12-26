import XCTest
@testable import TtylKit

/// What keeps the app light while mates write: which frames redraw, frames
/// taken together, the draft's blocks, and the scroll that follows them.
final class LiveTests: XCTestCase {
    private func frame(_ json: String) -> StreamFrame { StreamFrame.parse(json)! }

    // ---- which frames redraw --------------------------------------------------

    func testADraftFrameRedrawsNoScreen() {
        var b = Board()
        XCTAssertFalse(b.take(frame(#"{"type":"turn","mate_id":"m1","turn":"u1","started_at":1,"draft":{"kind":"text","text":"Hel","rev":1}}"#)).redraws)
        XCTAssertFalse(b.take(frame(#"{"type":"turn","mate_id":"m1","turn":"u1","started_at":1,"draft_append":{"rev":2,"text":"lo"}}"#)).redraws)
        XCTAssertEqual(b.turns["m1"]?.draft?.text, "Hello", "it still lands")
        XCTAssertFalse(b.take(frame(#"{"type":"turn","mate_id":"m1","turn":"u1","started_at":1,"entries":[{"kind":"tool","text":"Bash ls","at":2}]}"#)).redraws)
    }

    func testWordsHomeShowsRedraw() {
        var b = Board()
        XCTAssertTrue(b.take(frame(#"{"type":"turn","mate_id":"m1","turn":"u1","started_at":1,"entries":[{"kind":"text","text":"Reading","at":2}]}"#)).redraws)
        XCTAssertTrue(b.take(frame(#"{"type":"turn","mate_id":"m1","turn":"u2","started_at":3}"#)).redraws, "a new turn takes the last one's words away")
    }

    func testAnEventThatChangesNothingRedrawsNothing() {
        var b = Board()
        let usage = StreamFrame(seq: 1, event: .usage(Usage()))
        XCTAssertFalse(b.take(usage).redraws)
        XCTAssertFalse(b.take(StreamFrame(seq: 2, event: .other("crew_feed"))).redraws)
        XCTAssertFalse(b.take(StreamFrame(seq: 3, event: .approvalResolved(id: "a1", mateId: "m1"))).redraws)
        let w = StreamFrame(seq: 4, event: .workspace(Workspace(n: 1)))
        XCTAssertTrue(b.take(w).redraws)
        XCTAssertFalse(b.take(w).redraws, "the same again")
        XCTAssertTrue(b.take(StreamFrame(seq: 5, event: .workspaceRemoved(n: 1))).redraws)
    }

    // ---- frames taken together ------------------------------------------------

    func testTheInboxGivesEveryFrameInOrderThenTheError() async throws {
        let inbox = FrameInbox()
        for i in 1...3 { await inbox.put(StreamFrame(seq: UInt64(i), event: .other("x"))) }
        await inbox.end(URLError(.networkConnectionLost))
        let seqs = try await inbox.take().map(\.seq)
        XCTAssertEqual(seqs, [1, 2, 3])
        do {
            _ = try await inbox.take()
            XCTFail("the stream's end comes after its frames")
        } catch { XCTAssertEqual((error as? URLError)?.code, .networkConnectionLost) }
    }

    func testTheInboxWaitsForAFrame() async throws {
        let inbox = FrameInbox()
        async let taken = inbox.take()
        try await Task.sleep(for: .milliseconds(20))
        await inbox.put(StreamFrame(seq: 7, event: .other("x")))
        let seqs = try await taken.map(\.seq)
        XCTAssertEqual(seqs, [7])
        await inbox.end(nil)
        let rest = try await inbox.take()
        XCTAssertTrue(rest.isEmpty)
    }

    // ---- the draft's blocks ---------------------------------------------------

    /// Texts whose lines read otherwise once more of them is there.
    private let texts = [
        "Hello **there**, world.\n\nSecond paragraph\nover two lines.\n\n- one\n- two\n  - nested\n\n1. first\n2. second\n",
        "para\n#hash is not a heading\n# Heading\ntext\n#",
        "before\n```swift\nlet a = 1\n\n# not a heading\n- nor an item\n```\nafter\n```\nopen",
        "intro\n| a | b |\n|---|---|\n| 1 | 2 |\n| 3 | 4 |\n\ndone | not a table\nplain\n",
        "x\n\na | b\n---|--- no\n---\n***\n> quote\n> more\nafter > quote\n",
        "crlf\r\n\r\n- item\r\n- other\r\n\r\n```\r\ncode\r\n```\r\nend",
        "ünïcode 👩‍👩‍👧 naïve\n\n- [ ] täsk\n- [x] dönë\n\n~~~\n🙂\n~~~\n",
        "\n\n\n   \n- a\n\n\n- b",
    ]

    func testTheDraftsBlocksReadAsTheWholeTextDoes() {
        for text in texts {
            for step in [1, 2, 3, 7] {
                var draft = DraftBlocks()
                let bytes = Array(text.unicodeScalars)
                var i = 0
                while i < bytes.count {
                    i = min(i + step, bytes.count)
                    var s = String.UnicodeScalarView()
                    s.append(contentsOf: bytes[..<i])
                    let now = String(s)
                    draft.update(now)
                    XCTAssertEqual(draft.blocks, Markdown.blocks(now), "\(now.debugDescription), \(step) at a time")
                }
            }
        }
    }

    func testAnotherTextStartsOver() {
        var draft = DraftBlocks("one\n\ntwo\n\nthree")
        draft.update("four\n\nfive")
        XCTAssertEqual(draft.blocks, [.paragraph("four"), .paragraph("five")])
        draft.update("")
        XCTAssertEqual(draft.blocks, [])
    }

    // ---- following the end ----------------------------------------------------

    private func place(_ below: Double, _ content: Double = 2000, _ viewport: Double = 600) -> ScrollFollow.Place {
        ScrollFollow.Place(below: below, content: content, viewport: viewport)
    }

    func testItFollowsTheWordsUntilYouScrollUp() {
        var f = ScrollFollow()
        XCTAssertTrue(f.moved(from: place(0), to: place(50, 2050)), "a line more")
        XCTAssertFalse(f.moved(from: place(50, 2050), to: place(0, 2050)), "there")
        XCTAssertFalse(f.moved(from: place(0, 2050), to: place(120, 2050)), "you scroll up")
        XCTAssertFalse(f.on)
        XCTAssertFalse(f.moved(from: place(120, 2050), to: place(170, 2100)), "more words leave you where you read")
        XCTAssertFalse(f.moved(from: place(170, 2100), to: place(20, 2100)))
        XCTAssertFalse(f.on, "near isn't there: a slow scroll up starts here too")
        XCTAssertFalse(f.moved(from: place(20, 2100), to: place(8, 2100)))
        XCTAssertTrue(f.on, "back at the end")
    }

    func testTheKeyboardIsNotAScroll() {
        var f = ScrollFollow()
        XCTAssertTrue(f.moved(from: place(0), to: place(300, 2000, 300)))
        XCTAssertTrue(f.on)
    }

    func testAskingForTheEndFollowsAgain() {
        var f = ScrollFollow()
        _ = f.moved(from: place(0), to: place(400))
        XCTAssertFalse(f.on)
        f.resume()
        XCTAssertTrue(f.moved(from: place(400), to: place(450, 2050)))
    }
}

/// What you say to the Captain, from the send to its answer.
final class CaptainTurnTests: XCTestCase {
    private func mine(_ id: String, _ text: String, _ at: Int64) -> CaptainLine {
        CaptainLine(id: id, role: "owner", text: text, createdAt: at)
    }
    private func reply(_ id: String, _ text: String, _ at: Int64) -> CaptainLine {
        CaptainLine(id: id, role: "router", text: text, createdAt: at)
    }
    private func ids(_ b: Board) -> [String]? { b.captain[1]?.map(\.id) }

    private func said() -> Board {
        var b = Board()
        b.load(captain: CaptainChat(workspace: 1, messages: [mine("c1", "hi", 10), reply("c2", "hello", 11)]))
        b.begin(captain: 1, turn: "t1", mine("pending:t1", "hi", 1000))
        return b
    }

    func testTheMacsLineTakesThePhonesPlace() {
        var b = said()
        XCTAssertEqual(ids(b), ["c1", "c2", "pending:t1"], "the same words said before aren't it")
        b.apply(StreamFrame(seq: 1, event: .captain(workspace: 1, line: mine("o1", "hi", 990))))
        XCTAssertEqual(ids(b), ["c1", "c2", "o1"])
        XCTAssertEqual(b.captainTurns[1]?.count, 1, "it still thinks")
        b.apply(StreamFrame(seq: 2, event: .captain(workspace: 1, line: reply("r1", "On it", 1500))))
        b.fill(captain: CaptainChat(workspace: 1, messages: [mine("o1", "hi", 990), reply("r1", "older", 1500), reply("r2", "missed", 1600)]))
        b.end(captain: 1, turn: "t1")
        XCTAssertEqual(ids(b), ["c1", "c2", "o1", "r1", "r2"])
        XCTAssertEqual(b.captain[1]?[3].text, "On it", "the stream's line is the newer one")
        XCTAssertEqual(b.captainTurns[1], [])
    }

    func testAFailedSayLeavesTheChatAsItWas() {
        var b = said()
        XCTAssertFalse(b.detach(captain: 1, turn: "t1"), "the Mac never got it")
        b.end(captain: 1, turn: "t1")
        XCTAssertEqual(ids(b), ["c1", "c2"])
    }

    func testALostCallEndsWithTheAnswer() {
        var b = said()
        b.merge(captain: 1, mine("o1", "hi", 990))
        XCTAssertTrue(b.detach(captain: 1, turn: "t1"))
        XCTAssertEqual(b.captainTurns[1]?.count, 1)
        // The phone was away: the answer comes with the next read.
        let read = b.beginLoad(captain: 1)
        b.load(captain: CaptainChat(workspace: 1, messages: [mine("o1", "hi", 990), reply("r1", "On it", 1500)]), read: read)
        XCTAssertEqual(b.captainTurns[1], [])
        XCTAssertEqual(ids(b), ["o1", "r1"])
    }

    func testAReadKeepsWhatCameMeanwhile() {
        var b = said()
        let read = b.beginLoad(captain: 1)
        b.merge(captain: 1, reply("s1", "from the stream", 1200))
        b.load(captain: CaptainChat(workspace: 1, messages: [mine("c1", "hi", 10)]), read: read)
        XCTAssertEqual(ids(b), ["c1", "pending:t1", "s1"])
    }

    func testReadsThatOverlapKeepWhatCameMeanwhile() {
        let page = CaptainChat(workspace: 1, messages: [mine("c1", "hi", 10)])
        var b = Board()
        let first = b.beginLoad(captain: 1)
        let second = b.beginLoad(captain: 1)
        b.load(captain: page, read: first)
        b.merge(captain: 1, reply("s1", "from the stream", 20))
        b.load(captain: page, read: second)
        XCTAssertEqual(ids(b), ["c1", "s1"])
    }

    func testAReadThatFailsLeavesTheOtherAlone() {
        var b = Board()
        let first = b.beginLoad(captain: 1)
        let second = b.beginLoad(captain: 1)
        b.cancelLoad(captain: 1, read: first)
        b.merge(captain: 1, reply("s1", "from the stream", 20))
        b.load(captain: CaptainChat(workspace: 1, messages: [mine("c1", "hi", 10)]), read: second)
        XCTAssertEqual(ids(b), ["c1", "s1"])
    }

    func testAnOlderPageDoesntReplaceANewerOne() {
        var b = Board()
        let first = b.beginLoad(captain: 1)
        let second = b.beginLoad(captain: 1)
        b.load(captain: CaptainChat(workspace: 1, messages: [mine("c1", "hi", 10), reply("r1", "On it", 20)]), read: second)
        b.load(captain: CaptainChat(workspace: 1, messages: [mine("c1", "hi", 10)]), read: first)
        XCTAssertEqual(ids(b), ["c1", "r1"])
    }

    func testALongMessageIsKnownByWhatTtyldKeepsOfIt() {
        let exact = String(repeating: "é", count: 4_000)
        for (said, kept) in [(exact, exact), (exact + "é", String(exact.dropLast()) + "…")] {
            var b = Board()
            b.begin(captain: 1, turn: "t1", mine("pending:t1", said, 1000))
            b.merge(captain: 1, mine("o1", kept, 1001))
            XCTAssertEqual(ids(b), ["o1"])
            XCTAssertTrue(b.detach(captain: 1, turn: "t1"), "the Mac has it")
        }
    }

    func testItSaysWhomTheCaptainAsks() throws {
        var b = said()
        let ask = #"{"type":"talking","talk":{"id":"k1","kind":"consult","workspace":1,"from_id":"router","from_label":"Router","to_id":"m2","to_label":"eng","summary":"why?","client_turn":"t1","started_at":5"#
        XCTAssertTrue(b.take(StreamFrame.parse(ask + "}}")!).redraws)
        XCTAssertEqual(b.captainTurns[1]?.first?.asking, "eng")
        _ = b.take(StreamFrame.parse(ask + #","ended_at":9}}"#)!)
        XCTAssertNil(b.captainTurns[1]?.first?.asking)
        XCTAssertFalse(b.take(StreamFrame.parse(ask.replacingOccurrences(of: "t1", with: "t9") + "}}")!).redraws, "another device's turn")
    }

    func testTheTurnsNameGoesWithTheWords() throws {
        let body = try Wire.encoder().encode(CaptainSay(text: "hi", clientTurn: "t1"))
        let o = try JSONSerialization.jsonObject(with: body) as? [String: String]
        XCTAssertEqual(o, ["text": "hi", "client_turn": "t1"])
    }
}
