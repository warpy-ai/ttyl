import XCTest
@testable import TtylKit

// Routes, proposals, sessions and runs as ttyld serializes them
// (crates/ttyl-api/src/api.rs; docs/PROJECTS-PHASE-4.md, 4.9).
final class RouteWireTests: XCTestCase {
    func decode<T: Decodable>(_ type: T.Type, _ json: String) throws -> T {
        try Wire.decoder().decode(T.self, from: Data(json.utf8))
    }

    func testDecodesAMessageWithAndWithoutARoute() throws {
        let routed = try decode(Message.self, #"""
        {"id":"x1","mate_id":"m2","role":"user","text":"the login redirect is back","group":null,
         "recipients":null,"reply_to":null,"options":[],"file":null,"created_at":5,"session":"se_1",
         "route":{"rule":"router","id":"rt_1","state":"delivered","workspace":2,
                  "decision":{"switch_back":{"mate_id":"m2","session_id":"se_1"}},
                  "session_title":"login redirect loop"},
         "withdrawn":true}
        """#)
        XCTAssertEqual(routed.route, RouteView(
            id: "rt_1", rule: .router, state: .delivered, workspace: 2,
            decision: .switchBack(mateId: "m2", sessionId: "se_1"), sessionTitle: "login redirect loop"))
        XCTAssertTrue(routed.withdrawn)

        let plain = try decode(Message.self, #"{"id":"x2","mate_id":"m2","role":"user","text":"hi","created_at":6}"#)
        XCTAssertNil(plain.route)
        XCTAssertFalse(plain.withdrawn)
    }

    func testDecodesAReplysRating() throws {
        let rated = try decode(Message.self, #"{"id":"r1","mate_id":"m2","role":"mate","text":"done","created_at":7,"rating":"down"}"#)
        XCTAssertEqual(rated.rating, .down)
        let unknown = try decode(Message.self, #"{"id":"r2","mate_id":"m2","role":"mate","text":"done","created_at":8,"rating":"meh"}"#)
        XCTAssertNil(unknown.rating)
        let plain = try decode(Message.self, #"{"id":"r3","mate_id":"m2","role":"mate","text":"done","created_at":9}"#)
        XCTAssertNil(plain.rating)
    }

    func testOrdersAListMixingMessagesWithAndWithoutASeq() throws {
        // Comparing seqs where both have one and times otherwise isn't
        // transitive here (a < b < c < a); unsequenced messages go first.
        let a = try decode(Message.self, #"{"id":"a","mate_id":"m","role":"user","text":"a","created_at":100,"seq":10}"#)
        let b = try decode(Message.self, #"{"id":"b","mate_id":"m","role":"user","text":"b","created_at":150}"#)
        let c = try decode(Message.self, #"{"id":"c","mate_id":"m","role":"user","text":"c","created_at":200,"seq":5}"#)
        let d = try decode(Message.self, #"{"id":"d","mate_id":"m","role":"user","text":"d","created_at":50}"#)
        for list in [[a, b, c, d], [d, c, b, a], [c, a, d, b]] {
            XCTAssertEqual(list.sorted { $0.comesBefore($1) }.map(\.id), ["d", "b", "c", "a"])
        }
        for x in [a, b, c, d] { XCTAssertFalse(x.comesBefore(x)) }
    }

    func testEncodesAnAskWithItsProjectAndNoVia() throws {
        let ask = String(decoding: try Wire.encoder().encode(SendMessage(ask: "write the CSV spec", project: 2)), as: UTF8.self)
        XCTAssertTrue(ask.contains(#""route":2"#), ask)
        XCTAssertTrue(ask.contains(#""ids":[]"#), ask)
        XCTAssertFalse(ask.contains(#""via""#), ask)
        XCTAssertFalse(ask.contains(#""new_workspace""#), ask)

        let box = String(decoding: try Wire.encoder().encode(SendMessage(to: ["m1"], text: "yes")), as: UTF8.self)
        XCTAssertTrue(box.contains(#""via":"box""#), box)
        XCTAssertFalse(box.contains(#""route""#), box)
        let new = String(decoding: try Wire.encoder().encode(SendMessage(newMate: "fix it", workspace: 2, model: nil)), as: UTF8.self)
        XCTAssertTrue(new.contains(#""via":"new""#), new)
        XCTAssertFalse(new.contains(#""route""#), new)
    }

    func testReadsTheMacsRouterSetting() throws {
        XCTAssertTrue(try decode(RouterSettings.self, #"{"pick":null,"auto":{"agent":"claude","model":"haiku"},"answer_ms":{},"ask":true}"#).ask)
        // An older ttyld has no ask: it never holds a message.
        XCTAssertFalse(try decode(RouterSettings.self, #"{"pick":null,"auto":null}"#).ask)
    }

    func testDecodesEveryRouteState() throws {
        let states: [(String, RouteState)] = [
            ("deciding", .deciding), ("delivered", .delivered), ("proposed", .proposed),
            ("undone", .undone), ("reassigned", .reassigned), ("asking", .asking),
            // A newer ttyld's state reads as ttyld's default.
            ("pondering", .delivered),
        ]
        for (raw, want) in states {
            let r = try decode(RouteView.self, #"{"rule":"router","id":"rt","state":"\#(raw)","workspace":1}"#)
            XCTAssertEqual(r.state, want, raw)
        }
        let rules: [(String, RouteRule)] = [
            ("mention", .mention), ("leading", .leading), ("sticky", .sticky), ("box", .box), ("new", .new),
            ("only_mate", .onlyMate), ("router", .router), ("lead", .lead), ("last_used", .lastUsed), ("owner", .owner),
            ("handoff", .handoff), ("unknown", .unknown), ("psychic", .unknown),
        ]
        for (raw, want) in rules {
            XCTAssertEqual(try decode(RouteView.self, #"{"rule":"\#(raw)"}"#).rule, want, raw)
        }
    }

    func testDecodesEveryDecision() throws {
        let decisions: [(String, RouteDecision)] = [
            (#"{"continue":{"mate_id":"m1"}}"#, .continue(mateId: "m1")),
            (#"{"switch_back":{"mate_id":"m1","session_id":"se_2"}}"#, .switchBack(mateId: "m1", sessionId: "se_2")),
            (#"{"clear":{"mate_id":"m1","title":"CSV export"}}"#, .clear(mateId: "m1", title: "CSV export")),
            (#"{"clear":{"mate_id":"m1","title":null}}"#, .clear(mateId: "m1", title: nil)),
            (#"{"propose":{"name":"billing","role":"payments"}}"#, .propose(name: "billing", role: "payments", mateId: nil)),
            (#"{"propose":{"name":"billing","role":"payments","mate_id":"m6"}}"#, .propose(name: "billing", role: "payments", mateId: "m6")),
            (#"{"pick_up":{"mate_id":"m1","session_id":"se_9"}}"#, .pickUp(mateId: "m1", sessionId: "se_9")),
        ]
        for (json, want) in decisions {
            let r = try decode(RouteView.self, #"{"rule":"router","id":"rt","state":"delivered","decision":\#(json)}"#)
            XCTAssertEqual(r.decision, want, json)
            // And back, as ttyld reads it.
            let again = try decode(RouteDecision.self, String(decoding: try Wire.encoder().encode(want), as: UTF8.self))
            XCTAssertEqual(again, want, json)
        }
        XCTAssertEqual(RouteDecision.propose(name: "b", role: "", mateId: nil).mateId, nil)
        XCTAssertEqual(RouteDecision.clear(mateId: "m3", title: nil).mateId, "m3")
        // Deciding has none; a decision this phone doesn't know leaves the rest.
        XCTAssertNil(try decode(RouteView.self, #"{"rule":"router","id":"rt","state":"deciding","decision":null}"#).decision)
        let future = try decode(RouteView.self, #"{"rule":"router","id":"rt","state":"delivered","decision":{"split":{"mate_id":"m1"}}}"#)
        XCTAssertNil(future.decision)
        XCTAssertEqual(future.id, "rt")
    }

    func testDecodesAPickupAndItsChip() throws {
        // The router gave eng a session from the backlog that ran in Gemini CLI.
        let routed = try decode(Message.self, #"""
        {"id":"x3","mate_id":"m2","role":"user","text":"the login redirect is back","created_at":7,"session":"se_9",
         "route":{"rule":"router","id":"rt_3","state":"delivered","workspace":1,
                  "decision":{"pick_up":{"mate_id":"m2","session_id":"se_9"}},
                  "session_title":"login redirect loop","picked_up_from":"gemini"}}
        """#)
        let route = try XCTUnwrap(routed.route)
        XCTAssertEqual(route, RouteView(
            id: "rt_3", rule: .router, state: .delivered, workspace: 1,
            decision: .pickUp(mateId: "m2", sessionId: "se_9"), sessionTitle: "login redirect loop",
            pickedUpFrom: "gemini"))
        XCTAssertEqual(route.mateId, "m2")
        XCTAssertEqual(route.chip, .pickedUp(to: "m2", title: "login redirect loop", agent: "gemini"))
        XCTAssertTrue(route.chipped)
        XCTAssertTrue(route.movable)

        // The chip names the agent as the Mac lists it, or by its id.
        let agents = [AgentView(id: "gemini", label: "Gemini CLI", maker: "Google", installed: true, models: [])]
        XCTAssertEqual(agents.label(of: "gemini"), "Gemini CLI")
        XCTAssertEqual(agents.label(of: "pi"), "pi")

        // You gave it to another mate before eng moved in: a pickup for that mate, from eng.
        let passed = try decode(RouteView.self, #"""
        {"rule":"owner","id":"rt_4","state":"delivered","workspace":1,
         "decision":{"pick_up":{"mate_id":"m3","session_id":"se_9"}},
         "session_title":"login redirect loop","picked_up_from":"gemini","reassigned_from":"m2"}
        """#)
        XCTAssertEqual(passed.chip, .reassigned(to: "m3", from: "m2"))
    }

    func testDecodesAProposal() throws {
        let list = try decode([RouteView].self, #"""
        [{"rule":"router","id":"rt_7","state":"proposed","workspace":1,
          "decision":{"propose":{"name":"finance","role":"Drafts payroll and files sales tax."}},
          "text":"draft the March payroll"},
         {"rule":"handoff","id":"rt_8","state":"proposed","workspace":1,
          "decision":{"propose":{"name":"billing2","role":"Spec the refund webhooks"}},
          "from":"m1","text":"Spec the refund webhooks\nwith retries"}]
        """#)
        XCTAssertEqual(list.map(\.id), ["rt_7", "rt_8"])
        XCTAssertEqual(list[0].proposed?.name, "finance")
        XCTAssertEqual(list[0].proposed?.role, "Drafts payroll and files sales tax.")
        XCTAssertEqual(list[0].text, "draft the March payroll")
        XCTAssertNil(list[0].from)
        XCTAssertNil(list[0].mateId)
        XCTAssertEqual(list[1].rule, .handoff)
        XCTAssertEqual(list[1].from, "m1")
        XCTAssertEqual(list[1].chip, .proposal(name: "billing2", role: "Spec the refund webhooks"))
        XCTAssertFalse(list[1].chipped)
        XCTAssertFalse(list[1].movable)
        XCTAssertTrue(list[0].givable)
        XCTAssertTrue(list[1].givable)
    }

    /// An import's offer of a mate (5.7), as `GET /v1/routes/proposed` and
    /// its decline answer it: no message, nothing to give, and a decline
    /// takes it off home.
    func testDecodesAnImportOfferAndItsDecline() throws {
        let offer = try decode([RouteView].self, #"""
        [{"rule":"import","id":"rt_9","state":"proposed","workspace":14,
          "decision":{"propose":{"name":"legacy-migration","role":"EJB, CMP, Petstore, and ModFac migration work"}}}]
        """#)[0]
        XCTAssertEqual(offer.rule, .import)
        XCTAssertFalse(offer.givable)
        XCTAssertNil(offer.from)
        XCTAssertNil(offer.text)
        XCTAssertEqual(offer.proposed?.name, "legacy-migration")

        var b = Board()
        b.merge(proposal: offer)
        XCTAssertEqual(b.proposals.map(\.id), ["rt_9"])
        let declined = try decode(UndoneRoute.self, #"""
        {"route":{"rule":"import","id":"rt_9","state":"undone","workspace":14,
                  "decision":{"propose":{"name":"legacy-migration","role":"EJB, CMP, Petstore, and ModFac migration work"}}},
         "text":""}
        """#)
        XCTAssertEqual(declined.text, "")
        b.merge(proposal: declined.route)
        XCTAssertTrue(b.proposals.isEmpty)
    }

    func testDecodesWhatTheMovesAnswer() throws {
        let sent = try decode(SendResult.self, #"""
        {"group":null,"deliveries":[],"created":[],"route":{"rule":"router","id":"rt_1","state":"deciding","workspace":1}}
        """#)
        XCTAssertEqual(sent.route?.state, .deciding)
        XCTAssertEqual(sent.route?.chip, .routing)
        let only = try decode(SendResult.self, #"{"group":null,"deliveries":[{"mate_id":"m1","msg_id":"x1"}],"created":[]}"#)
        XCTAssertNil(only.route)
        XCTAssertEqual(only.deliveries, [Delivery(mateId: "m1", msgId: "x1")])

        let undone = try decode(UndoneRoute.self, #"""
        {"route":{"rule":"router","id":"rt_1","state":"undone","workspace":1,"decision":{"continue":{"mate_id":"m1"}}},
         "text":"fix the flaky login test"}
        """#)
        XCTAssertEqual(undone.text, "fix the flaky login test")
        XCTAssertEqual(undone.route.chip, .undone)
        XCTAssertTrue(undone.attachments.isEmpty)
    }

    func testChipsSayWhereItWent() {
        func r(_ rule: RouteRule, _ state: RouteState, _ d: RouteDecision?, why: String? = nil, title: String? = nil,
               from: String? = nil, to: String? = nil) -> RouteView {
            RouteView(id: "rt", rule: rule, state: state, decision: d, why: why, sessionTitle: title,
                      reassignedFrom: from, reassignedTo: to)
        }
        XCTAssertEqual(r(.router, .deciding, nil).chip, .routing)
        XCTAssertEqual(r(.router, .delivered, .continue(mateId: "m2")).chip, .sent(to: "m2"))
        XCTAssertEqual(r(.router, .delivered, .switchBack(mateId: "m2", sessionId: "s"), title: "login fix").chip,
                       .resumed(to: "m2", title: "login fix"))
        XCTAssertEqual(r(.router, .delivered, .clear(mateId: "m2", title: "CSV export")).chip,
                       .newSession(to: "m2", title: "CSV export"))
        XCTAssertEqual(r(.router, .delivered, .clear(mateId: "m2", title: "raw"), title: "CSV export").chip,
                       .newSession(to: "m2", title: "CSV export"))
        XCTAssertEqual(r(.lead, .delivered, .continue(mateId: "m1"), why: "timeout").chip, .lead(to: "m1", why: "timeout"))
        XCTAssertEqual(r(.lastUsed, .delivered, .continue(mateId: "m2"), why: "timeout").chip, .lastUsed(to: "m2", why: "timeout"))
        XCTAssertEqual(r(.owner, .delivered, .continue(mateId: "m3"), from: "m2").chip, .reassigned(to: "m3", from: "m2"))
        XCTAssertEqual(r(.router, .delivered, .propose(name: "billing", role: "", mateId: "m6")).chip, .newMate(to: "m6"))
        XCTAssertEqual(r(.router, .undone, .continue(mateId: "m2")).chip, .undone)
        XCTAssertEqual(r(.router, .reassigned, .continue(mateId: "m2"), to: "m3").chip, .reassignedTo("m3"))

        // Chipped: what ttyld decided and your reassigns, never a fixed rule.
        XCTAssertTrue(r(.router, .delivered, .continue(mateId: "m2")).chipped)
        XCTAssertTrue(r(.lead, .delivered, .continue(mateId: "m1")).chipped)
        XCTAssertTrue(r(.lastUsed, .delivered, .continue(mateId: "m2")).chipped)
        XCTAssertTrue(r(.owner, .delivered, .continue(mateId: "m3")).chipped)
        XCTAssertFalse(r(.onlyMate, .delivered, .continue(mateId: "m1")).chipped)
        XCTAssertFalse(r(.box, .delivered, .continue(mateId: "m1")).chipped)
        // Movable while deciding or delivered.
        XCTAssertTrue(r(.router, .deciding, nil).movable)
        XCTAssertTrue(r(.router, .delivered, .continue(mateId: "m2")).movable)
        XCTAssertFalse(r(.router, .undone, .continue(mateId: "m2")).movable)
        XCTAssertFalse(r(.router, .reassigned, .continue(mateId: "m2")).movable)
        XCTAssertFalse(RouteView(id: "", rule: .router, state: .delivered).movable)
    }

    func testDecodesRouteAndSessionFrames() {
        let route = StreamFrame.parse(#"{"seq":3,"type":"route","route":{"rule":"lead","id":"rt_2","state":"delivered","workspace":1,"decision":{"continue":{"mate_id":"m1"}},"why":"timeout"}}"#)
        XCTAssertEqual(route?.event, .route(RouteView(id: "rt_2", rule: .lead, state: .delivered,
                                                      decision: .continue(mateId: "m1"), why: "timeout")))
        let session = StreamFrame.parse(#"{"seq":4,"type":"session","session":{"id":"se_1","title":"login fix","state":"waiting","agent":"claude","mate_id":"m3","run_id":null,"updated_at":9,"last_message":"ok","workspace":1}}"#)
        XCTAssertEqual(session?.event, .session(SessionView(id: "se_1", title: "login fix", state: .waiting, mateId: "m3",
                                                            updatedAt: 9, lastMessage: "ok")))
    }

    func testDecodesABacklogSessionAndWhereItCameFrom() {
        let frame = StreamFrame.parse(#"{"seq":5,"type":"session","session":{"id":"se_9","title":"Login redirect loop","state":"backlog","agent":"codex","mate_id":null,"run_id":null,"updated_at":7,"last_message":"Fixed.","outcome":"Fixed.","workspace":2,"imported":{"agent":"codex","folder":"/src/shop","last_active":7,"gone":true}}}"#)
        XCTAssertEqual(frame?.event, .session(SessionView(
            id: "se_9", title: "Login redirect loop", state: .backlog, agent: "codex", mateId: nil,
            updatedAt: 7, lastMessage: "Fixed.", outcome: "Fixed.", workspace: 2,
            imported: ImportedFrom(agent: "codex", folder: "/src/shop", lastActive: 7, gone: true))))
        // A backlog session joins no mate's list.
        var board = Board()
        board.sessions["pm"] = [SessionView(id: "se_1", title: "spec", mateId: "pm", updatedAt: 3)]
        if case .session(let s)? = frame?.event { board.merge(session: s) }
        XCTAssertEqual(board.sessions["pm"]?.map(\.id), ["se_1"])
    }

    func testDecodesARunAndItsActiveStep() throws {
        let runs = try decode([RunView].self, #"""
        [{"id":"run_1","started_at":1,"updated_at":5,
          "steps":[{"id":"h1","run":"run_1","from_id":"m1","from_label":"#1 pm","to_id":"m2","to_label":"#2 eng",
                    "task":"LIN-42: CSV export\nwith filters","msg_id":"x9","created_at":2}],
          "merges":[{"id":"mg","state":"open"}],
          "active":{"id":"se_9","title":"CSV export","state":"active","agent":"claude","mate_id":"m3","updated_at":5,"workspace":1}},
         {"id":"run_2","started_at":1,"updated_at":2,"steps":[],"merges":[{"id":"a","state":"open"},{"id":"b","state":"merged"}]}]
        """#)
        XCTAssertEqual(runs[0].title, "LIN-42: CSV export")
        XCTAssertEqual(runs[0].active?.mateId, "m3")
        XCTAssertFalse(runs[0].shipped)
        XCTAssertTrue(runs[0].involves("m1"))
        XCTAssertTrue(runs[0].involves("m3"))
        XCTAssertFalse(runs[0].involves("m4"))
        XCTAssertTrue(runs[1].shipped)
        XCTAssertNil(runs[1].active)
    }
}

final class RouteBoardTests: XCTestCase {
    func frame(_ e: StreamEvent) -> StreamFrame { StreamFrame(seq: nil, event: e) }

    func proposal(_ id: String, _ state: RouteState = .proposed) -> RouteView {
        RouteView(id: id, rule: .router, state: state, decision: .propose(name: "billing", role: "payments", mateId: nil),
                  text: "set up Stripe")
    }

    func testRouteEventsKeepTheOpenProposalsInOrder() {
        var b = Board()
        b.apply(frame(.route(proposal("rt_1"))))
        b.apply(frame(.route(proposal("rt_2"))))
        XCTAssertEqual(b.proposals.map(\.id), ["rt_1", "rt_2"])
        // Accepted: it delivered, so the card goes; the other stays.
        var accepted = proposal("rt_1", .delivered)
        accepted.decision = .propose(name: "billing", role: "payments", mateId: "m6")
        b.apply(frame(.route(accepted)))
        XCTAssertEqual(b.proposals.map(\.id), ["rt_2"])
        // Put back.
        b.apply(frame(.route(proposal("rt_2", .undone))))
        XCTAssertTrue(b.proposals.isEmpty)
        // A route that was never a proposal doesn't join.
        b.apply(frame(.route(RouteView(id: "rt_3", rule: .router, state: .delivered, decision: .continue(mateId: "m1")))))
        XCTAssertTrue(b.proposals.isEmpty)
    }

    func testAFollowedAskMovesOnWithTheStream() {
        var b = Board()
        let deciding = RouteView(id: "rt_1", rule: .router, state: .deciding)
        b.follow(deciding)
        // Someone else's route isn't followed.
        b.apply(frame(.route(RouteView(id: "rt_9", rule: .router, state: .delivered, decision: .continue(mateId: "m1")))))
        XCTAssertNil(b.routes["rt_9"])
        let decided = RouteView(id: "rt_1", rule: .router, state: .delivered, decision: .continue(mateId: "m2"))
        b.apply(frame(.route(decided)))
        XCTAssertEqual(b.routes["rt_1"], decided)
        // A message event carries the route as it reads now.
        var undone = decided
        undone.state = .undone
        b.apply(frame(.message(Message(id: "x1", mateId: "m2", role: .user, text: "hi", createdAt: 1, route: undone, withdrawn: true))))
        XCTAssertEqual(b.routes["rt_1"]?.state, .undone)
        // An ask the router turns into a proposal shows as one.
        b.follow(RouteView(id: "rt_2", rule: .router, state: .deciding))
        b.apply(frame(.route(proposal("rt_2"))))
        XCTAssertEqual(b.routes["rt_2"]?.state, .proposed)
        XCTAssertEqual(b.proposals.map(\.id), ["rt_2"])
    }

    func testASessionMovesToItsNewMatesList() {
        var b = Board()
        let s1 = SessionView(id: "se_1", title: "login fix", state: .active, mateId: "pm", updatedAt: 5)
        let s2 = SessionView(id: "se_2", title: "spec", state: .waiting, mateId: "pm", updatedAt: 3)
        let e1 = SessionView(id: "se_3", title: "build", state: .active, mateId: "eng", updatedAt: 4)
        b.sessions = ["pm": [s1, s2], "eng": [e1]]
        b.runs = [RunView(id: "run_1", startedAt: 1, updatedAt: 2, steps: [], active: s1)]
        // Reassigned to eng: it leaves pm's list and joins eng's, newest first.
        var moved = s1
        moved.mateId = "eng"
        moved.state = .waiting
        moved.updatedAt = 6
        b.apply(frame(.session(moved)))
        XCTAssertEqual(b.sessions["pm"]?.map(\.id), ["se_2"])
        XCTAssertEqual(b.sessions["eng"]?.map(\.id), ["se_1", "se_3"])
        XCTAssertEqual(b.runs[0].active?.mateId, "eng")
        // A mate whose list the phone never opened gets none.
        var other = e1
        other.mateId = "review"
        b.apply(frame(.session(other)))
        XCTAssertEqual(b.sessions["eng"]?.map(\.id), ["se_1"])
        XCTAssertNil(b.sessions["review"])
    }

    func testAMovedSessionsMessagesLeaveTheFirstConversation() {
        var b = Board()
        b.load(messages: [
            Message(id: "x1", mateId: "eng", role: .user, text: "fix the crash", createdAt: 1),
            Message(id: "x2", mateId: "eng", role: .mate, text: "on it", createdAt: 2),
        ], for: "eng")
        b.load(messages: [Message(id: "p1", mateId: "pm", role: .user, text: "plan", createdAt: 0)], for: "pm")
        // ttyld sends the moved session's messages again with their new mate.
        b.apply(frame(.message(Message(id: "x1", mateId: "pm", role: .user, text: "fix the crash", createdAt: 1))))
        b.apply(frame(.message(Message(id: "x2", mateId: "pm", role: .mate, text: "on it", createdAt: 2))))
        XCTAssertEqual(b.messages["eng"]?.map(\.id), [])
        XCTAssertEqual(b.messages["pm"]?.map(\.id), ["p1", "x1", "x2"])
        // A message staying with its mate stays.
        b.apply(frame(.message(Message(id: "p1", mateId: "pm", role: .user, text: "plan!", createdAt: 0))))
        XCTAssertEqual(b.messages["pm"]?.first?.text, "plan!")
    }

    func testAPickedUpHistoryReadsWhereTheMateMovedInNotWhenItWasSaid() {
        var b = Board()
        b.load(messages: [
            Message(id: "a1", mateId: "eng", role: .user, text: "run the tests", createdAt: 100, seq: 1),
            Message(id: "a2", mateId: "eng", role: .mate, text: "All green.", createdAt: 101, seq: 2),
        ], for: "eng")
        // eng moves into a session picked up from the backlog: its history,
        // said days ago, comes after what eng just did.
        b.apply(frame(.message(Message(id: "h1", mateId: "eng", role: .user, text: "why the loop?", createdAt: 1, seq: 7))))
        b.apply(frame(.message(Message(id: "h2", mateId: "eng", role: .mate, text: "the cookie", createdAt: 2, seq: 8))))
        XCTAssertEqual(b.messages["eng"]?.map(\.id), ["a1", "a2", "h1", "h2"])
        // A message sent again with a later place moves there.
        b.apply(frame(.message(Message(id: "a1", mateId: "eng", role: .user, text: "run the tests", createdAt: 100, seq: 9))))
        XCTAssertEqual(b.messages["eng"]?.map(\.id), ["a2", "h1", "h2", "a1"])
    }

    func testTheRosterHoldsOwnAndInvitedMatesButNoHelpers() {
        var b = Board()
        for m in [
            Mate(id: "a", number: 2, workspace: 1),
            Mate(id: "b", number: 1, workspace: 1),
            Mate(id: "c", number: 3, workspace: 2, invited: [1]),
            Mate(id: "d", number: 4, workspace: 2),
            Mate(id: "h", number: 5, workspace: 1, parent: "a"),
        ] { b.mates[m.id] = m }
        XCTAssertEqual(b.roster(of: 1).map(\.id), ["b", "a", "c"])
        XCTAssertEqual(b.roster(of: 2).map(\.id), ["c", "d"])
        XCTAssertTrue(b.roster(of: 3).isEmpty)
    }

    func testDecodesAMatesRoleAndInvites() throws {
        let m = try Wire.decoder().decode(Mate.self, from: Data(#"{"id":"m","number":2,"name":"eng","workspace":1,"role":"fixes code","invited":[3],"session":"se_1"}"#.utf8))
        XCTAssertEqual(m.role, "fixes code")
        XCTAssertEqual(m.invited, [3])
        XCTAssertEqual(m.session, "se_1")
        XCTAssertEqual(m.tag, "#2 eng")
        XCTAssertTrue(m.inRoster(3))
    }
}
