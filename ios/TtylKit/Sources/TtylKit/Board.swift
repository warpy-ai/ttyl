import Foundation

/// Everything the phone knows about the Mac, kept current by the stream.
/// A plain value so the reducer can be tested without a network.
public struct Board: Equatable, Sendable {
    public var host: String = ""
    /// The optional features the Mac's `hello` named (`resume`, `alerts`,
    /// `mate-tasks`). A Mac that sends a setting but not its route says nothing.
    public var hostCaps: Set<String> = []
    /// Whether the Mac takes `PUT /v1/workspaces/{n}/mate-tasks` from this phone.
    public var canSetMateTasks: Bool { hostCaps.contains("mate-tasks") }
    public var mates: [String: Mate] = [:]
    public var approvals: [String: Approval] = [:]
    /// Merge cards (`GET /v1/merges`): open ones, and those answered recently.
    public var merges: [String: MergeView] = [:]
    /// Conversations the phone has opened, oldest message first.
    public var messages: [String: [Message]] = [:]
    public var usage = Usage()
    public var workspaces: [Int: Workspace] = [:]
    /// Each mate's latest turn, as far as the stream has shown it.
    public var turns: [String: Turn] = [:]
    /// Artifacts of the conversations the phone opened, each at its newest.
    public var artifacts: [String: ArtifactView] = [:]
    /// Your comments on those docs, by artifact id, oldest first.
    public var comments: [String: [ArtifactComment]] = [:]
    /// The open proposals of a new mate, oldest first (`GET /v1/routes/proposed`).
    public var proposals: [RouteView] = []
    /// The routes of your asks, by id, as the stream moves them on.
    public var routes: [String: RouteView] = [:]
    /// The sessions of the mates whose session list the phone opened,
    /// newest first.
    public var sessions: [String: [SessionView]] = [:]
    /// The sessions of the projects whose screen the phone opened, the
    /// backlog included, by project.
    public var projectSessions: [Int: [SessionView]] = [:]
    /// Each project's Captain chat the phone opened, oldest line first.
    public var captain: [Int: [CaptainLine]] = [:]
    /// What you said to a Captain that it hasn't answered yet, by project,
    /// oldest first.
    public internal(set) var captainTurns: [Int: [CaptainTurn]] = [:]
    /// The Captain lines the stream brought while a `GET` of their chat was
    /// on its way, by project and read (`beginLoad(captain:)`).
    var loadingCaptain: [Int: [Int: Set<String>]] = [:]
    /// The number of the last read of a Captain chat.
    var captainReads = 0
    /// The newest runs, as `GET /v1/runs` listed them.
    public var runs: [RunView] = []
    /// Where to resume after a reconnect.
    public var resume: Resume?
    /// What the stream did to a conversation while `GET /v1/mates/:id/messages`
    /// was on its way, so `load` keeps it (`beginLoad`).
    private var loading: [String: Loading] = [:]
    /// Turn frames that arrived while `GET /v1/mates/:id/turns` was on its way,
    /// replayed onto its answer (`beginLoadTurns`).
    private var loadingTurns: [String: [TurnUpdate]] = [:]
    /// Mates whose live draft missed an append and needs
    /// `GET /v1/mates/:id/turns` again (`takeStaleTurns`).
    public private(set) var staleTurns: Set<String> = []

    private struct Loading: Equatable, Sendable {
        var touched: Set<String> = []
        var deleted: Set<String> = []
    }

    public init() {}

    /// What a frame did (`take(_:)`).
    public struct Taken: Equatable, Sendable {
        public var alerts: [Alert] = []
        /// Something a screen draws from the board changed.
        public var redraws = false
    }

    /// Applies one frame and says whether the screens need to draw again.
    /// While mates write, most frames only grow a draft, which its own
    /// conversation follows apart from the board: those say no.
    public mutating func take(_ frame: StreamFrame) -> Taken {
        guard case .turn(let u) = frame.event else {
            let redraws = changes(frame.event)
            return Taken(alerts: apply(frame), redraws: redraws)
        }
        let said = turns[u.mateId]?.lastSaid
        let alerts = apply(frame)
        return Taken(alerts: alerts, redraws: turns[u.mateId]?.lastSaid != said)
    }

