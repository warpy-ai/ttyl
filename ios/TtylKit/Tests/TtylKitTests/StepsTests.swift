import XCTest
@testable import TtylKit

/// The Mac's words (app/src/lib/steps.ts), so these cases read as its tests do.
private let english = StepWords(
    phrase: { kind, n, live in
        let one = n == 1
        switch kind {
        case .run: return live ? (one ? "Running 1 command" : "Running \(n) commands") : (one ? "Ran 1 command" : "Ran \(n) commands")
        case .read: return live ? (one ? "Reading 1 file" : "Reading \(n) files") : (one ? "Read 1 file" : "Read \(n) files")
        case .edit: return live ? (one ? "Editing 1 file" : "Editing \(n) files") : (one ? "Edited 1 file" : "Edited \(n) files")
        case .search: return live ? (one ? "Running 1 search" : "Running \(n) searches") : (one ? "Searched once" : "Searched \(n) times")
        case .fetch: return live ? (one ? "Fetching 1 page" : "Fetching \(n) pages") : (one ? "Fetched 1 page" : "Fetched \(n) pages")
        case .agent: return live ? (one ? "Running 1 agent" : "Running \(n) agents") : (one ? "Ran 1 agent" : "Ran \(n) agents")
        case .step: return one ? "1 step" : "\(n) steps"
        }
    },
    thinking: { $0 ? "Thinking" : "Thought" },
    more: { $0 == 1 ? "and 1 more" : "and \($0) more" },
    failed: { $0 == 1 ? "1 failed" : "\($0) failed" })

final class StepsTests: XCTestCase {
    private var at: Int64 = 0
    private func entry(_ kind: TurnEntryKind, _ text: String) -> TurnEntry {
        at += 1
        return TurnEntry(kind: kind, text: text, at: at)
    }
    private func tool(_ s: String) -> TurnEntry { entry(.tool, s) }
    private func text(_ s: String) -> TurnEntry { entry(.text, s) }
    private func thinking(_ s: String) -> TurnEntry { entry(.thinking, s) }
    private func error(_ s: String) -> TurnEntry { entry(.error, s) }

    private func summary(_ steps: [TurnEntry], live: Bool = false) -> String {
        StepSummary(steps, live: live).line(english)
    }

    /// Each segment as its text, or the lines of its group.
    private func shape(_ entries: [TurnEntry]) -> [[String]] {
        Turn.segments(entries).map {
            switch $0 {
            case .text(let e): return [e.text]
            case .group(let g): return ["group"] + g.steps.map(\.text)
            }
        }
    }

    private func frame(_ json: String) -> TurnUpdate {
        guard case .turn(let u)? = StreamFrame.parse(json)?.event else { fatalError("not a turn: \(json)") }
        return u
    }

    // ---- segments ------------------------------------------------------------

    func testTheMatesWordsStayApartAndTheToolsBetweenThemGroup() {
        XCTAssertEqual(
            shape([text("Looking."), tool("Bash ls"), tool("Read a.ts"), text("Found it."), tool("Edit a.ts"), text("Done.")]),
            [["Looking."], ["group", "Bash ls", "Read a.ts"], ["Found it."], ["group", "Edit a.ts"], ["Done."]])
    }

    func testThinkingAndErrorsJoinTheGroupNextToThem() {
        XCTAssertEqual(
            shape([text("Start."), thinking("plan"), tool("Bash bun test"), error("exit 1"), thinking("hm"), text("Fixed.")]),
            [["Start."], ["group", "plan", "Bash bun test", "exit 1", "hm"], ["Fixed."]])
        XCTAssertEqual(shape([text("A"), thinking("why"), text("B")]), [["A"], ["group", "why"], ["B"]])
    }

    func testOnlyToolsIsOneGroupAndNoneIsNoSegment() {
        XCTAssertEqual(shape([tool("Bash a"), tool("Bash b")]), [["group", "Bash a", "Bash b"]])
        XCTAssertEqual(Turn.segments([]), [])
    }

    func testEachGroupKeepsItsIdAsEntriesArrive() {
        let first = [text("A"), tool("Bash a"), text("B"), tool("Read x")]
        let ids = { (es: [TurnEntry]) in
            Turn.segments(es).compactMap { if case .group(let g) = $0 { return g.id } else { return nil } }
        }
        let before = ids(first)
        let after = ids(first + [tool("Read y"), text("C"), tool("Bash z")])
        XCTAssertEqual(Array(after.prefix(2)), before)
        XCTAssertEqual(Set(after).count, 3)
    }

