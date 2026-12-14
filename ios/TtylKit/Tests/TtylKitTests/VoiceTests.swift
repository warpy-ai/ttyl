import XCTest
@testable import TtylKit

// A voice message from home's field: the recorder's states, and the wave.
final class VoiceTests: XCTestCase {
    private let at = Date(timeIntervalSince1970: 1_000)

    private func recording() -> Voice.State {
        var s = Voice.State.idle
        s.apply(.record)
        s.apply(.started(at: at))
        return s
    }

    // ---- the recorder --------------------------------------------------------

    func testSentRecordingGoesOutAsItsFinalTranscript() {
        var s = recording()
        XCTAssertEqual(s, .recording(since: at, heard: ""))
        XCTAssertNil(s.apply(.heard("why does", startsNew: false)))
        XCTAssertNil(s.apply(.heard("why does CI fail", startsNew: false)))
        XCTAssertEqual(s, .recording(since: at, heard: "why does CI fail"))
        XCTAssertNil(s.apply(.send))
        XCTAssertEqual(s, .transcribing(heard: "why does CI fail"))
        XCTAssertEqual(s.apply(.done("Why does CI fail only on main?")), "Why does CI fail only on main?")
        XCTAssertEqual(s, .idle)
    }

    func testWhatItHeardGoesWhenTheRecognizerEndsWithoutAFinal() {
        var s = recording()
        s.apply(.heard("ship it ", startsNew: false))
        s.apply(.send)
        XCTAssertEqual(s.apply(.done(nil)), "ship it")

        s = recording()
        s.apply(.heard("ship it", startsNew: false))
        s.apply(.send)
        XCTAssertEqual(s.apply(.broke), "ship it", "a recognizer error at the end keeps what it heard")
        XCTAssertEqual(s, .idle)
    }

    func testAPauseRestartsTheSegmentButKeepsWhatCameBefore() {
        var s = recording()
        s.apply(.heard("deploy the", startsNew: false))
        // The recognizer flags a pause: the next result starts a fresh
        // segment, with none of "deploy the" in it.
        s.apply(.heard("api", startsNew: true))
        XCTAssertEqual(s, .recording(since: at, heard: "deploy the api"))
        // The new segment keeps growing like any other result.
        s.apply(.heard("api gateway", startsNew: false))
        XCTAssertEqual(s, .recording(since: at, heard: "deploy the api gateway"))
    }

    func testAFinalThatOnlyHoldsTheLastSegmentKeepsTheRest() {
        var s = recording()
        s.apply(.heard("deploy the", startsNew: false))
        s.apply(.heard("api", startsNew: true))
        s.apply(.send)
        // The recognizer's final transcript covers only the last segment.
        XCTAssertEqual(s.apply(.done("api gateway")), "deploy the api gateway")
    }

    func testARevisedWordOrAddedPunctuationNeverDuplicatesTheTranscript() {
        var s = recording()
        // The same segment: no pause, so no reset, even though the words
        // themselves no longer look like a plain extension.
        s.apply(.heard("deploy the a p i", startsNew: false))
        s.apply(.heard("deploy the API", startsNew: false))
        XCTAssertEqual(s, .recording(since: at, heard: "deploy the API"))

        s = recording()
        s.apply(.heard("Hello", startsNew: false))
        s.apply(.heard("Hello, world.", startsNew: false))
        XCTAssertEqual(s, .recording(since: at, heard: "Hello, world."))
    }

    func testAFinalThatRevisesAWordNeverDuplicatesTheTranscript() {
        var s = recording()
        s.apply(.heard("deploy the a p i", startsNew: false))
        s.apply(.send)
        XCTAssertEqual(s.apply(.done("deploy the API")), "deploy the API")
    }

    func testAnInterruptionRestartOpensANewSegmentTooSoItKeepsWhatCameBefore() {
        // Same shape as a mid-recording pause: the microphone restarting
        // after an interruption also starts a fresh recognition task, whose
        // first result must not overwrite "deploy the" with just "api".
        var s = recording()
        s.apply(.heard("deploy the", startsNew: false))
        s.apply(.heard("api", startsNew: true))
        XCTAssertEqual(s, .recording(since: at, heard: "deploy the api"))
    }