    /// Whether `event` leaves the board other than it is. A kind that isn't
    /// cheap to compare counts as a change.
    private func changes(_ event: StreamEvent) -> Bool {
        switch event {
        case .hello(let h): return host != h.host
        case .mate(let m): return mates[m.id] != m
        case .approval(let a): return approvals[a.id] != a
        case .approvalResolved(let id, _): return approvals[id] != nil
        case .merge(let m): return merges[m.id] != m
        case .usage(let u): return usage != u
        case .workspace(let w): return workspaces[w.n] != w
        case .talking(let t): return turn(of: t) != nil
        case .alert, .appearance, .other: return false
        default: return true
        }
    }

    /// Applies one frame. Returns the alerts it carried, for notifications.
    @discardableResult
    public mutating func apply(_ frame: StreamFrame) -> [Alert] {
        if let seq = frame.seq, let r = resume {
            resume = Resume(epoch: r.epoch, since: max(r.since, seq))
        }
        switch frame.event {
        case .hello(let h):
            host = h.host
            hostCaps = Set(h.caps)
            if resume?.epoch != h.epoch {
                // A restarted ttyld: what we had is no longer resumable.
                resume = Resume(epoch: h.epoch, since: h.seq)
            }
        case .snapshot(let ms, let aps):
            mates = Dictionary(ms.map { ($0.id, $0) }, uniquingKeysWith: { _, b in b })
            approvals = Dictionary(aps.map { ($0.id, $0) }, uniquingKeysWith: { _, b in b })
            messages = messages.filter { mates[$0.key] != nil }
            loading = loading.filter { mates[$0.key] != nil }
            loadingTurns = loadingTurns.filter { mates[$0.key] != nil }
            turns = [:]
            staleTurns = []
            artifacts = artifacts.filter { mates[$0.value.mateId] != nil }
            comments = comments.filter { artifacts[$0.key] != nil }
            sessions = sessions.filter { mates[$0.key] != nil }
            // Whom a Captain was asking may have answered while the phone was away.
            for n in captainTurns.keys {
                for i in captainTurns[n]!.indices { captainTurns[n]![i].asking = nil }
            }
        case .mate(let m):
            mates[m.id] = m
        case .mateClosed(let id):
            mates[id] = nil
            messages[id] = nil
            loading[id] = nil
            loadingTurns[id] = nil
            sessions[id] = nil
            turns[id] = nil
            staleTurns.remove(id)
            artifacts = artifacts.filter { $0.value.mateId != id }
            comments = comments.filter { artifacts[$0.key] != nil }
            approvals = approvals.filter { $0.value.mateId != id }
            merges = merges.filter { $0.value.mateId != id }
        case .message(let m):
            if let r = m.route { follow(moved: r) }
            // A reassigned session's messages come again with their new
            // mate: they leave the first one's conversation.
            for (mate, list) in messages where mate != m.mateId && list.contains(where: { $0.id == m.id }) {
                messages[mate] = list.filter { $0.id != m.id }
            }
            for mate in loading.keys where mate != m.mateId { loading[mate]?.deleted.insert(m.id) }
            loading[m.mateId]?.touched.insert(m.id)
            // Only conversations the phone has loaded; the rest load on open.
            guard var list = messages[m.mateId] else { break }
            if let i = list.firstIndex(where: { $0.id == m.id }), list[i].seq == m.seq {
                list[i] = m
            } else {
                // New, or moved to where the mate moved into its session.
                list.removeAll { $0.id == m.id }
                list.append(m)
                list.sort { $0.comesBefore($1) }
            }
            messages[m.mateId] = list
        case .approval(let a):
            approvals[a.id] = a
        case .approvalResolved(let id, _):
            approvals[id] = nil
        case .merge(let m):
            merges[m.id] = m
        case .usage(let u):
            usage = u
        case .messageDeleted(let id, let mateId):
            messages[mateId]?.removeAll { $0.id == id }
            loading[mateId]?.deleted.insert(id)
            loading[mateId]?.touched.remove(id)
        case .messageRated(let id, let mateId, let rating):
            if let i = messages[mateId]?.firstIndex(where: { $0.id == id }) {
                messages[mateId]?[i].rating = rating
            }
        case .workspace(let w):
            workspaces[w.n] = w
        case .workspaceRemoved(let n):
            workspaces[n] = nil
        case .alert(let a):
            return [a]
        case .turn(let u):
            if loadingTurns[u.mateId] != nil {
                // The read under way covers it; the frame replays onto it.
                loadingTurns[u.mateId]?.append(u)
            } else if Turn.missesDraft(turns[u.mateId], u) {
                staleTurns.insert(u.mateId)
            }
            var t = turns[u.mateId] ?? Turn(id: u.turn, startedAt: u.startedAt)
            t.apply(u)
            turns[u.mateId] = t
        case .artifact(let a):
            merge(artifact: a)
        case .artifactComment(let c):
            merge(comment: c)
        case .route(let r):
            follow(moved: r)
            merge(proposal: r)
        case .session(let s):
            merge(session: s)
        case .captain(let n, let line):
            merge(captain: n, line)
        case .talking(let t):
            follow(talk: t)
        case .appearance, .other:
            break
        }
        return []
    }