    func testTheLiveGroupIsTheLastOneWhileTheTurnRunsAndIsntWriting() {
        var turn = Turn(id: "u1", startedAt: 0, entries: [text("A"), tool("Bash a"), tool("Bash b")])
        XCTAssertEqual(turn.liveGroup?.steps.map(\.text), ["Bash a", "Bash b"])
        turn.draft = TurnDraft(kind: .thinking, text: "hm")
        XCTAssertNotNil(turn.liveGroup, "thinking keeps the group going")
        turn.draft = TurnDraft(kind: .text, text: "  ")
        XCTAssertNotNil(turn.liveGroup, "an empty draft isn't writing")
        turn.draft = TurnDraft(kind: .text, text: "So")
        XCTAssertNil(turn.liveGroup, "writing again")
        turn.draft = nil
        turn.entries.append(text("Done."))
        XCTAssertNil(turn.liveGroup, "the mate's words came last")
        turn.entries.append(tool("Bash c"))
        turn.endedAt = 9
        XCTAssertNil(turn.liveGroup, "the turn ended")
    }

    // ---- summary -------------------------------------------------------------

    func testOneKindSingularAndPlural() {
        XCTAssertEqual(summary([tool("Bash a"), tool("Bash b"), tool("Bash c")]), "Ran 3 commands")
        XCTAssertEqual(summary([tool("Read a.ts")]), "Read 1 file")
        XCTAssertEqual(summary([tool("Grep foo"), tool("Glob *.ts"), tool("WebSearch bun")]), "Searched 3 times")
        XCTAssertEqual(summary([tool("WebFetch https://x.dev")]), "Fetched 1 page")
    }

    func testTwoKindsTheMostFrequentFirst() {
        XCTAssertEqual(
            summary([tool("Edit a.ts"), tool("Read a"), tool("Read b"), tool("Write c"), tool("Read d"), tool("Read e")]),
            "Read 4 files, edited 2 files")
        XCTAssertEqual(summary([tool("Bash a"), tool("Edit b")]), "Ran 1 command, edited 1 file", "a tie goes to the earlier kind")
    }

    func testAThirdKindAndBeyondBecomesAndNMore() {
        XCTAssertEqual(
            summary([tool("Bash a"), tool("Bash b"), tool("Bash c"), tool("Read x"), tool("Grep y"), tool("WebFetch z"), tool("Task t")]),
            "Ran 3 commands, read 1 file and 3 more")
    }

    func testErrorsAddHowManyFailed() {
        XCTAssertEqual(summary([tool("Bash a"), error("exit 1"), tool("Bash b"), tool("Bash c"), error("exit 2")]),
                       "Ran 3 commands, 2 failed")
        XCTAssertEqual(summary([tool("Bash a"), error("boom")]), "Ran 1 command, 1 failed")
    }

    func testAFailedStepCountsOnceWithOrWithoutTheErrorLineThatReportsIt() {
        var bad = tool("Bash a")
        bad.exitCode = 2
        XCTAssertEqual(summary([bad, tool("Bash b")]), "Ran 2 commands, 1 failed")
        XCTAssertEqual(summary([bad, error("exit 2"), tool("Bash b")]), "Ran 2 commands, 1 failed")
        var failed = tool("Bash c")
        failed.status = .failed
        XCTAssertEqual(summary([bad, failed, error("boom")]), "Ran 2 commands, 2 failed")
        // Parallel calls: the error line lands after the other call's step.
        XCTAssertEqual(summary([bad, tool("Read a"), error("exit 2")]), "Ran 1 command, read 1 file, 1 failed")
        XCTAssertEqual(summary([bad, tool("Read a"), error("exit 2"), error("boom")]), "Ran 1 command, read 1 file, 2 failed")
    }

    func testLiveWordsItAsStillGoing() {
        XCTAssertEqual(summary([tool("Bash a"), tool("Bash b"), tool("Bash c")], live: true), "Running 3 commands")
        XCTAssertEqual(summary([tool("Read a"), tool("Read b"), tool("Edit c")], live: true), "Reading 2 files, editing 1 file")
    }

    func testCodexAndACPLinesMapToTheSameWords() {
        XCTAssertEqual(summary([tool("Bash npm test"), tool("Bash ls")]), "Ran 2 commands")
        XCTAssertEqual(summary([tool("Edit src/a.ts, src/b.ts")]), "Edited 1 file")
        XCTAssertEqual(summary([tool("Subagent look into it"), tool("Subagent and this")]), "Ran 2 agents")
        XCTAssertEqual(summary([tool("linear list_issues")]), "1 step")
        XCTAssertEqual(summary([tool("ran bun test"), tool("ran ls"), tool("Read file.ts")]), "Ran 2 commands, read 1 file")
    }

