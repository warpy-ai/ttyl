import Foundation

/// A single workspace snapshot. Claims, unlike status events, can overlap.
public struct CrewLanes: Decodable, Sendable {
    public struct Stage: Decodable, Sendable {
        public struct Member: Decodable, Sendable {
            public let mateId: String
            public let busy: Bool
            public let run: String?
        }
        public let stage: String
        public let mates: [Member]
        public let queued: Int
    }
    public struct Claim: Decodable, Sendable {
        public struct Wait: Decodable, Sendable {
            public let on, note: String
        }
        public let mateId, stage, run: String
        public let runTag, task: String?
        public let wait: Wait?
    }
    public struct Event: Decodable, Sendable, Identifiable {
        public let seq, at: Int64
        public let kind, detail: String
        public let mateId, run: String?
        public var id: Int64 { seq }
    }
    public let workspace: Int
    public let crew: Bool
    public let stages: [Stage]
    public let leases: [Claim]
    public let events: [Event]

    public struct Row: Identifiable {
        public let mate: Mate
        public var id: String { mate.id }
        public let stages: [String]
        public let claims: [Claim]
        public let events: [Event]
        public let busy: Bool
    }

    /// Keep a stable roster while status changes. A shared mate gets one card,
    /// even when named by multiple stages. Never infer membership from history.
    public static func rows(_ roster: [Mate], project: Int, snapshot: CrewLanes?) -> [Row] {
        let board = snapshot.flatMap { $0.workspace == project && $0.crew ? $0 : nil }
        let history = Dictionary(grouping: board?.events ?? [], by: \.mateId)
        let own = roster.filter { $0.workspace == project && !$0.isHelper }.sorted { $0.number < $1.number }
        return own.map { mate in
            let stages = board?.stages.filter { $0.mates.contains { $0.mateId == mate.id } } ?? []
            let names = stages.map(\.stage)
            let claims = board?.leases.filter { $0.mateId == mate.id && names.contains($0.stage) } ?? []
            let busy = claims.isEmpty
                ? stages.contains { $0.mates.contains { $0.mateId == mate.id && $0.busy } }
                : claims.contains { $0.wait == nil }
            return Row(mate: mate, stages: names, claims: claims,
                       events: (history[mate.id] ?? []).sorted { ($0.at, $0.seq) > ($1.at, $1.seq) },
                       busy: busy)
        }
    }
}

extension Client {
    public func crewLanes(_ n: Int) async throws -> CrewLanes {
        try await get("/v1/workspaces/\(n)/crew/lanes")
    }
}

extension CrewLanes.Row {
    public struct Stretch {
        public enum State { case running, waiting, done, failed }
        public var start, end: Int64
        public var state: State
    }

    /// Like desktop buildLanes, close only the matching run on handoff.
    /// The tail is bounded, so never invent a start for a missing claim.
    public func tracks(since: Int64, now: Int64) -> [[Stretch]] {
        var open: [String: Stretch] = [:]
        var finished: [Stretch] = []
        func close(_ key: String, at: Int64, failed: Bool = false) {
            guard var item = open.removeValue(forKey: key) else { return }
            item.end = at
            if failed { item.state = .failed }
            else if item.state == .running { item.state = .done }
            finished.append(item)
        }
        for e in events.reversed() where e.at <= now {
            let key = e.run ?? ""
            switch e.kind {
            case "claim":
                if open[key] == nil {
                    open[key] = open.removeValue(forKey: "") ?? Stretch(start: e.at, end: now, state: .running)
                }
            case "status":
                let status = e.detail.prefix { $0 != ":" }
                guard ["Working", "Blocked", "Done"].contains(String(status)) else { continue }
                // A mate-wide update cannot identify one of several parallel claims.
                // Keep those runs intact for their own handoffs and lease waits.
                if e.run == nil && open.count > 1 { continue }
                let target = e.run ?? open.keys.first ?? ""
                let state: Stretch.State = status == "Blocked" ? .waiting : .running
                if status != "Done", open[target]?.state == state { continue }
                close(target, at: e.at)
                if status != "Done" {
                    open[target] = Stretch(start: e.at, end: now, state: state)
                }
            case "handoff", "claim_done", "claim_lost", "claim_refused":
                let failed = e.kind == "claim_lost" || e.kind == "claim_refused"
                for id in Array(open.keys) where e.run == nil || id == key { close(id, at: e.at, failed: failed) }
            default: break
            }
        }
        if let status = open[""], [.waiting, .error, .unreachable].contains(mate.status),
           mate.statusSince >= status.start { close("", at: min(now, mate.statusSince)) }
        for claim in claims where claim.wait != nil { open[claim.run]?.state = .waiting }
        var tracks: [[Stretch]] = []
        for var item in (finished + Array(open.values)).sorted(by: { ($0.start, $0.end) < ($1.start, $1.end) }) where item.end >= since {
            item.start = max(item.start, since)
            if let i = tracks.firstIndex(where: { ($0.last?.end ?? 0) <= item.start }) { tracks[i].append(item) }
            else { tracks.append([item]) }
        }
        return tracks
    }
}
