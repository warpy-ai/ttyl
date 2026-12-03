import Foundation

// A project as the phone's project screen shows it (docs/PROJECTS-PHASE-6.md,
// 6.6). The roster's order is the Mac's (`projectRoster` in
// app/src/lib/project.ts); both tests read app/src/lib/project-roster.json.

/// One mate in a project's roster.
public struct RosterRow: Equatable, Sendable, Identifiable {
    public var mate: Mate
    public var lead: Bool
    /// A mate from another project, invited in.
    public var guest: Bool
    public var id: String { mate.id }
}

/// Project `n`'s roster: the lead, then the project's own mates by number,
/// then invited guests by number. Helpers are left out. `pick` is the lead
/// the owner picked (`Workspace.lead`); while it is open and in the roster
/// it leads, else the project's own mate created first does.
public func projectRoster(_ n: Int, pick: String?, mates: [Mate]) -> [RosterRow] {
    let top = mates.filter { !$0.isHelper }
    let byNumber = { (a: Mate, b: Mate) in a.number < b.number }
    let own = top.filter { $0.workspace == n }
    let lead = top.first { $0.id == pick && $0.inRoster(n) }
        ?? own.min { ($0.createdAt, $0.number) < ($1.createdAt, $1.number) }
    let rest = top.filter { $0.id != lead?.id }
    let order = (lead.map { [$0] } ?? [])
        + rest.filter { $0.workspace == n }.sorted(by: byNumber)
        + rest.filter { $0.workspace != n && $0.invited.contains(n) }.sorted(by: byNumber)
    return order.map { RosterRow(mate: $0, lead: $0.id == lead?.id, guest: $0.workspace != n) }
}

/// A project's roster, backlog and the rest of its sessions.
public struct Project: Equatable, Sendable {
    public var n: Int
    public var name: String?
    public var roster: [RosterRow]
    /// What a mate can pick up, the one that ran last first.
    public var backlog: [SessionView]
    /// Every other session, newest first.
    public var sessions: [SessionView]
}

extension SessionView {
    /// When it last ran: outside ttyl, for one an import brought in.
    public var lastActive: Int64 { imported?.lastActive ?? updatedAt }
}

extension Board {
    /// Project `n`'s roster in the Mac's order.
    public func rosterRows(of n: Int) -> [RosterRow] {
        projectRoster(n, pick: workspaces[n]?.lead, mates: Array(mates.values))
    }

    /// Open top-level mates in project `n`'s roster, lead first.
    public func roster(of n: Int) -> [Mate] { rosterRows(of: n).map(\.mate) }

    /// Project `n` from its sessions the phone loaded (`load(project:)`).
    public func project(_ n: Int) -> Project {
        let all = projectSessions[n] ?? []
        return Project(
            n: n, name: workspaces[n]?.name, roster: rosterRows(of: n),
            backlog: all.filter { $0.state == .backlog }.sorted { $0.lastActive > $1.lastActive },
            sessions: all.filter { $0.state != .backlog }.sorted { $0.updatedAt > $1.updatedAt })
    }

    /// Sets project `n`'s sessions from `GET /v1/workspaces/{n}/sessions`.
    public mutating func load(project n: Int, _ list: [SessionView]) {
        projectSessions[n] = list.filter { $0.workspace == n }
    }
}

/// What the project screen and a mate's session sheet move: a backlog
/// session onto a mate, a mate onto a new session, or back to an earlier one.
public enum SessionMove: Equatable, Sendable {
    case pickUp(session: String, mate: String)
    case clear(mate: String)
    case resume(mate: String, session: String)
}

extension Client {
    /// Makes the move. Answers with the session the mate has now, or will
    /// move into once it is idle.
    public func move(_ m: SessionMove) async throws -> SessionView {
        switch m {
        case .pickUp(let s, let mate): return try await pickUp(session: s, mate: mate)
        case .clear(let mate): return try await clear(mate: mate)
        case .resume(let mate, let s): return try await resume(mate: mate, session: s)
        }
    }
}