    /// Call before `GET /v1/mates/:id/messages`: from here on the stream
    /// keeps this conversation, even one the phone hadn't opened, so what
    /// arrives while the GET is on its way isn't dropped.
    public mutating func beginLoad(of mateId: String) {
        if messages[mateId] == nil { messages[mateId] = [] }
        loading[mateId] = Loading()
    }

    /// Sets a conversation from `GET /v1/mates/:id/messages`. What the stream
    /// delivered or changed since `beginLoad` is newer than the page and
    /// wins; what it deleted stays deleted; a message the page doesn't have
    /// stays. In ttyld's order (`seq`), as the stream keeps it.
    public mutating func load(messages loaded: [Message], for mateId: String) {
        let since = loading.removeValue(forKey: mateId) ?? Loading()
        var byId = Dictionary(loaded.map { ($0.id, $0) }, uniquingKeysWith: { _, b in b })
        for id in since.deleted { byId[id] = nil }
        for m in messages[mateId] ?? [] where byId[m.id] == nil || since.touched.contains(m.id) {
            byId[m.id] = m
        }
        messages[mateId] = byId.values.sorted { $0.comesBefore($1) }
    }

    /// Call before `GET /v1/mates/:id/turns`: turn frames that arrive while
    /// the GET is on its way are replayed onto its answer (`load(turns:for:)`).
    public mutating func beginLoadTurns(of mateId: String) {
        loadingTurns[mateId] = []
        staleTurns.remove(mateId)
    }

    /// The mates whose turns to read again, once each: a read is begun for
    /// each with `beginLoadTurns`, so frames until it answers are held and
    /// no second read starts.
    public mutating func takeStaleTurns() -> Set<String> {
        defer { staleTurns = [] }
        return staleTurns
    }

    /// Sets a mate's latest turn from `GET /v1/mates/:id/turns`, replaying any
    /// turn frames that arrived since `beginLoadTurns`.
    public mutating func load(turns loaded: [Turn], for mateId: String) {
        let buffered = loadingTurns.removeValue(forKey: mateId) ?? []
        var latest = loaded.last
        for var u in buffered {
            if var cur = latest {
                if u.turn == cur.id, !u.entries.isEmpty {
                    // The read may hold a step already further on (done, with
                    // its output) than the frame that added it.
                    u.entries.removeAll { e in cur.entries.contains { $0.sameStep(e) } }
                }
                cur.apply(u)
                latest = cur
            } else {
                var cur = Turn(id: u.turn, startedAt: u.startedAt)
                cur.apply(u)
                latest = cur
            }
        }
        if let latest {
            turns[mateId] = latest
        }
    }

    /// Drops the in-flight turn buffer when `GET /v1/mates/:id/turns` fails.
    public mutating func cancelLoadTurns(of mateId: String) {
        loadingTurns.removeValue(forKey: mateId)
    }

    // ---- routes, sessions and runs (docs/PROJECTS-PHASE-4.md) ----------------

    /// Starts following route `r`, one of your asks, as the stream moves it on.
    public mutating func follow(_ r: RouteView) {
        guard !r.id.isEmpty else { return }
        routes[r.id] = r
        merge(proposal: r)
    }