    func testAnACPStepsKindDecidesOverItsTitle() {
        var edit = tool("Removing old.ts")
        edit.toolKind = .edit
        var fetch = tool("Looking up tokio")
        fetch.toolKind = .fetch
        XCTAssertEqual(summary([edit, fetch]), "Edited 1 file, fetched 1 page")
        var unknown = tool("Read file.ts")
        unknown.toolKind = .unknown
        XCTAssertEqual(summary([unknown]), "Read 1 file")
    }

    func testAnUnknownToolCountsAsAStep() {
        XCTAssertEqual(summary([tool("Frobnicate x"), tool("Zap")]), "2 steps")
    }

    func testOnlyThinking() {
        XCTAssertEqual(summary([thinking("hm")]), "Thought")
        XCTAssertEqual(summary([thinking("hm")], live: true), "Thinking")
    }

    // ---- title ---------------------------------------------------------------

    func testACommandOrASubagentShowsItsDescriptionWithoutTheToolName() {
        XCTAssertEqual(tool("Bash Find bun usage in ttyl").title, "Find bun usage in ttyl")
        XCTAssertEqual(tool("ran bun test").title, "bun test")
        XCTAssertEqual(tool("Subagent Review the diff").title, "Review the diff")
    }

    func testAFileShowsItsVerbAndItsName() {
        XCTAssertEqual(tool("Read /Volumes/x/app/src/views/Box.tsx").title, "Read Box.tsx")
        XCTAssertEqual(tool("Grep LIVE_STEPS").title, "Grep LIVE_STEPS")
    }

    func testABareNameStaysAnErrorIsItsMessage() {
        XCTAssertEqual(tool("TodoWrite").title, "TodoWrite")
        XCTAssertEqual(error("exit 1").title, "exit 1")
    }

    // ---- what a step says about itself ---------------------------------------

    func testACommandOpensOntoWhatItRanAndPrinted() {
        XCTAssertTrue(tool("Bash ls").isCommand)
        var read = tool("Read a.ts")
        XCTAssertFalse(read.isCommand)
        read.output = "1 line"
        XCTAssertTrue(read.isCommand)
        XCTAssertFalse(text("Bash ls").isCommand)
    }

    func testHowAStepEnded() {
        var e = tool("Bash ls")
        XCTAssertNil(e.outcome, "an older ttyld says nothing")
        e.status = .running
        XCTAssertEqual(e.outcome, .running)
        e.status = .done
        XCTAssertEqual(e.outcome, .done)
        e.exitCode = 0
        XCTAssertEqual(e.outcome, .done)
        e.exitCode = 3
        XCTAssertEqual(e.outcome, .failed(3), "a nonzero code fails it whatever the status")
        e.exitCode = nil
        e.status = .failed
        XCTAssertEqual(e.outcome, .failed(nil))
        e.exitCode = 0
        XCTAssertEqual(e.outcome, .failed(nil), "failed with code 0 says only that it failed")
        XCTAssertEqual(error("boom").outcome, .failed(nil))
        XCTAssertNil(thinking("hm").outcome)
    }

    // ---- the wire ------------------------------------------------------------

