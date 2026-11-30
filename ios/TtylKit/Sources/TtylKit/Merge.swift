import Foundation

// A mate asking the owner to merge its pull request (docs/SPEC.md, "Merge
// cards"). `GET /v1/merges` lists the open ones and those resolved in the
// last day; the stream's `merge` events move them on; `POST
// /v1/merges/{id}` answers. The phone shows a card only for the mate the
// owner is looking at, never on its own.

public struct MergeCard: Codable, Equatable, Sendable, Identifiable {
    public enum State: String, Codable, Sendable {
        case open, merging, merged, declined

        public init(from decoder: Decoder) throws {
            let raw = try decoder.singleValueContainer().decode(String.self)
            self = State(rawValue: raw) ?? .open
        }
    }

    /// One pull request of a set the mate opened across repositories.
    public struct SetPr: Codable, Equatable, Sendable, Identifiable {
        public var repo: String
        public var number: Int
        public var url: String
        public var title: String?
        /// `open`, `draft`, `merged` or `closed`.
        public var state: String
        /// No failing or running checks and no conflicts; nil until checked.
        public var green: Bool?
        public var id: String { "\(repo)#\(number)" }

        public init(repo: String, number: Int, url: String, title: String? = nil, state: String = "open", green: Bool? = nil) {
            self.repo = repo; self.number = number; self.url = url
            self.title = title; self.state = state; self.green = green
        }
    }

    public var id: String
    public var mateId: String
    /// `owner/name`.
    public var repo: String
    public var number: Int
    public var url: String
    public var summary: String
    public var state: State
    /// Why the last try failed, the decline note, or the merge commit.
    public var note: String?
    public var createdAt: Int64
    public var resolvedAt: Int64?
    public var set: [SetPr]
    public var waiting: Bool

    public var pending: Bool { state == .open || state == .merging }

    /// The set's open pull requests that are not green yet.
    public var notGreen: [SetPr] { self.set.filter { ($0.state == "open" || $0.state == "draft") && $0.green != true } }

    public init(id: String, mateId: String, repo: String, number: Int, url: String, summary: String,
                state: State = .open, note: String? = nil, createdAt: Int64 = 0, resolvedAt: Int64? = nil,
                set: [SetPr] = [], waiting: Bool = false) {
        self.id = id; self.mateId = mateId; self.repo = repo; self.number = number; self.url = url
        self.summary = summary; self.state = state; self.note = note; self.createdAt = createdAt
        self.resolvedAt = resolvedAt; self.set = set; self.waiting = waiting
    }

    enum CodingKeys: String, CodingKey {
        case id, mateId, repo, number, url, summary, state, note, createdAt, resolvedAt, set, waiting
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        mateId = try c.decode(String.self, forKey: .mateId)
        repo = try c.decodeIfPresent(String.self, forKey: .repo) ?? ""
        number = try c.decodeIfPresent(Int.self, forKey: .number) ?? 0
        url = try c.decodeIfPresent(String.self, forKey: .url) ?? ""
        summary = try c.decodeIfPresent(String.self, forKey: .summary) ?? ""
        state = try c.decodeIfPresent(State.self, forKey: .state) ?? .open
        note = try c.decodeIfPresent(String.self, forKey: .note)
        createdAt = try c.decodeIfPresent(Int64.self, forKey: .createdAt) ?? 0
        resolvedAt = try c.decodeIfPresent(Int64.self, forKey: .resolvedAt)
        self.set = try c.decodeIfPresent([SetPr].self, forKey: .set) ?? []
        waiting = try c.decodeIfPresent(Bool.self, forKey: .waiting) ?? false
    }
}

/// How to answer a merge card.
public struct AnswerMerge: Encodable, Equatable, Sendable {
    public enum Action: String, Encodable, Sendable { case merge, decline }
    /// For a set where only some are green.
    public enum Scope: String, Encodable, Sendable { case all, green, wait }

    public var action: Action
    public var note: String?
    public var scope: Scope?

    public init(action: Action, note: String? = nil, scope: Scope? = nil) {
        self.action = action; self.note = note; self.scope = scope
    }
}
