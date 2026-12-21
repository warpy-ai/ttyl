import Foundation

// Home as the phone lists it (canvas I1): the projects you pinned first,
// each with its mates' latest updates, then every other project. A mate's
// update is where it stands now: what it asks, its crash, its reply or what
// it is doing, as of `statusSince`. ttyld keeps the same fields for every
// agent, so Claude, Codex and ACP mates read alike.

/// What a project's row signals at its end.
public enum ProjectSignal: Equatable, Sendable {
    /// A mate works: a blue dot.
    case working
    /// Nothing works and a mate waits on you: an amber ring.
    case waiting
}

/// One project on home.
public struct HomeProject: Equatable, Sendable, Identifiable {
    public var n: Int
    public var pinned: Bool
    /// Its mates as updates, the newest first. The lead the Captain
    /// stands in for is one of them: its update is the Captain's.
    public var updates: [Mate]
    /// When its newest update came.
    public var latest: Int64?
    public var signal: ProjectSignal?
    public var id: Int { n }
}

/// Home's two lists.
public struct HomeProjects: Equatable, Sendable {
    public var pinned: [HomeProject]
    public var all: [HomeProject]
}

extension Board {
    /// Project `n`'s mates as the phone shows them: its roster, without the
    /// lead the Captain stands in for.
    public func mates(of n: Int) -> [Mate] {
        let retired = workspaces[n]?.retiredLead
        return roster(of: n).filter { $0.id != retired }
    }

    /// Project `n`'s crew round its Captain (canvas I4): its mates working
    /// first, then those that ask, then the rest, each in the roster's order.
    public func crew(of n: Int) -> [Mate] {
        func rank(_ m: Mate) -> Int {
            switch bubble(of: m) {
            case .working: return 0
            case .ask: return 1
            default: return 2
            }
        }
        return mates(of: n).enumerated()
            .sorted { (rank($0.element), $0.offset) < (rank($1.element), $1.offset) }
            .map(\.element)
    }

    /// Home's projects: those in `pins` first, then the rest, each list
    /// with the latest update first and a project with none last.
    public func home(pins: [Int]) -> HomeProjects {
        var ns = Set(workspaces.keys)
        for m in mates.values where !m.isHelper { ns.insert(m.workspace) }
        let list = ns.map { n -> HomeProject in
            // A crew project whose only mate is its lead still has an
            // update: the Captain's.
            let updates = roster(of: n).sorted { a, b in
                a.statusSince != b.statusSince ? a.statusSince > b.statusSince : a.number < b.number
            }
            let signal: ProjectSignal?
            if updates.contains(where: { bubble(of: $0) == .working }) { signal = .working }
            else if updates.contains(where: { priority(of: $0) <= 2 && bubble(of: $0) != .held && bubble(of: $0) != .offline }) { signal = .waiting }
            else { signal = nil }
            return HomeProject(n: n, pinned: pins.contains(n), updates: updates, latest: updates.first?.statusSince, signal: signal)
        }
        .sorted { a, b in
            switch (a.latest, b.latest) {
            case let (x?, y?) where x != y: return x > y
            case (_?, nil): return true
            case (nil, _?): return false
            default: return a.n < b.n
            }
        }
        return HomeProjects(pinned: list.filter(\.pinned), all: list.filter { !$0.pinned })
    }
}

/// Pinned projects as the phone keeps them: numbers joined by commas.
public enum Pins {
    public static func parse(_ s: String) -> [Int] { s.split(separator: ",").compactMap { Int($0) } }

    /// `n` pinned if it wasn't, unpinned if it was.
    public static func toggle(_ n: Int, in s: String) -> String {
        var list = parse(s)
        if let i = list.firstIndex(of: n) { list.remove(at: i) } else { list.append(n) }
        return list.map(String.init).joined(separator: ",")
    }
}