    /// A newer view of a route the phone follows.
    private mutating func follow(moved r: RouteView) {
        if routes[r.id] != nil { routes[r.id] = r }
    }

    /// The open proposals after a route moved: a proposal joins or changes,
    /// anything else leaves.
    public mutating func merge(proposal r: RouteView) {
        guard !r.id.isEmpty else { return }
        if let i = proposals.firstIndex(where: { $0.id == r.id }) {
            if r.state == .proposed { proposals[i] = r } else { proposals.remove(at: i) }
        } else if r.state == .proposed {
            proposals.append(r)
        }
    }

    /// A session moved on: it leaves the list of a mate that no longer has
    /// it, joins its mate's list if the phone has that one, moves to its
    /// project's list if the phone has that one, and a run whose current
    /// step it is shows it.
    public mutating func merge(session s: SessionView) {
        for (mate, list) in sessions where mate != s.mateId && list.contains(where: { $0.id == s.id }) {
            sessions[mate] = list.filter { $0.id != s.id }
        }
        if let mate = s.mateId, var list = sessions[mate] {
            list.removeAll { $0.id == s.id }
            list.append(s)
            sessions[mate] = list.sorted { $0.updatedAt > $1.updatedAt }
        }
        for (n, list) in projectSessions where n != s.workspace && list.contains(where: { $0.id == s.id }) {
            projectSessions[n] = list.filter { $0.id != s.id }
        }
        if var list = projectSessions[s.workspace] {
            list.removeAll { $0.id == s.id }
            list.append(s)
            projectSessions[s.workspace] = list
        }
        for i in runs.indices where runs[i].active?.id == s.id { runs[i].active = s }
    }

    // ---- views of the board ----------------------------------------------

    /// Top-level mates (not helpers), most urgent first: the honeycomb's
    /// order, from the center out.
    public var byPriority: [Mate] {
        mates.values.filter { !$0.isHelper }.sorted { a, b in
            let pa = priority(of: a), pb = priority(of: b)
            if pa != pb { return pa < pb }
            // Asks: the one waiting longest first. Everything else: freshest.
            if pa <= 1 { return a.statusSince < b.statusSince }
            if a.statusSince != b.statusSince { return a.statusSince > b.statusSince }
            return a.number < b.number
        }
    }

    /// 0 asks (its own or a helper's), 1 errors, 2 other needs-you, 3
    /// working, 4 settled, 5 later.
    public func priority(of m: Mate) -> Int {
        if m.attention == .later { return 5 }
        if m.status == .ask || m.helperAsk != nil || approval(for: m.id) != nil || merge(for: m.id) != nil { return 0 }
        if m.status == .error { return 1 }
        switch m.attention {
        case .needsYou: return 2
        case .working: return 3
        case .settled, .later: return 4
        }
    }

    /// How a mate's bubble looks.
    public func bubble(of m: Mate) -> BubbleState {
        if m.status == .unreachable { return .offline }
        if m.isHeld { return .held }
        switch priority(of: m) {
        case 0: return .ask
        case 1: return .error
        case 2: return .reply
        case 3: return .working
        case 5: return .later
        default: return .settled
        }
    }

    public func helpers(of id: String) -> [Mate] {
        mates.values.filter { $0.parent == id }.sorted { $0.number < $1.number }
    }

    /// The oldest approval waiting on this mate.
    public func approval(for mateId: String) -> Approval? {
        approvals.values.filter { $0.mateId == mateId }.min { $0.createdAt < $1.createdAt }
    }

    /// The oldest approval waiting on this mate or one of its helpers.
    public func approvalIncludingHelpers(for mateId: String) -> Approval? {
        let ids = Set([mateId] + helpers(of: mateId).map(\.id))
        return approvals.values.filter { ids.contains($0.mateId) }.min { $0.createdAt < $1.createdAt }
    }

    /// The oldest open merge card still waiting on this mate.
    public func merge(for mateId: String) -> MergeView? {
        merges.values
            .filter { $0.mateId == mateId && ($0.state == .open || $0.state == .merging) }
            .min { $0.createdAt < $1.createdAt }
    }

