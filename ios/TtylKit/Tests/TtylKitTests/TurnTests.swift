import XCTest
@testable import TtylKit

final class TurnTests: XCTestCase {
    func testDecodesATurnEvent() {
        let f = StreamFrame.parse(#"{"seq":12,"type":"turn","mate_id":"m1","turn":"u1","started_at":5,"entries":[{"kind":"tool","text":"Read src/a.ts","at":6}],"draft":{"kind":"text","text":"Found it"}}"#)
        guard case .turn(let ev)? = f?.event else { return XCTFail("not a turn") }
        XCTAssertEqual(ev.mateId, "m1")
        XCTAssertEqual(ev.turn, "u1")
        XCTAssertEqual(ev.entries.first?.kind, .tool)
        XCTAssertEqual(ev.entries.first?.tool.name, "Read")
        XCTAssertEqual(ev.entries.first?.tool.rest, "src/a.ts")
        XCTAssertEqual(ev.draft, .set(TurnDraft(kind: .text, text: "Found it")))
        XCTAssertNil(ev.endedAt)
    }

    func testDraftAbsentKeepsNullClears() {
        let keep = StreamFrame.parse(#"{"type":"turn","mate_id":"m1","turn":"u1","started_at":5}"#)
        let clear = StreamFrame.parse(#"{"type":"turn","mate_id":"m1","turn":"u1","started_at":5,"draft":null,"ended_at":9}"#)
        guard case .turn(let k)? = keep?.event, case .turn(let c)? = clear?.event else { return XCTFail() }
        XCTAssertEqual(k.draft, .keep)
        XCTAssertEqual(c.draft, .set(nil))
        XCTAssertEqual(c.endedAt, 9)
    }

    func testBoardFoldsTurns() {
        var b = Board()
        let step = TurnEntry(kind: .tool, text: "Bash pnpm test", at: 6)
        b.apply(StreamFrame(seq: 1, event: .turn(TurnEvent(mateId: "m1", turn: "u1", startedAt: 5, entries: [step],
                                                            draft: .set(TurnDraft(kind: .text, text: "Run"))))))
        // The same step again (a fetch racing the stream) is not doubled.
        b.apply(StreamFrame(seq: 2, event: .turn(TurnEvent(mateId: "m1", turn: "u1", startedAt: 5, entries: [step]))))
        XCTAssertEqual(b.turns["m1"]?.count, 1)
        XCTAssertEqual(b.turns["m1"]?.first?.entries.count, 1)
        XCTAssertEqual(b.liveTurn(of: "m1")?.draft?.text, "Run")
        XCTAssertEqual(b.liveTurn(of: "m1")?.currentStep?.text, "Bash pnpm test")

        b.apply(StreamFrame(seq: 3, event: .turn(TurnEvent(mateId: "m1", turn: "u1", startedAt: 5, draft: .set(nil), endedAt: 70_000))))
        XCTAssertNil(b.liveTurn(of: "m1"))
        XCTAssertNil(b.turns["m1"]?.first?.draft)
        XCTAssertEqual(b.turns["m1"]?.first?.endedAt, 70_000)

        b.apply(StreamFrame(seq: 4, event: .mateClosed(id: "m1")))
        XCTAssertNil(b.turns["m1"])
    }

    func testKeepsTheLastFewTurns() {
        var list: [Turn] = []
        for i in 0..<12 {
            list = Turns.merge(list, TurnEvent(mateId: "m", turn: "u\(i)", startedAt: Int64(i), endedAt: Int64(i + 1)))
        }
        XCTAssertEqual(list.count, Turns.kept)
        XCTAssertEqual(list.first?.turn, "u3")
    }

    func testLoadKeepsStreamedSteps() throws {
        var b = Board()
        b.apply(StreamFrame(seq: 1, event: .turn(TurnEvent(mateId: "m1", turn: "u1", startedAt: 5,
                                                            entries: [TurnEntry(kind: .tool, text: "Edit b.ts", at: 9)]))))
        let json = #"[{"turn":"u1","started_at":5,"entries":[{"kind":"tool","text":"Read a.ts","at":6}]}]"#
        let loaded = try Wire.decoder().decode([Turn].self, from: Data(json.utf8))
        b.load(turns: loaded, for: "m1")
        XCTAssertEqual(b.turns["m1"]?.first?.entries.map(\.text), ["Read a.ts", "Edit b.ts"])
    }

    func testDuration() {
        XCTAssertEqual(Turn.duration(ms: 40_000), "40s")
        XCTAssertEqual(Turn.duration(ms: 112_000), "1m 52s")
        XCTAssertEqual(Turn.duration(ms: 3_780_000), "1h 3m")
    }
}