    func testAFlaggedResetThatStillGrowsTheOpenSegmentIsNotTreatedAsOne() {
        // Metadata could in principle land mid-utterance rather than
        // exactly at its end; if the "reset" result's words still extend
        // the segment in progress, that's growth, not a real reset.
        var s = recording()
        s.apply(.heard("deploy the", startsNew: false))
        s.apply(.heard("deploy the api", startsNew: true))
        XCTAssertEqual(s, .recording(since: at, heard: "deploy the api"))
    }

    func testAnEmptyResultChangesNothing() {
        var s = recording()
        s.apply(.heard("deploy the", startsNew: false))
        s.apply(.heard("  ", startsNew: false))
        XCTAssertEqual(s, .recording(since: at, heard: "deploy the"))
        s.apply(.heard("  ", startsNew: true))
        XCTAssertEqual(s, .recording(since: at, heard: "deploy the"))
    }

    func testSilenceFailsAndSendsNothing() {
        var s = recording()
        s.apply(.send)
        XCTAssertNil(s.apply(.done("  ")))
        XCTAssertEqual(s, .failed(.nothingHeard))
    }

    func testDiscardingDropsWhatArrivesAfter() {
        var s = recording()
        s.apply(.heard("delete the", startsNew: false))
        s.apply(.cancel)
        XCTAssertEqual(s, .idle)
        XCTAssertNil(s.apply(.heard("delete the branch", startsNew: false)))
        XCTAssertNil(s.apply(.done("delete the branch")))
        XCTAssertEqual(s, .idle)

        // Discarded while it finished the transcript: nothing goes either.
        s = recording()
        s.apply(.heard("delete the branch", startsNew: false))
        s.apply(.send)
        s.apply(.cancel)
        XCTAssertNil(s.apply(.done("delete the branch")))
        XCTAssertEqual(s, .idle)
    }

    func testAPermissionAnswerAfterLeavingStartsNothing() {
        var s = Voice.State.idle
        s.apply(.record)
        XCTAssertEqual(s, .asking)
        s.apply(.cancel)
        s.apply(.started(at: at))
        XCTAssertEqual(s, .idle)
    }

    func testARefusedPermissionSaysWhichAndCanBeTriedAgain() {
        var s = Voice.State.idle
        s.apply(.record)
        s.apply(.refused(.micDenied))
        XCTAssertEqual(s, .failed(.micDenied))
        s.apply(.record)
        XCTAssertEqual(s, .asking)
    }

    func testTheMicrophoneFailingMidwayFails() {
        var s = recording()
        s.apply(.heard("half a", startsNew: false))
        XCTAssertNil(s.apply(.broke))
        XCTAssertEqual(s, .failed(.broken))
        XCTAssertNil(s.apply(.done("half a thought")))
        XCTAssertEqual(s, .failed(.broken))
    }

    func testSendOnlyMeansSomethingWhileRecording() {
        for start: Voice.State in [.idle, .asking, .failed(.broken), .transcribing(heard: "x")] {
            var s = start
            XCTAssertNil(s.apply(.send))
            XCTAssertEqual(s, start)
        }
    }

    // ---- the wave -------------------------------------------------------------

    private func brightRows(level: Double) -> [Int] {
        // Over a second, so one frame's crossing can't decide it.
        (0..<30).flatMap { f in
            VoiceWave.dots(columns: 100, rows: 13, time: Double(f) / 30, level: level, stops: 3)
                .filter { $0.strength > 0.6 }.map(\.row)
        }
    }

    func testSilenceLiesOnTheMiddleLine() {
        let rows = Set(brightRows(level: 0))
        XCTAssertFalse(rows.isEmpty)
        XCTAssertTrue(rows.allSatisfy { abs($0 - 6) <= 1 }, "\(rows.sorted())")
    }

    func testALouderVoiceReachesFurther() {
        func reach(_ level: Double) -> Double {
            Double(brightRows(level: level).map { abs($0 - 6) }.max() ?? 0)
        }
        XCTAssertGreaterThan(reach(1), reach(0.3))
        XCTAssertGreaterThan(reach(0.3), reach(0))
    }

