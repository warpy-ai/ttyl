#if DEBUG
import Foundation
import TtylKit

/// The made-up Mac's router (docs/PROJECTS-PHASE-4.md, 4.9), as the Mac's
/// demo plays it: keywords pick a mate, "add …", "start …" or "new …"
/// clears into a session of its own, Stripe or design work proposes a new
/// mate, and a message no keyword places goes to the project's lead, as a
/// router that timed out would. Undo, reassign and accept follow ttyld's
/// table; the demo's mates never answer, so an undo always applies.
extension Demo {
    /// What you asked, and the message it became, by route id.
    struct Ask {
        var text: String
        var route: RouteView
        var msg: (mate: String, id: String)?
    }

    static var asks: [String: Ask] = [:]

    static let routerWords: [(String, String)] = [
        (#"\b(login|auth|token|refresh)"#, "auth-refactor"),
        (#"\b(home|honeycomb|iphone|ios|screen)"#, "ios-home"),
        (#"\b(ci|flaky|test|build|crash)"#, "flaky-ci"),
        (#"\b(release|notes|changelog)"#, "release-notes"),
        (#"\b(pricing|price|tiers?|site)"#, "pricing-page"),
        (#"\b(issues?|triage)"#, "triage"),
        (#"\b(deps|dependenc|bump|upgrade)"#, "deps-bump"),
    ]

    static let proposals: [(String, String, String)] = [
        (#"\b(stripe|billing|payments?|refunds?|invoices?)\b"#, "billing", "payments, Stripe webhooks"),
        (#"\b(design|figma|mockups?|logo)\b"#, "design", "UI design and Figma mockups"),
    ]

    static func id(_ prefix: String) -> String { "\(prefix)_\(UUID().uuidString.prefix(8).lowercased())" }

    static func matches(_ pattern: String, _ text: String) -> Bool {
        text.range(of: pattern, options: [.regularExpression, .caseInsensitive]) != nil
    }

    /// An ask of project `n`: ttyld's fixed rules, else a route that decides
    /// a moment later (`decide`). The demo's mates don't track a model, so
    /// `model` only matters to the real Mac.
    static func ask(_ board: Board, _ text: String, project n: Int, model: String? = nil) -> (Board, SendResult) {
        var b = board
        let roster = b.roster(of: n)
        if roster.count == 1, let only = roster.first {
            let r = RouteView(id: id("rt"), rule: .onlyMate, state: .delivered, workspace: n, decision: .continue(mateId: only.id))
            let msg = deliver(&b, text, to: only.id, route: r)
            return (b, SendResult(deliveries: [Delivery(mateId: only.id, msgId: msg)]))
        }
        if roster.isEmpty {
            let m = started(&b, name: nil, project: n)
            let r = RouteView(id: id("rt"), rule: .new, state: .delivered, workspace: n, decision: .continue(mateId: m.id))
            _ = deliver(&b, text, to: m.id, route: r)
            return (b, SendResult(created: [m.id]))
        }
        let deciding = RouteView(id: id("rt"), rule: .router, state: .deciding, workspace: n)
        asks[deciding.id] = Ask(text: text, route: deciding)
        return (b, SendResult(route: deciding))
    }

    /// The pretend router's answer for route `id`, unless you moved it meanwhile.
    static func decide(_ board: Board, _ rid: String) -> Board {
        guard var a = asks[rid], a.route.state == .deciding else { return board }
        var b = board
        let n = a.route.workspace
        let roster = b.roster(of: n)
        if let p = proposals.first(where: { matches($0.0, a.text) }), !roster.contains(where: { $0.name == p.1 }) {
            a.route.state = .proposed
            a.route.decision = .propose(name: p.1, role: p.2, mateId: nil)
            a.route.text = a.text
            asks[rid] = a
            b.apply(StreamFrame(seq: nil, event: .route(a.route)))
            return b
        }
        let picked = routerWords.first { matches($0.0, a.text) }.flatMap { w in roster.first { $0.name == w.1 } }
        guard let to = picked ?? roster.first else { return b }
        var r = a.route
        r.state = .delivered
        if picked == nil {
            r.rule = .lead
            r.why = "timeout"
            r.decision = .continue(mateId: to.id)
        } else if let fresh = a.text.range(of: #"^(add|start|new)\s+(an?\s+|the\s+)?"#, options: [.regularExpression, .caseInsensitive]) {
            let title = String(a.text[fresh.upperBound...].prefix(60))
            r.decision = .clear(mateId: to.id, title: title)
            r.sessionTitle = title
        } else {
            r.decision = .continue(mateId: to.id)
        }
        a.route = r
        a.msg = (to.id, deliver(&b, a.text, to: to.id, route: r))
        asks[rid] = a
        b.apply(StreamFrame(seq: nil, event: .route(r)))
        return b
    }

    /// `POST /v1/routes/:id/undo`: the message comes back; one its turn took
    /// reads withdrawn after a stop.
    static func undo(_ board: Board, _ r: RouteView) throws -> (Board, UndoneRoute) {
        var b = board
        var a = try movable(r.id)
        a.route.state = .undone
        withdraw(&b, a)
        asks[r.id] = a
        b.apply(StreamFrame(seq: nil, event: .route(a.route)))
        return (b, UndoneRoute(route: a.route, text: a.text))
    }

    /// `POST /v1/routes/:id/reassign`, and accept with a mate there is: mate
    /// `to` gets it on a new route of yours.
    static func reassign(_ board: Board, _ r: RouteView, to: String) throws -> (Board, RouteView) {
        var b = board
        var a = try movable(r.id)
        guard let mate = b.mates[to] else { throw ClientError(status: 404, message: "no open mate") }
        if a.route.state != .deciding, a.route.mateId == to {
            throw ClientError(status: 409, message: "it's already with \(mate.tag)")
        }
        let from = a.route.mateId
        a.route.state = .reassigned
        a.route.reassignedTo = to
        withdraw(&b, a)
        asks[r.id] = a
        b.apply(StreamFrame(seq: nil, event: .route(a.route)))
        let next = RouteView(id: id("rt"), rule: .owner, state: .delivered, workspace: a.route.workspace,
                             decision: .continue(mateId: to), reassignedFrom: from)
        let msg = deliver(&b, a.text, to: to, route: next)
        asks[next.id] = Ask(text: a.text, route: next, msg: (to, msg))
        return (b, next)
    }

    /// An import's offered team (5.7): proposals with no message, which
    /// start or are declined.
    static func offer(_ b: inout Board) {
        for (name, role) in [("agents-md", "AGENTS.md rules, documentation, and issue follow-up"),
                             ("legacy-migration", "EJB, CMP, Petstore, and ModFac migration work")] {
            let r = RouteView(id: id("rt"), rule: .import, state: .proposed, workspace: 1,
                              decision: .propose(name: name, role: role, mateId: nil))
            asks[r.id] = Ask(text: "", route: r)
            b.merge(proposal: r)
        }
    }

    /// `POST /v1/routes/:id/accept`: the proposed mate starts in the
    /// project, with its role, and gets the message; an offered one gets
    /// nothing.
    static func accept(_ board: Board, _ r: RouteView) throws -> (Board, RouteView) {
        var b = board
        guard var a = asks[r.id], a.route.state == .proposed, let p = a.route.proposed else {
            throw ClientError(status: 409, message: "it was already accepted")
        }
        let n = a.route.workspace
        if let clash = b.roster(of: n).first(where: { $0.name == p.name }) {
            throw ClientError(status: 409, message: "\(clash.tag) is in workspace \(n) now, so a new `\(p.name)` can't start there; give it the message instead")
        }
        var m = started(&b, name: p.name, project: n)
        m.role = p.role
        b.mates[m.id] = m
        a.route.state = .delivered
        a.route.decision = .propose(name: p.name, role: p.role, mateId: m.id)
        if a.route.givable { a.msg = (m.id, deliver(&b, a.text, to: m.id, route: a.route)) }
        asks[r.id] = a
        b.apply(StreamFrame(seq: nil, event: .route(a.route)))
        return (b, a.route)
    }

    private static func movable(_ rid: String) throws -> Ask {
        guard let a = asks[rid] else { throw ClientError(status: 404, message: "no route `\(rid)`") }
        switch a.route.state {
        case .undone: throw ClientError(status: 409, message: "it was already undone")
        case .reassigned: throw ClientError(status: 409, message: "it was already reassigned")
        case .deciding, .delivered, .proposed, .asking: return a
        }
    }

    /// The first mate's copy: its turn stops, and the message reads withdrawn
    /// with the route as it stands now.
    private static func withdraw(_ b: inout Board, _ a: Ask) {
        guard let at = a.msg, var m = b.messages[at.mate]?.first(where: { $0.id == at.id }) else { return }
        let mate = at.mate
        m.withdrawn = true
        m.route = a.route
        b.apply(StreamFrame(seq: nil, event: .message(m)))
        b.apply(StreamFrame(seq: nil, event: .message(Message(
            id: id("x"), mateId: mate, role: .system, text: "Stopped: you took your message back", createdAt: now()))))
        if var c = b.mates[mate] {
            c.status = .waiting
            c.statusSince = now()
            b.mates[mate] = c
        }
    }

    /// Your message, in `to`'s conversation with its route; `to` gets to work.
    private static func deliver(_ b: inout Board, _ text: String, to: String, route: RouteView) -> String {
        let msg = id("x")
        if b.messages[to] == nil { b.messages[to] = [] }
        b.apply(StreamFrame(seq: nil, event: .message(Message(
            id: msg, mateId: to, role: .user, text: text, createdAt: now(), route: route))))
        if var m = b.mates[to] {
            m.status = .running
            m.statusNote = String(text.prefix(40))
            m.attention = .working
            m.statusSince = now()
            b.mates[to] = m
        }
        return msg
    }

    /// A new mate in project `n`, numbered and tinted after the others.
    private static func started(_ b: inout Board, name: String?, project n: Int) -> Mate {
        let number = (b.mates.values.map(\.number).max() ?? 0) + 1
        let m = Mate(id: id("m"), number: number, name: name, slot: number % 9, status: .running,
                     workspace: n, statusSince: now(), attention: .working)
        b.mates[m.id] = m
        return m
    }

    // ---- sessions and runs (4.7) -------------------------------------------

    /// A mate's sessions and the runs, the first time its list opens.
    static func withSessions(_ board: Board, of mateId: String) -> Board {
        var b = board
        guard let mate = b.mates[mateId] else { return b }
        if b.sessions[mateId] == nil {
            let at = now()
            let hour: Int64 = 3_600_000
            let current = current(of: mate, in: b)
            // What its project's screen moved meanwhile: a pickup, a new session.
            let moved = (b.projectSessions[mate.workspace] ?? []).filter { $0.mateId == mateId && $0.id != current.id }
            let earlier = moved + [
                SessionView(id: "se-\(mateId)-2", title: "Map every caller of the old refresh path", mateId: mateId,
                            updatedAt: at - 5 * hour, outcome: "Listed 14 callers; three still read the token directly.",
                            workspace: mate.workspace),
                SessionView(id: "se-\(mateId)-3", title: "Why does CI time out on the iOS job?", mateId: mateId,
                            updatedAt: at - 26 * hour, outcome: "The simulator boot took 9 minutes; cached the runtime.",
                            workspace: mate.workspace),
            ]
            b.sessions[mateId] = [current] + earlier
            b.mates[mateId]?.session = current.id
        }
        if b.runs.isEmpty, let notes = b.mates["m4"], let auth = b.mates["m3"] {
            let at = now()
            b.runs = [RunView(id: "run-demo", startedAt: at - 50 * 60_000, updatedAt: at - 20 * 60_000, steps: [
                HandoffView(id: "h-demo", run: "run-demo", fromId: notes.id, fromLabel: notes.tag, toId: auth.id,
                            toLabel: auth.tag, task: "Write the auth section of the v0.9 notes", createdAt: at - 50 * 60_000),
            ], active: SessionView(id: "se-run-demo", title: "Write the auth section of the v0.9 notes", state: .waiting,
                                   mateId: auth.id, runId: "run-demo", updatedAt: at - 20 * 60_000, workspace: auth.workspace))]
        }
        return b
    }

    /// A session given to `to`: it waits there for that mate to move in.
    static func reassigned(_ s: SessionView, to: String) -> SessionView {
        var moved = s
        moved.mateId = to
        moved.state = .waiting
        moved.updatedAt = now()
        return moved
    }

    // ---- a project's backlog (docs/PROJECTS-PHASE-6.md, 6.6) -----------------

    /// What the import brought into each project: sessions other agents ran
    /// in its folders, by title, agent and days since they last ran.
    static let backlog: [Int: [(String, String, Int64)]] = [
        1: [("Fix the stream reconnect after sleep", "codex", 2),
            ("Export a conversation as Markdown", "claude", 5),
            ("Retry the Tailscale probe on wake", "gemini", 9)],
        2: [("Stripe webhook retries", "codex", 3),
            ("CSV export for orders", "claude", 6)],
    ]

    /// Project `n`'s backlog and its mates' current sessions, the first time
    /// its screen opens.
    static func withProject(_ board: Board, _ n: Int) -> Board {
        var b = board
        guard b.projectSessions[n] == nil else { return b }
        let day: Int64 = 86_400_000
        let folder = n == 1 ? "/Users/you/code/ttyl" : "/Users/you/code/site"
        let imported = (backlog[n] ?? []).enumerated().map { i, s in
            SessionView(id: "bl-\(n)-\(i)", title: s.0, state: .backlog, agent: s.1, mateId: nil,
                        updatedAt: now() - s.2 * day, workspace: n,
                        imported: ImportedFrom(agent: s.1, folder: folder, lastActive: now() - s.2 * day, gone: s.2 > 7))
        }
        let currents = b.roster(of: n).filter { $0.workspace == n }.map { current(of: $0, in: b) }
        let ids = Set(currents.map(\.id))
        let earlier = b.sessions.values.joined().filter { $0.workspace == n && !ids.contains($0.id) }
        b.load(project: n, imported + currents + earlier)
        for s in currents { b.mates[s.mateId ?? ""]?.session = s.id }
        return b
    }

    /// The session a mate is in, titled by your first message to it.
    private static func current(of mate: Mate, in b: Board) -> SessionView {
        let known = (b.sessions[mate.id] ?? []) + (b.projectSessions[mate.workspace] ?? [])
        if let s = known.first(where: { $0.id == mate.session }) { return s }
        let first = b.messages[mate.id]?.first { $0.role == .user && $0.ttyldPrompt == nil }?.text
        return SessionView(id: "se-\(mate.id)-1", title: String((first ?? mate.label).prefix(60)), state: .active,
                           mateId: mate.id, updatedAt: mate.statusSince, lastMessage: mate.lastReply ?? mate.statusNote,
                           workspace: mate.workspace)
    }

    /// `POST /v1/sessions/{id}/pickup`, `/v1/mates/{id}/clear` and
    /// `/v1/mates/{id}/sessions/{sid}/resume`, as ttyld answers them. A
    /// pickup waits for its mate to move in, with a line in its conversation.
    static func move(_ board: Board, _ m: SessionMove) throws -> (Board, SessionView) {
        var b = board
        let known = Array(b.projectSessions.values.joined()) + Array(b.sessions.values.joined())
        func mate(_ id: String) throws -> Mate {
            guard let m = b.mates[id] else { throw ClientError(status: 404, message: "no open mate `\(id)`") }
            return m
        }
        /// The mate leaves its current session, which it saves, for `s`.
        func switchTo(_ s: SessionView, _ to: Mate) {
            if let was = known.first(where: { $0.id == to.session }), was.id != s.id {
                var done = was
                done.state = .done
                done.updatedAt = now()
                b.merge(session: done)
            }
            b.mates[to.id]?.session = s.id
            b.merge(session: s)
        }
        switch m {
        case .pickUp(let sid, let to):
            let c = try mate(to)
            guard var s = known.first(where: { $0.id == sid }), s.state == .backlog else {
                throw ClientError(status: 409, message: "it isn't in the backlog")
            }
            guard c.inRoster(s.workspace) else {
                throw ClientError(status: 409, message: "\(c.tag) isn't in this session's project")
            }
            s.mateId = to
            s.state = .waiting
            s.updatedAt = now()
            b.merge(session: s)
            if b.messages[to] == nil { b.messages[to] = [] }
            let day = DateFormatter()
            day.dateFormat = "d MMM"
            let until = day.string(from: Date(timeIntervalSince1970: Double(s.lastActive) / 1000))
            b.apply(StreamFrame(seq: nil, event: .message(Message(
                id: id("x"), mateId: to, role: .system,
                text: "Picked up “\(s.title)” from the backlog: it ran in \(agents.label(of: s.agent)) until \(until)",
                createdAt: now()))))
            return (b, s)
        case .clear(let to):
            let c = try mate(to)
            let s = SessionView(id: id("se"), title: "New session", state: .active, mateId: to, updatedAt: now(), workspace: c.workspace)
            switchTo(s, c)
            return (b, s)
        case .resume(let to, let sid):
            let c = try mate(to)
            guard var s = known.first(where: { $0.id == sid && $0.mateId == to }) else {
                throw ClientError(status: 404, message: "no session `\(sid)` of \(c.tag)")
            }
            s.state = .active
            s.updatedAt = now()
            switchTo(s, c)
            return (b, s)
        }
    }
}
#endif
