import Foundation

/// Everything the phone knows about the Mac, kept current by the stream.
/// A plain value so the reducer can be tested without a network.
public struct Board: Equatable, Sendable {
    public var host: String = ""
    public var mates: [String: Mate] = [:]
    public var approvals: [String: Approval] = [:]
    /// Conversations the phone has opened, oldest message first.
    public var messages: [String: [Message]] = [:]
    public var usage = Usage()
    public var workspaces: [Int: Workspace] = [:]
    /// Each mate's recent turns, oldest first; the last may be running.
    public var turns: [String: [Turn]] = [:]
    /// Merge cards by id: open ones and those answered lately.
    public var merges: [String: MergeCard] = [:]
    /// Where to resume after a reconnect.
    public var resume: Resume?

    public init() {}

    /// Applies one frame. Returns the alerts it carried, for notifications.
    @discardableResult
    public mutating func apply(_ frame: StreamFrame) -> [Alert] {
        if let seq = frame.seq, let r = resume {
            resume = Resume(epoch: r.epoch, since: max(r.since, seq))
        }
        switch frame.event {
        case .hello(let h):
            host = h.host
            if resume?.epoch != h.epoch {
                // A restarted ttyld: what we had is no longer resumable.
                resume = Resume(epoch: h.epoch, since: h.seq)
            }
        case .snapshot(let ms, let aps):
            mates = Dictionary(ms.map { ($0.id, $0) }, uniquingKeysWith: { _, b in b })
            approvals = Dictionary(aps.map { ($0.id, $0) }, uniquingKeysWith: { _, b in b })
            messages = messages.filter { mates[$0.key] != nil }
            turns = turns.filter { mates[$0.key] != nil }
            merges = merges.filter { mates[$0.value.mateId] != nil }
        case .mate(let m):
            mates[m.id] = m
        case .mateClosed(let id):
            mates[id] = nil
            messages[id] = nil
            turns[id] = nil
            merges = merges.filter { $0.value.mateId != id }
            approvals = approvals.filter { $0.value.mateId != id }
        case .message(let m):
            // Only conversations the phone has loaded; the rest load on open.
            guard var list = messages[m.mateId] else { break }
            if let i = list.firstIndex(where: { $0.id == m.id }) {
                list[i] = m
            } else {
                list.append(m)
                list.sort { $0.createdAt < $1.createdAt }
            }
            messages[m.mateId] = list
        case .approval(let a):
            approvals[a.id] = a
        case .approvalResolved(let id, _):
            approvals[id] = nil
        case .usage(let u):
            usage = u
        case .messageDeleted(let id, let mateId):
            messages[mateId]?.removeAll { $0.id == id }
        case .workspace(let w):
            workspaces[w.n] = w
        case .workspaceRemoved(let n):
            workspaces[n] = nil
        case .alert(let a):
            return [a]
        case .turn(let ev):
            turns[ev.mateId] = Turns.merge(turns[ev.mateId] ?? [], ev)
        case .merge(let m):
            merges[m.id] = m
        case .artifact, .other:
            break
        }
        return []
    }

    /// Sets a conversation from `GET /v1/mates/:id/messages`, keeping any
    /// message the stream delivered while it loaded.
    public mutating func load(messages loaded: [Message], for mateId: String) {
        var byId = Dictionary(loaded.map { ($0.id, $0) }, uniquingKeysWith: { _, b in b })
        for m in messages[mateId] ?? [] where byId[m.id] == nil { byId[m.id] = m }
        messages[mateId] = byId.values.sorted { $0.createdAt < $1.createdAt }
    }

    /// Sets a mate's turns from `GET /v1/mates/:id/turns`, keeping steps
    /// the stream delivered while it loaded.
    public mutating func load(turns loaded: [Turn], for mateId: String) {
        var list = loaded
        for t in turns[mateId] ?? [] {
            list = Turns.merge(list, TurnEvent(
                mateId: mateId, turn: t.turn, startedAt: t.startedAt, entries: t.entries,
                draft: t.draft.map { TurnEvent.DraftChange.set($0) } ?? TurnEvent.DraftChange.keep,
                endedAt: t.endedAt))
        }
        turns[mateId] = list
    }

    /// Sets the merge cards from `GET /v1/merges`.
    public mutating func load(merges loaded: [MergeCard]) {
        merges = Dictionary(loaded.map { ($0.id, $0) }, uniquingKeysWith: { _, b in b })
    }

    /// The mate's newest merge card still waiting on the owner, or merging.
    public func merge(for mateId: String) -> MergeCard? {
        merges.values.filter { $0.mateId == mateId && $0.pending }.max { $0.createdAt < $1.createdAt }
    }

    /// The mate's running turn, if it is in one.
    public func liveTurn(of mateId: String) -> Turn? {
        guard let t = turns[mateId]?.last, t.running else { return nil }
        return t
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
        if m.status == .ask || m.helperAsk != nil || approval(for: m.id) != nil { return 0 }
        if m.status == .error { return 1 }
        switch m.attention {
        case .needsYou: return 2
        case .working: return 3
        case .settled, .later: return 4
        }
    }

    /// How a mate's bubble looks.
    public func bubble(of m: Mate) -> BubbleState {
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

    public var floats: Bool { self != .held }
    public var dim: Bool { self == .settled || self == .later || self == .held }
}

/// A workspace and its open top-level mates.
public struct WorkspaceGroup: Equatable, Sendable, Identifiable {
    public var workspace: Workspace
    public var mates: [Mate]
    public var id: Int { workspace.n }
}
