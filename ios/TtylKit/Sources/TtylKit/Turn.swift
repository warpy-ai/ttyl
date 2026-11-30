import Foundation

// A mate's turn, live (docs/DESIGN.md, "Live turns"): the steps it takes and
// the text it is writing right now. ttyld keeps the running turn and the
// last few finished ones; `GET /v1/mates/{id}/turns` returns them and the
// stream's `turn` events move them on.

/// One step of a turn: a tool it ran, text it wrote between tools, its
/// thinking, or an error.
public struct TurnEntry: Codable, Equatable, Sendable {
    public enum Kind: String, Codable, Sendable {
        case text, tool, error, thinking

        public init(from decoder: Decoder) throws {
            let raw = try decoder.singleValueContainer().decode(String.self)
            self = Kind(rawValue: raw) ?? .text
        }
    }

    public var kind: Kind
    public var text: String
    /// Unix ms.
    public var at: Int64

    public init(kind: Kind, text: String, at: Int64) {
        self.kind = kind; self.text = text; self.at = at
    }

    /// A tool step's name and the rest of its line: `("Read", "src/a.ts")`.
    public var tool: (name: String, rest: String) {
        guard let i = text.firstIndex(of: " ") else { return (text, "") }
        return (String(text[..<i]), String(text[text.index(after: i)...]))
    }
}

/// The text or thinking being written right now.
public struct TurnDraft: Codable, Equatable, Sendable {
    public enum Kind: String, Codable, Sendable {
        case text, thinking

        public init(from decoder: Decoder) throws {
            let raw = try decoder.singleValueContainer().decode(String.self)
            self = Kind(rawValue: raw) ?? .text
        }
    }

    public var kind: Kind
    public var text: String

    public init(kind: Kind, text: String) {
        self.kind = kind; self.text = text
    }
}

/// A turn: the owner message it answers, its steps, and the draft while it
/// runs.
public struct Turn: Codable, Equatable, Sendable, Identifiable {
    /// The id of the owner message the turn answers.
    public var turn: String
    public var startedAt: Int64
    public var entries: [TurnEntry]
    public var draft: TurnDraft?
    public var endedAt: Int64?

    public var id: String { turn }
    public var running: Bool { endedAt == nil }

    /// The newest tool step: what the mate is doing now.
    public var currentStep: TurnEntry? { entries.last { $0.kind == .tool } }

    public init(turn: String, startedAt: Int64, entries: [TurnEntry] = [], draft: TurnDraft? = nil, endedAt: Int64? = nil) {
        self.turn = turn; self.startedAt = startedAt; self.entries = entries
        self.draft = draft; self.endedAt = endedAt
    }

    enum CodingKeys: String, CodingKey { case turn, startedAt, entries, draft, endedAt }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        turn = try c.decode(String.self, forKey: .turn)
        startedAt = try c.decodeIfPresent(Int64.self, forKey: .startedAt) ?? 0
        entries = try c.decodeIfPresent([TurnEntry].self, forKey: .entries) ?? []
        draft = try c.decodeIfPresent(TurnDraft.self, forKey: .draft)
        endedAt = try c.decodeIfPresent(Int64.self, forKey: .endedAt)
    }
}

/// A `turn` event: the turn moved on. `entries` are only the new steps.
/// `draft` is `.keep` when the event didn't touch it, `.set(nil)` when it
/// cleared.
public struct TurnEvent: Equatable, Sendable {
    public enum DraftChange: Equatable, Sendable {
        case keep
        case set(TurnDraft?)
    }

    public var mateId: String
    public var turn: String
    public var startedAt: Int64
    public var entries: [TurnEntry]
    public var draft: DraftChange
    public var endedAt: Int64?

    public init(mateId: String, turn: String, startedAt: Int64, entries: [TurnEntry] = [],
                draft: DraftChange = .keep, endedAt: Int64? = nil) {
        self.mateId = mateId; self.turn = turn; self.startedAt = startedAt
        self.entries = entries; self.draft = draft; self.endedAt = endedAt
    }
}

extension TurnEvent: Decodable {
    enum CodingKeys: String, CodingKey { case mateId, turn, startedAt, entries, draft, endedAt }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        mateId = try c.decode(String.self, forKey: .mateId)
        turn = try c.decode(String.self, forKey: .turn)
        startedAt = try c.decodeIfPresent(Int64.self, forKey: .startedAt) ?? 0
        entries = try c.decodeIfPresent([TurnEntry].self, forKey: .entries) ?? []
        if !c.contains(.draft) {
            draft = .keep
        } else if try c.decodeNil(forKey: .draft) {
            draft = .set(nil)
        } else {
            draft = .set(try c.decode(TurnDraft.self, forKey: .draft))
        }
        endedAt = try c.decodeIfPresent(Int64.self, forKey: .endedAt)
    }
}

public enum Turns {
    /// Turns kept per mate, as on the Mac.
    public static let kept = 9
    /// Steps kept per turn.
    public static let maxEntries = 300

    /// Folds one `turn` event into a mate's turns: new steps added (a step
    /// the phone already has is skipped, for a fetch that raced the
    /// stream), the draft replaced when the event carries one.
    public static func merge(_ list: [Turn], _ ev: TurnEvent) -> [Turn] {
        var list = list
        let i = list.firstIndex { $0.turn == ev.turn }
        var t = i.map { list[$0] } ?? Turn(turn: ev.turn, startedAt: ev.startedAt)
        for e in ev.entries where !t.entries.contains(e) { t.entries.append(e) }
        if t.entries.count > maxEntries { t.entries.removeFirst(t.entries.count - maxEntries) }
        if case .set(let d) = ev.draft { t.draft = d }
        if let end = ev.endedAt { t.endedAt = end }
        if t.endedAt != nil { t.draft = nil }
        if let i {
            list[i] = t
        } else {
            list.append(t)
            if list.count > kept { list.removeFirst(list.count - kept) }
        }
        return list
    }
}

extension Turn {
    /// `1m 52s`, `40s`, `1h 3m`: how long a finished turn worked.
    public static func duration(ms: Int64) -> String {
        let s = max(0, ms / 1000)
        if s < 60 { return "\(s)s" }
        if s < 3600 { return "\(s / 60)m \(String(format: "%02d", s % 60))s" }
        return "\(s / 3600)h \(s % 3600 / 60)m"
    }
}
