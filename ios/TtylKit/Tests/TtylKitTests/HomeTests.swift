import XCTest
@testable import TtylKit

// Home's projects (canvas I1) and the Captain chat (I2).
final class HomeTests: XCTestCase {
    private func mate(_ id: String, _ n: Int, _ status: MateStatus, _ att: Attention, since: Int64, ws: Int) -> Mate {
        var m = Mate(id: id, number: n, status: status, statusSince: since, attention: att)
        m.workspace = ws
        return m
    }

    private var board: Board {
        var b = Board()
        b.workspaces = [1: Workspace(n: 1, name: "ttyl", crew: true, retiredLead: "lead"),
                        2: Workspace(n: 2, name: "2u"), 3: Workspace(n: 3, name: "vcai"), 4: Workspace(n: 4, name: "empty")]
        for m in [mate("lead", 1, .waiting, .settled, since: 90, ws: 1),
                  mate("eng", 2, .running, .working, since: 50, ws: 1),
                  mate("review", 3, .ask, .needsYou, since: 70, ws: 1),
                  mate("qa", 4, .waiting, .settled, since: 10, ws: 1),
                  mate("ops", 5, .error, .needsYou, since: 30, ws: 2),
                  mate("old", 6, .waiting, .settled, since: 5, ws: 3)] { b.mates[m.id] = m }
        return b
    }

    func testPinnedProjectsComeFirstAndEachListIsNewestFirst() {
        let home = board.home(pins: [3, 1])
        XCTAssertEqual(home.pinned.map(\.n), [1, 3])
        XCTAssertEqual(home.all.map(\.n), [2, 4])
    }

    func testAProjectsUpdatesAreItsMatesNewestFirstTheRetiredLeadAsTheCaptain() {
        let ttyl = board.home(pins: []).all.first { $0.n == 1 }!
        XCTAssertEqual(ttyl.updates.map(\.id), ["lead", "review", "eng", "qa"])
        XCTAssertEqual(ttyl.latest, 90)
    }

    // ttyld retires a crew project's first mate into its Captain; with no
    // other mate, the project still has that update and its time.
    func testACrewProjectWithOnlyItsLeadKeepsItsUpdate() {
        var b = Board()
        b.workspaces = [7: Workspace(n: 7, name: "2u", crew: true, retiredLead: "ops")]
        b.mates["ops"] = mate("ops", 1, .error, .needsYou, since: 40, ws: 7)
        let p = b.home(pins: []).all.first { $0.n == 7 }!
        XCTAssertEqual(p.updates.map(\.id), ["ops"])
        XCTAssertEqual(p.latest, 40)
        XCTAssertEqual(p.signal, .waiting)
    }

    func testWorkingWinsTheSignalThenWaiting() {
        let all = board.home(pins: []).all
        XCTAssertEqual(all.first { $0.n == 1 }?.signal, .working)
        XCTAssertEqual(all.first { $0.n == 2 }?.signal, .waiting)
        XCTAssertNil(all.first { $0.n == 3 }?.signal)
        XCTAssertNil(all.first { $0.n == 4 }?.latest)
    }