    /// What a response to an alert's notification does. `button` is nil for
    /// a tap on the notification itself. Allow opens the ask like a tap: the
    /// notification shows only the command's first line, and Allow never
    /// approves text you could not see. Deny answers right there.
    public func response(to button: NotificationButton?, mate: String?, about: String?) -> NotificationResponse? {
        let pending = about.flatMap { approvals[$0] }
        if button == .deny { return pending.map { .deny($0) } }
        guard let mate else { return nil }
        return pending == nil ? .conversation(mateId: mate) : .review(mateId: mate)
    }

    public var needsYouCount: Int { byPriority.filter { priority(of: $0) <= 2 }.count }

    /// Workspaces with their open top-level mates, in order. Includes
    /// numbered workspaces that only exist because a mate is in them.
    public var workspaceGroups: [WorkspaceGroup] {
        let top = mates.values.filter { !$0.isHelper }
        var ns = Set(workspaces.keys)
        for m in top { ns.insert(m.workspace) }
        return ns.sorted().map { n in
            let w = workspaces[n] ?? Workspace(n: n)
            let ms = top.filter { $0.workspace == n }.sorted { a, b in
                let pa = priority(of: a), pb = priority(of: b)
                return pa != pb ? pa < pb : a.number < b.number
            }
            return WorkspaceGroup(workspace: w, mates: ms)
        }
    }
}

/// The ring and badge on a mate's bubble.
public enum BubbleState: Equatable, Sendable {
    /// Waiting on an approval or an answer (its own or a helper's): amber.
    case ask
    /// Crashed or failed: red.
    case error
    /// Replied, came back from Later, or stalled too long: white dot.
    case reply
    /// Running: a blue ring.
    case working
    /// Idle and seen: dim.
    case settled
    /// Put off: dim with a moon.
    case later
    /// Waiting for the usage limit to reset: grey, and it stops floating.
    case held
    /// Its host is offline: grey, and it stops floating.
    case offline

    public var floats: Bool { self != .held && self != .offline }
    public var dim: Bool { self == .settled || self == .later || self == .held || self == .offline }
}

/// The buttons on an ask's notification; the raw value is the action's identifier.
public enum NotificationButton: String, Sendable {
    case allow, deny
}

/// What answering a notification does: deny the ask, or open the app on it.
public enum NotificationResponse: Equatable, Sendable {
    case deny(Approval)
    /// The ask's review screen, with the whole command.
    case review(mateId: String)
    case conversation(mateId: String)
}

/// A workspace and its open top-level mates.
public struct WorkspaceGroup: Equatable, Sendable, Identifiable {
    public var workspace: Workspace
    public var mates: [Mate]
    public var id: Int { workspace.n }
}

/// One save at a time per project for "Tasks per mate". The picker shows
/// the choice while it saves and stays off, and the board only takes what
/// ttyld answers, so a refusal leaves the saved value, nothing to roll back.
public struct MateTasksSaves: Equatable, Sendable {
    public private(set) var saving: [Int: Int] = [:]
    private var tickets: [Int: Int] = [:]
    private var lastTicket = 0
    public init() {}

    /// Starts saving `tasks` for project `n` and returns the save's ticket;
    /// nil when it is the saved value already or a save is in flight.
    public mutating func begin(_ n: Int, _ tasks: Int, saved: Int?) -> Int? {
        guard saved != tasks, saving[n] == nil else { return nil }
        lastTicket += 1
        saving[n] = tasks
        tickets[n] = lastTicket
        return lastTicket
    }

    /// Ends the save `ticket` stands for. False when it was dropped since:
    /// its answer is about another Mac's project `n`.
    public mutating func end(_ n: Int, _ ticket: Int) -> Bool {
        guard tickets[n] == ticket else { return false }
        saving[n] = nil
        tickets[n] = nil
        return true
    }

    /// Lets go of every save in flight, when the phone leaves its Mac.
    public mutating func drop() {
        saving = [:]
        tickets = [:]
    }

    /// What the board shows once a save's answer arrives. The answer is
    /// older than any stream event that landed meanwhile: if the board no
    /// longer shows the value the save started from, the desktop (or
    /// another phone) changed it since, and that newer value stays.
    public static func settled(board: Int?, before: Int?, answer: Int) -> Int {
        guard let board, board != before else { return answer }
        return board
    }
}
