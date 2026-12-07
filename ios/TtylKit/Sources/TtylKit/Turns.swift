import Foundation

// A mate's live turn (crates/ttyl-api/src/api.rs, `StreamEvent::Turn`): the
// steps it takes and the text it is writing right now. The stream sends the
// new steps as they happen; the phone keeps the latest turn per mate.

public enum TurnEntryKind: String, Codable, Sendable {
    case text, tool, error, thinking

    public init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = TurnEntryKind(rawValue: raw) ?? .text
    }
}

/// One step: a tool call (`Bash bun test`), text between tools, an error or
/// a line of thinking.
public struct TurnEntry: Codable, Equatable, Hashable, Sendable {
    public var kind: TurnEntryKind
    public var text: String
    /// Unix milliseconds.
    public var at: Int64

    public init(kind: TurnEntryKind, text: String, at: Int64) {
        self.kind = kind; self.text = text; self.at = at
    }
}

/// The text or thinking being written right now.
public struct TurnDraft: Codable, Equatable, Sendable {
    public var kind: TurnEntryKind
    public var text: String
    /// Counts the draft's changes, so an append lands only on the draft it extends.
    public var rev: UInt32?

    public init(kind: TurnEntryKind, text: String, rev: UInt32? = nil) {
        self.kind = kind; self.text = text; self.rev = rev
    }
}

/// Words added to the end of the draft at `rev - 1`.
public struct DraftAppend: Codable, Equatable, Sendable {
    public var rev: UInt32
    public var text: String

    public init(rev: UInt32, text: String) {
        self.rev = rev; self.text = text
    }
}

/// A mate's current turn, or its last one once it ended.
public struct Turn: Equatable, Sendable, Decodable {
    /// The owner message the turn answers.
    public var id: String
    public var startedAt: Int64
    public var entries: [TurnEntry]
    public var draft: TurnDraft?
    public var endedAt: Int64?

    /// Steps kept per turn; older ones drop off the front.
    public static let keep = 80

    enum CodingKeys: String, CodingKey { case id = "turn", startedAt, entries, draft, endedAt }

    public init(id: String, startedAt: Int64, entries: [TurnEntry] = [],
                draft: TurnDraft? = nil, endedAt: Int64? = nil) {
        self.id = id; self.startedAt = startedAt; self.entries = entries
        self.draft = draft; self.endedAt = endedAt
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        startedAt = try c.decodeIfPresent(Int64.self, forKey: .startedAt) ?? 0
        var list = (try? c.decodeIfPresent([TurnEntry].self, forKey: .entries)) ?? []
        if list.count > Turn.keep { list.removeFirst(list.count - Turn.keep) }
        entries = list
        draft = try? c.decodeIfPresent(TurnDraft.self, forKey: .draft)
        endedAt = try c.decodeIfPresent(Int64.self, forKey: .endedAt)
    }

    public var isRunning: Bool { endedAt == nil }
    /// Tool calls, for "Worked for 1m 04s · 12 steps".
    public var steps: Int { entries.filter { $0.kind == .tool }.count }
}

/// One `turn` frame. `draft` tells keep (absent), clear (null) and set apart.
public struct TurnUpdate: Decodable, Equatable, Sendable {
    public enum DraftChange: Equatable, Sendable {
        case keep, clear, set(TurnDraft)
    }

    public var mateId: String
    public var turn: String
    public var startedAt: Int64
    public var entries: [TurnEntry]
    public var draft: DraftChange
    public var draftAppend: DraftAppend?
    public var endedAt: Int64?

    enum CodingKeys: String, CodingKey { case mateId, turn, startedAt, entries, draft, draftAppend, endedAt }

    public init(mateId: String, turn: String, startedAt: Int64, entries: [TurnEntry] = [],
                draft: DraftChange = .keep, draftAppend: DraftAppend? = nil, endedAt: Int64? = nil) {
        self.mateId = mateId; self.turn = turn; self.startedAt = startedAt
        self.entries = entries; self.draft = draft; self.draftAppend = draftAppend; self.endedAt = endedAt
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        mateId = try c.decode(String.self, forKey: .mateId)
        turn = try c.decode(String.self, forKey: .turn)
        startedAt = try c.decodeIfPresent(Int64.self, forKey: .startedAt) ?? 0
        entries = (try? c.decodeIfPresent([TurnEntry].self, forKey: .entries)) ?? []
        endedAt = try c.decodeIfPresent(Int64.self, forKey: .endedAt)
        draftAppend = try? c.decodeIfPresent(DraftAppend.self, forKey: .draftAppend)
        if !c.contains(.draft) {
            draft = .keep
        } else if try c.decodeNil(forKey: .draft) {
            draft = .clear
        } else if let d = try? c.decode(TurnDraft.self, forKey: .draft) {
            draft = .set(d)
        } else {
            draft = .keep
        }
    }
}

extension Turn {
    /// Folds a frame in: the same turn grows, a new one replaces it.
    public mutating func apply(_ u: TurnUpdate) {
        if u.turn != id {
            self = Turn(id: u.turn, startedAt: u.startedAt)
        }
        entries.append(contentsOf: u.entries)
        if entries.count > Turn.keep { entries.removeFirst(entries.count - Turn.keep) }
        switch u.draft {
        case .keep: break
        case .clear: draft = nil
        case .set(let d):
            // A whole draft older than the one shown (a replay landing after
            // a fresh read) doesn't roll it back.
            if let shown = draft?.rev, let rev = d.rev, rev < shown { break }
            draft = d
        }
        // An append that doesn't follow this draft changes nothing: a repeat
        // is already in, and a gap is the caller's to heal (`missesDraft`).
        if let a = u.draftAppend, var d = draft, let rev = d.rev, rev &+ 1 == a.rev {
            d.text += a.text
            d.rev = a.rev
            draft = d
        }
        if let e = u.endedAt {
            endedAt = e
            draft = nil
        }
    }

    /// Whether `u` appends to a draft `turn` can't extend: an append was
    /// missed, or the draft itself was. Then only a fresh
    /// `GET /v1/mates/:id/turns` brings the draft back, since ttyld sends
    /// it whole again only when it doubles. A repeat isn't a gap.
    public static func missesDraft(_ turn: Turn?, _ u: TurnUpdate) -> Bool {
        guard let a = u.draftAppend, u.draft == .keep, u.endedAt == nil else { return false }
        guard let turn, turn.id == u.turn else { return true }
        if turn.endedAt != nil { return false }
        guard let d = turn.draft else { return true }
        guard let rev = d.rev else { return false }
        return a.rev > rev &+ 1
    }
}

/// What an approval is for, from the tool's name. The first line of an ask
/// is written from this, never from model text (as on the desktop,
/// app/src/views/Box.tsx `askLine`).
public enum AskKind: Equatable, Sendable {
    case command
    case edit
    case internet
    /// An MCP server, by its name.
    case connector(String)
    case tool(String)

    public init(tool: String) {
        let x = tool.lowercased()
        if x == "bash" {
            self = .command
        } else if ["write", "edit", "multiedit", "notebookedit"].contains(x) {
            self = .edit
        } else if x == "webfetch" || x == "websearch" {
            self = .internet
        } else if x.hasPrefix("mcp__") {
            let parts = x.components(separatedBy: "__")
            let server = parts.count > 1 && !parts[1].isEmpty ? parts[1] : "connector"
            self = .connector(server.prefix(1).uppercased() + server.dropFirst())
        } else {
            self = .tool(tool)
        }
    }
}