    func testAStepDecodesItsStatusCommandAndOutput() {
        let u = frame(#"""
        {"type":"turn","mate_id":"m1","turn":"u1","started_at":1,"entries":[
          {"kind":"tool","text":"Bash bun test","at":2,"id":"t1","status":"failed","exit_code":1,"ended_at":5,
           "tool_kind":"run","input":"cd app && bun test","output":"…1 fail\n"}]}
        """#)
        XCTAssertEqual(u.entries, [TurnEntry(kind: .tool, text: "Bash bun test", at: 2, id: "t1", status: .failed, exitCode: 1,
                                             endedAt: 5, toolKind: .run, input: "cd app && bun test", output: "…1 fail\n")])
    }

    func testAStepWithoutTheNewFieldsOrWithOnesThisBuildDoesntKnowStillDecodes() {
        let u = frame(#"""
        {"type":"turn","mate_id":"m1","turn":"u1","started_at":1,"entries":[
          {"kind":"tool","text":"Read a.ts","at":2},
          {"kind":"tool","text":"Peek","at":3,"status":"queued","tool_kind":"think"},
          {"kind":"tool","text":"Bash ls","at":4,"exit_code":"one"}],
         "updates":[{"id":"t1","status":"paused"}]}
        """#)
        XCTAssertEqual(u.entries.map(\.text), ["Read a.ts", "Peek", "Bash ls"])
        XCTAssertNil(u.entries[0].status)
        XCTAssertEqual(u.entries[1].status, .unknown)
        XCTAssertEqual(u.entries[1].toolKind, .unknown)
        XCTAssertEqual(u.entries[1].stepKind, .step)
        XCTAssertNil(u.entries[2].exitCode, "a bad field drops, the step stays")
        XCTAssertEqual(u.updates, [StepUpdate(id: "t1", status: .unknown)])
    }

    func testAnUpdateChangesTheNewestStepWithItsIdAndLeavesTheRest() {
        var t = Turn(id: "u1", startedAt: 1)
        t.apply(frame(#"""
        {"type":"turn","mate_id":"m1","turn":"u1","started_at":1,"entries":[
          {"kind":"tool","text":"Bash ls","at":2,"id":"t1","status":"done","exit_code":0,"output":"a\n"},
          {"kind":"tool","text":"Bash bun test","at":3,"id":"t2","status":"running","input":"bun test"}],
         "updates":[{"id":"t2","output":"running 3 tests"}]}
        """#))
        XCTAssertEqual(t.entries[1].output, "running 3 tests", "an update may name a step its own frame added")
        t.apply(frame(#"""
        {"type":"turn","mate_id":"m1","turn":"u1","started_at":1,
         "updates":[{"id":"t2","status":"failed","exit_code":1,"ended_at":9,"output":"…1 fail"},{"id":"nobody","status":"done"}]}
        """#))
        XCTAssertEqual(t.entries[1], TurnEntry(kind: .tool, text: "Bash bun test", at: 3, id: "t2", status: .failed, exitCode: 1,
                                               endedAt: 9, input: "bun test", output: "…1 fail"))
        XCTAssertEqual(t.entries[1].outcome, .failed(1))
        XCTAssertEqual(t.entries[0], TurnEntry(kind: .tool, text: "Bash ls", at: 2, id: "t1", status: .done, exitCode: 0, output: "a\n"))
        // A repeat changes nothing more.
        let once = t
        t.apply(frame(#"{"type":"turn","mate_id":"m1","turn":"u1","started_at":1,"updates":[{"id":"t2","exit_code":1}]}"#))
        XCTAssertEqual(t, once)
    }

    func testAReadThatIsFurtherOnThanABufferedFrameKeepsTheStepOnce() {
        var b = Board()
        b.apply(StreamFrame(seq: nil, event: .snapshot(mates: [Mate(id: "m1", number: 1)], approvals: [])))
        b.beginLoadTurns(of: "m1")
        let started = TurnEntry(kind: .tool, text: "Bash bun test", at: 2, id: "t1", status: .running)
        b.apply(StreamFrame(seq: 1, event: .turn(TurnUpdate(mateId: "m1", turn: "u1", startedAt: 1, entries: [started]))))
        b.apply(StreamFrame(seq: 2, event: .turn(TurnUpdate(mateId: "m1", turn: "u1", startedAt: 1,
                                                            updates: [StepUpdate(id: "t1", output: "ok")]))))
        var done = started
        done.status = .done
        b.load(turns: [Turn(id: "u1", startedAt: 1, entries: [done])], for: "m1")
        XCTAssertEqual(b.turns["m1"]?.entries.count, 1)
        XCTAssertEqual(b.turns["m1"]?.entries.first?.status, .done)
        XCTAssertEqual(b.turns["m1"]?.entries.first?.output, "ok", "the buffered update replays onto the read")
    }

    func testTwoParallelCallsWithTheSameLineAndStampBothSurviveARead() {
        var b = Board()
        b.apply(StreamFrame(seq: nil, event: .snapshot(mates: [Mate(id: "m1", number: 1)], approvals: [])))
        b.beginLoadTurns(of: "m1")
        let one = TurnEntry(kind: .tool, text: "Bash bun test", at: 2, id: "t1", status: .running)
        var two = one
        two.id = "t2"
        b.apply(StreamFrame(seq: 1, event: .turn(TurnUpdate(mateId: "m1", turn: "u1", startedAt: 1, entries: [one, two]))))
        b.load(turns: [Turn(id: "u1", startedAt: 1, entries: [one])], for: "m1")
        XCTAssertEqual(b.turns["m1"]?.entries.map(\.id), ["t1", "t2"])
    }
}