    // A paired phone with no pins yet, fed by ttyld's own stream frames:
    // every project still carries its mates' updates, Claude's, Codex's and
    // an ACP agent's alike, so Home shows them under each row.
    func testAFreshPhonesProjectsCarryTheirUpdatesFromTheStream() throws {
        let frames = [
            #"{"type":"workspace","workspace":{"n":1,"name":"ttyl"}}"#,
            #"{"type":"workspace","workspace":{"n":2,"name":"2u"}}"#,
            #"""
            {"type":"snapshot","approvals":[],"mates":[
              {"id":"m1","number":1,"name":"eng","workspace":1,"slot":0,"status":"running","attention":"working","status_since":300,"status_note":"Opening PR #962"},
              {"id":"m2","number":2,"name":"review","workspace":1,"slot":1,"status":"ask","attention":"needs_you","status_since":200,"status_note":"merge #958 or wait for CI?","agent_type":"codex"},
              {"id":"m3","number":3,"name":"ops","workspace":2,"slot":2,"status":"error","attention":"needs_you","status_since":100,"status_note":"the staging token expired","agent_type":"acp"}]}
            """#,
        ]
        var b = Board()
        for f in frames { b.apply(try Wire.decoder().decode(StreamFrame.self, from: Data(f.utf8))) }
        let home = b.home(pins: Pins.parse(""))
        XCTAssertTrue(home.pinned.isEmpty)
        XCTAssertEqual(home.all.map(\.n), [1, 2])
        XCTAssertEqual(home.all.map { $0.updates.map(\.id) }, [["m1", "m2"], ["m3"]])
        XCTAssertEqual(home.all.map(\.signal), [.working, .waiting])
    }

    func testPinsToggle() {
        XCTAssertEqual(Pins.toggle(2, in: ""), "2")
        XCTAssertEqual(Pins.toggle(5, in: "2"), "2,5")
        XCTAssertEqual(Pins.toggle(2, in: "2,5"), "5")
        XCTAssertEqual(Pins.parse("1,x,3"), [1, 3])
    }

    func testDecodesTheWorkspacesCrewAndRetiredLead() throws {
        let w = try Wire.decoder().decode(Workspace.self, from: Data(#"{"n":1,"crew":true,"retired_lead":"m1"}"#.utf8))
        XCTAssertTrue(w.crew)
        XCTAssertEqual(w.retiredLead, "m1")
        // A Mac that can't set it doesn't say, so the phone doesn't offer it.
        XCTAssertNil(w.mateTasks)
        let set = try Wire.decoder().decode(Workspace.self, from: Data(#"{"n":1,"mate_tasks":2,"worktrees":true}"#.utf8))
        XCTAssertEqual(set.mateTasks, 2)
        XCTAssertTrue(set.worktrees)
    }

    func testMateTasksNeedTheMacsCapNotJustTheSetting() {
        var b = Board()
        // A Mac after the worker change but before the route: it sends the setting, not the cap.
        _ = b.apply(StreamFrame(seq: nil, event: .hello(Hello(protocolVersion: 2, epoch: "e", seq: 0, caps: ["resume", "alerts"], host: "Mac"))))
        XCTAssertFalse(b.canSetMateTasks)
        _ = b.apply(StreamFrame(seq: nil, event: .hello(Hello(protocolVersion: 2, epoch: "e", seq: 0, caps: ["resume", "mate-tasks"], host: "Mac"))))
        XCTAssertTrue(b.canSetMateTasks)
        // A reconnect to an older Mac drops it again.
        _ = b.apply(StreamFrame(seq: nil, event: .hello(Hello(protocolVersion: 2, epoch: "e", seq: 0, caps: [], host: "Mac"))))
        XCTAssertFalse(b.canSetMateTasks)
    }

    func testOverlappingMateTasksEditsSaveOneAtATime() throws {
        var s = MateTasksSaves()
        let first = try XCTUnwrap(s.begin(1, 2, saved: 1))
        // Tap 3 while 2 is saving: refused, so a failure can't leave 2 shown.
        XCTAssertNil(s.begin(1, 3, saved: 1))
        XCTAssertEqual(s.saving[1], 2)
        // Another project is its own save.
        XCTAssertNotNil(s.begin(2, 3, saved: 1))
        // The first fails: nothing saved, the board kept 1, the picker frees.
        XCTAssertTrue(s.end(1, first))
        XCTAssertNil(s.saving[1])
        XCTAssertNotNil(s.begin(1, 3, saved: 1))
        XCTAssertNil(s.begin(2, 3, saved: 3))
    }

    func testASaveFromTheLastMacDoesNotTouchTheNewOne() throws {
        var s = MateTasksSaves()
        let old = try XCTUnwrap(s.begin(1, 2, saved: 1))
        // Paired with another Mac: its project 1 has no save under way.
        s.drop()
        XCTAssertNil(s.saving[1])
        let new = try XCTUnwrap(s.begin(1, 3, saved: 1))
        // The last Mac answers late: ignored, and the new save goes on.
        XCTAssertFalse(s.end(1, old))
        XCTAssertEqual(s.saving[1], 3)
        XCTAssertTrue(s.end(1, new))
    }

    func testASlowSaveAnswerKeepsANewerStreamedEdit() {
        // Saved 1; the phone saves 2; the desktop sets 3 and streams it; the answer says 2.
        XCTAssertEqual(MateTasksSaves.settled(board: 3, before: 1, answer: 2), 3)
        // Nothing streamed meanwhile: the answer lands.
        XCTAssertEqual(MateTasksSaves.settled(board: 1, before: 1, answer: 2), 2)
        // The stream already confirmed it.
        XCTAssertEqual(MateTasksSaves.settled(board: 2, before: 1, answer: 2), 2)
        // The workspace went away and came back without a value.
        XCTAssertEqual(MateTasksSaves.settled(board: nil, before: 1, answer: 2), 2)
    }

    func testAnExtraWorkerGoesByItsNameAndAHelperByItsJob() throws {
        func read(_ json: String) throws -> Mate { try Wire.decoder().decode(Mate.self, from: Data(json.utf8)) }
        let worker = try read(#"{"id":"b","number":7,"name":"eng-b","parent":"eng","second_worker":true,"status_note":"Bash"}"#)
        XCTAssertTrue(worker.isHelper)
        XCTAssertEqual(worker.jobName, "eng-b")
        XCTAssertEqual(try read(#"{"id":"h","number":8,"parent":"eng","status_note":"Run the suite"}"#).jobName, "Run the suite")
    }

    // ---- the Captain ----------------------------------------------------------

    func testReadsARouterChatFrameAndMergesItsLines() throws {
        let frame = try XCTUnwrap(StreamFrame.parse(#"""
        {"type":"router_chat","seq":9,"workspace":1,"message":{"id":"c2","role":"router","text":"eng has it.",
         "tasks":[],"created_at":20,"kind":"task","run":"r_912","run_tag":"#912","state":"running","mate_id":"eng"}}
        """#))
        var b = Board()
        b.load(captain: CaptainChat(workspace: 1, messages: [CaptainLine(id: "c1", role: "owner", text: "Fix it", createdAt: 10),
                                                           CaptainLine(id: "c3", role: "router", text: "Later", createdAt: 30)]))
        b.apply(frame)
        XCTAssertEqual(b.captain[1]?.map(\.id), ["c1", "c2", "c3"])
        XCTAssertEqual(b.captain[1]?[1].tag, "#912")
        var done = b.captain[1]![1]
        done.state = "done"
        b.apply(StreamFrame(seq: 10, event: .captain(workspace: 1, line: done)))
        XCTAssertEqual(b.captain[1]?.map(\.id), ["c1", "c2", "c3"])
        XCTAssertEqual(b.captain[1]?[1].state, "done")
    }

    func testAReplyReadsItsChipsAndSkipsKindsItDoesntKnow() throws {
        let l = try Wire.decoder().decode(CaptainLine.self, from: Data(#"""
        {"id":"r","role":"router","text":"I gave it to eng.","created_at":1,"kind":"text","refs":[
         {"kind":"mate","id":"m_eng","name":"eng"},
         {"kind":"file","name":"crash.log","path":"/up/crash.log","message":"rc_1","index":1,"line":214},
         {"kind":"artifact","id":"a_plan","title":"Launch plan"},
         {"kind":"pull","number":962}]}
        """#.utf8))
        XCTAssertEqual(l.refs, [.mate(id: "m_eng", name: "eng"),
                                .file(name: "crash.log", path: "/up/crash.log", message: "rc_1", index: 1, line: 214),
                                .artifact(id: "a_plan", title: "Launch plan")])
        let plain = try Wire.decoder().decode(CaptainLine.self, from: Data(#"{"id":"x","role":"router","text":"hi","created_at":1}"#.utf8))
        XCTAssertEqual(plain.refs, [])
    }

    func testAnUnknownKindReadsAsWords() throws {
        let l = try Wire.decoder().decode(CaptainLine.self, from: Data(#"{"id":"x","role":"router","text":"hi","created_at":1,"kind":"fanout"}"#.utf8))
        XCTAssertEqual(captainRows([l]), [.words(l)])
    }

    func testTasksOfOneAnswerShareACardAndLeaveOnceTheirRunEnds() {
        let a = CaptainLine(id: "a", role: "router", text: "eng: PR", createdAt: 5, kind: .task, run: "r1", mateId: "eng")
        let b = CaptainLine(id: "b", role: "router", text: "qa: suite", createdAt: 5, kind: .task, run: "r2", mateId: "qa")
        let ask = CaptainLine(id: "k", role: "router", text: "Merge?", createdAt: 6, kind: .ask, options: ["Merge", "Wait"])
        let end = CaptainLine(id: "e", role: "router", text: "qa finished", createdAt: 7, kind: .status, run: "r2", state: "done")
        XCTAssertEqual(captainRows([a, b, ask]), [.delegation(id: "a", lines: [a, b]), .ask(ask)])
        XCTAssertEqual(captainRows([a, b, ask, end]), [.delegation(id: "a", lines: [a]), .ask(ask), .note(end)])
    }

    func testTheCaptainsRequests() async throws {
        let client = Client(
            pairing: Pairing(address: "mac.tail1.ts.net", port: 37130, token: "tok", deviceId: "d", macName: "Mac"),
            session: Recorder.session())
        let base = "http://mac.tail1.ts.net:37130"
        _ = try? await client.captain(2)
        XCTAssertEqual(Recorder.last().url, "\(base)/v1/workspaces/2/router/chat")
        _ = try? await client.say(CaptainSay(text: "What is everyone on?"), toCaptain: 2)
        var r = Recorder.last()
        XCTAssertEqual(r.method, "POST")
        XCTAssertEqual(r.url, "\(base)/v1/workspaces/2/router/chat")
        XCTAssertEqual(try JSONSerialization.jsonObject(with: r.body) as? [String: String], ["text": "What is everyone on?"])
        try? await client.answer(captainAsk: "k1", in: 2, "Merge")
        r = Recorder.last()
        XCTAssertEqual(r.url, "\(base)/v1/workspaces/2/router/asks/k1")
        XCTAssertEqual(try JSONSerialization.jsonObject(with: r.body) as? [String: String], ["text": "Merge"])
        _ = try? await client.setMateTasks(2, 3)
        r = Recorder.last()
        XCTAssertEqual(r.method, "PUT")
        XCTAssertEqual(r.url, "\(base)/v1/workspaces/2/mate-tasks")
        XCTAssertEqual(try JSONSerialization.jsonObject(with: r.body) as? [String: Int], ["mate_tasks": 3])
        _ = try? await client.artifacts(inProject: 2)
        XCTAssertEqual(Recorder.last().url, "\(base)/v1/artifacts?workspace=2")
        _ = try? await client.preview("/u/shot.png")
        r = Recorder.last()
        XCTAssertEqual(r.url, "\(base)/v1/previews")
        XCTAssertEqual(try JSONSerialization.jsonObject(with: r.body) as? [String: String], ["path": "/u/shot.png"])
    }
}

// What goes with your words to the Captain (canvas I5).
final class CaptainAttachTests: XCTestCase {
    func testASayCarriesFilesByPathAndArtifactsById() throws {
        let say = CaptainSay(text: "Why?", attachments: [AttachIn(path: "/tmp/crash.log")], artifacts: ["ca3"])
        let json = try JSONSerialization.jsonObject(with: try Wire.encoder().encode(say)) as? [String: Any]
        XCTAssertEqual(json?["text"] as? String, "Why?")
        XCTAssertEqual((json?["attachments"] as? [[String: String]])?.first?["path"], "/tmp/crash.log")
        XCTAssertEqual(json?["artifacts"] as? [String], ["ca3"])
    }

    func testASayOfAnArtifactAloneIsNotEmpty() {
        XCTAssertTrue(CaptainSay(text: "  ").isEmpty)
        XCTAssertFalse(CaptainSay(text: "", artifacts: ["ca3"]).isEmpty)
        XCTAssertFalse(CaptainSay(text: "", attachments: [AttachIn(path: "/a.png")]).isEmpty)
    }

    func testYourLineComesBackWithWhatYouSentAndAnArtifactSaysWhichItIs() throws {
        let raw = """
        {"workspace": 1, "messages": [
          {"id": "m1", "role": "owner", "text": "Why?", "created_at": 5, "tasks": [],
           "attachments": [
             {"name": "shot.png", "path": "/u/shot.png", "kind": "image", "size": 8},
             {"name": "Launch plan", "path": "/a/v3.md", "kind": "file", "size": 9, "artifact": "ca3"}]},
          {"id": "m2", "role": "router", "text": "On it.", "created_at": 6, "tasks": []}]}
        """
        let chat = try Wire.decoder().decode(CaptainChat.self, from: Data(raw.utf8))
        XCTAssertEqual(chat.messages[0].attachments.map(\.name), ["shot.png", "Launch plan"])
        XCTAssertEqual(chat.messages[0].attachments.map(\.artifact), [nil, "ca3"])
        XCTAssertEqual(chat.messages[0].attachments[0].kind, .image)
        XCTAssertTrue(chat.messages[1].attachments.isEmpty)
    }
}

// Pinching the Captain chat into its crew (canvas I4).
final class CrewTests: XCTestCase {
    func testTheCrewIsWorkingThenAskingThenTheRestWithoutTheRetiredLead() {
        var b = Board()
        b.workspaces = [1: Workspace(n: 1, name: "ttyl", crew: true, retiredLead: "lead")]
        let list: [(String, MateStatus, Attention)] = [
            ("lead", .waiting, .settled), ("pm", .waiting, .settled), ("eng", .running, .working),
            ("eng2", .waiting, .settled), ("review", .ask, .needsYou), ("qa", .running, .working)]
        for (i, m) in list.enumerated() {
            var mate = Mate(id: m.0, number: i + 1, status: m.1, statusSince: 0, attention: m.2)
            mate.workspace = 1
            b.mates[mate.id] = mate
        }
        XCTAssertEqual(b.crew(of: 1).map(\.id), ["eng", "qa", "review", "pm", "eng2"])
    }

    func testAPinchPastEightyFivePercentClosesTheChatAndAShortOneSpringsBack() {
        XCTAssertTrue(Pinch.closes(0.7))
        XCTAssertFalse(Pinch.closes(0.9))
        XCTAssertEqual(Pinch.zoom(0.3), Pinch.floor)
        XCTAssertEqual(Pinch.zoom(1.4), 1)
        XCTAssertEqual(Pinch.zoom(0.8), 0.8)
    }

    func testTheCombRisesAsTheChatShrinksToTheCanvasCard() {
        XCTAssertEqual(Pinch.risen(1), 0)
        XCTAssertEqual(Pinch.risen(Pinch.card), 1)
        XCTAssertEqual(Pinch.risen(0.6), 1)
        XCTAssertEqual(Pinch.risen(0.872), 0.5, accuracy: 0.001)
    }

    func testSpreadingTwoFingersOpensTheCombBackIntoAChat() {
        XCTAssertTrue(Pinch.spreads(1.3))
        XCTAssertFalse(Pinch.spreads(1.1))
    }
}