    func testTheWaveTapersToAFaintLineAtBothEnds() {
        let dots = VoiceWave.dots(columns: 100, rows: 13, time: 2, level: 1, stops: 3)
        let ends = dots.filter { $0.column == 0 || $0.column == 99 }
        XCTAssertFalse(ends.isEmpty)
        XCTAssertTrue(ends.allSatisfy { abs($0.row - 6) <= 1 && $0.strength < 0.5 })
        let edge = dots.filter { $0.column < 5 }.map(\.strength).max() ?? 0
        let middle = dots.filter { (45..<55).contains($0.column) }.map(\.strength).max() ?? 0
        XCTAssertLessThan(edge, middle)
    }

    func testColourRunsThroughTheStopsDithered() {
        let dots = (0..<10).flatMap {
            VoiceWave.dots(columns: 100, rows: 13, time: Double($0), level: 1, stops: 3)
        }
        XCTAssertFalse(dots.contains { $0.column < 25 && $0.stop == 2 }, "the left quarter never reaches the last stop")
        XCTAssertFalse(dots.contains { $0.column > 75 && $0.stop == 0 }, "the right quarter never goes back to the first")
        // Halfway between two stops both show, mixed dot by dot.
        let between = Set(dots.filter { (20..<30).contains($0.column) }.map(\.stop))
        XCTAssertEqual(between, [0, 1])
    }

    func testAWorkspaceWaveStartsFromItsOwnColour() {
        XCTAssertEqual(VoiceWave.stops(from: 1), [1, 0, 4], "green, blue, violet")
        XCTAssertEqual(VoiceWave.stops(from: 0), [0, 4, 3], "blue, violet, pink")
        XCTAssertEqual(VoiceWave.stops(from: 3), [3, 2, 0], "pink, amber, blue")
        for slot in 0..<9 {
            let s = VoiceWave.stops(from: slot)
            XCTAssertEqual(s.first, slot)
            XCTAssertEqual(Set(s).count, 3, "three different colours from slot \(slot)")
        }
    }

    // ---- the meter ------------------------------------------------------------

    /// What the wave shows after hearing `dbs`, a tenth of a second each,
    /// drawn thirty times a second.
    private func shown(_ meter: inout VoiceMeter, _ dbs: [Double], from start: Double = 0) -> [Double] {
        var out: [Double] = []
        for (n, db) in dbs.enumerated() {
            meter.hear(db: db, for: 0.1)
            for f in 0..<3 { out.append(meter.level(at: start + Double(n) * 0.1 + Double(f) / 30)) }
        }
        return out
    }

    func testARoomIsStill() {
        var meter = VoiceMeter()
        let levels = shown(&meter, [-62, -60, -61, -63, -60, -62, -61, -60])
        XCTAssertLessThan(levels.max() ?? 1, 0.1)
    }

    func testAQuietVoiceFarAwayStillMovesTheWave() {
        var meter = VoiceMeter()
        _ = shown(&meter, Array(repeating: -62, count: 10))
        let levels = shown(&meter, [-44, -42, -43, -41], from: 1)
        XCTAssertGreaterThan(levels.max() ?? 0, 0.7)
    }

    func testItBouncesOnEachWord() {
        var meter = VoiceMeter()
        _ = shown(&meter, Array(repeating: -60, count: 10))
        let word = [-30.0, -28, -31], gap = [-58.0, -60, -59]
        let levels = shown(&meter, word + gap + word + gap, from: 1)
        let first = levels[0..<9].max() ?? 0, between = levels[15..<18].min() ?? 1, second = levels[18..<27].max() ?? 0
        XCTAssertGreaterThan(first, 0.8)
        XCTAssertLessThan(between, 0.25, "falls between words")
        XCTAssertGreaterThan(second, 0.8)
    }

    func testALoudMomentDoesNotFlattenWhatFollows() {
        var meter = VoiceMeter()
        _ = shown(&meter, Array(repeating: -60, count: 10))
        _ = shown(&meter, [-8, -8], from: 1)
        let levels = shown(&meter, Array(repeating: -32, count: 30), from: 1.2)
        XCTAssertGreaterThan(levels.last ?? 0, 0.6)
    }
}
