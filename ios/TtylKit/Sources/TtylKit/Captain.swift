import Foundation

// A project's Captain chat (canvas I2): ttyld's router chat,
// `GET`/`POST /v1/workspaces/{n}/router/chat`, with new lines and task
// states on the stream's `router_chat` event under the same `id`. The Mac
// draws it in app/src/components/RouterChat.tsx; `captainRows` reads the
// lines as app/src/lib/routerChat.ts `routerRows` does.

/// One line of the Captain chat.
public struct CaptainLine: Codable, Equatable, Sendable, Identifiable {
    public enum Kind: String, Codable, Sendable {
        case text, task, handoff, status, answer, ask, bounce, recall, other

        public init(from decoder: Decoder) throws {
            self = Kind(rawValue: try decoder.singleValueContainer().decode(String.self)) ?? .other
        }
    }

    public var id: String
    /// `owner` for yours, else the Captain's.
    public var role: String
    public var text: String
    public var createdAt: Int64
    public var kind: Kind
    /// The run a task, handoff or status line is about, as a person reads it.
    public var run: String?
    public var runTag: String?
    /// A task's state, or the state a status line closed its run with; an
    /// answered ask's `answered`.
    public var state: String?
    /// A handoff's sender, an answer's mate.
    public var fromLabel: String?
    public var toLabel: String?
    /// A task's mate.
    public var mateId: String?
    /// An ask's choices, at most three.
    public var options: [String]
    /// What you answered an ask.
    public var answer: String?
    /// What you sent with your words: files, photos and artifacts.
    public var attachments: [Attachment]
    /// What a reply points at, as chips under it (I5).
    public var refs: [CaptainRef]

    public var mine: Bool { role == "owner" }

    public init(id: String, role: String, text: String, createdAt: Int64, kind: Kind = .text, run: String? = nil,
                runTag: String? = nil, state: String? = nil, fromLabel: String? = nil, toLabel: String? = nil,
                mateId: String? = nil, options: [String] = [], answer: String? = nil, attachments: [Attachment] = [],
                refs: [CaptainRef] = []) {
        self.id = id; self.role = role; self.text = text; self.createdAt = createdAt; self.kind = kind
        self.run = run; self.runTag = runTag; self.state = state; self.fromLabel = fromLabel; self.toLabel = toLabel
        self.mateId = mateId; self.options = options; self.answer = answer; self.attachments = attachments
        self.refs = refs
    }

    enum CodingKeys: String, CodingKey {
        case id, role, text, createdAt, kind, run, runTag, state, fromLabel, toLabel, mateId, options, answer, attachments
        case refs
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        role = try c.decode(String.self, forKey: .role)
        text = try c.decodeIfPresent(String.self, forKey: .text) ?? ""
        createdAt = try c.decode(Int64.self, forKey: .createdAt)
        kind = try c.decodeIfPresent(Kind.self, forKey: .kind) ?? .text
        run = try c.decodeIfPresent(String.self, forKey: .run)
        runTag = try c.decodeIfPresent(String.self, forKey: .runTag)
        state = try c.decodeIfPresent(String.self, forKey: .state)
        fromLabel = try c.decodeIfPresent(String.self, forKey: .fromLabel)
        toLabel = try c.decodeIfPresent(String.self, forKey: .toLabel)
        mateId = try c.decodeIfPresent(String.self, forKey: .mateId)
        options = try c.decodeIfPresent([String].self, forKey: .options) ?? []
        answer = try c.decodeIfPresent(String.self, forKey: .answer)
        attachments = try c.decodeIfPresent([Attachment].self, forKey: .attachments) ?? []
        refs = (try c.decodeIfPresent([CaptainRef].self, forKey: .refs) ?? []).filter { $0 != .other }
    }

    /// The run as a person reads it: `#912`, else the id without `r_`.
    public var tag: String? {
        runTag ?? run.map { $0.hasPrefix("r_") ? String($0.dropFirst(2)) : $0 }
    }
}

/// One chip under a Captain reply (I5): the mate that took the work it
/// handed out, or a file or artifact you sent that it is about.
public enum CaptainRef: Codable, Equatable, Hashable, Sendable {
    case mate(id: String, name: String)
    /// `message` is your line that sent it and `index` its place there, so
    /// the phone gets it as `GET /v1/messages/{message}/attachments/{index}`.
    case file(name: String, path: String, message: String, index: Int, line: Int?)
    case artifact(id: String, title: String)
    /// A kind this build doesn't know; the line leaves it out.
    case other

    enum CodingKeys: String, CodingKey { case kind, id, name, path, message, index, line, title }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        switch try c.decodeIfPresent(String.self, forKey: .kind) {
        case "mate":
            self = .mate(id: try c.decode(String.self, forKey: .id), name: try c.decode(String.self, forKey: .name))
        case "file":
            self = .file(name: try c.decode(String.self, forKey: .name),
                         path: try c.decodeIfPresent(String.self, forKey: .path) ?? "",
                         message: try c.decode(String.self, forKey: .message),
                         index: try c.decode(Int.self, forKey: .index),
                         line: try c.decodeIfPresent(Int.self, forKey: .line))
        case "artifact":
            self = .artifact(id: try c.decode(String.self, forKey: .id), title: try c.decode(String.self, forKey: .title))
        default:
            self = .other
        }
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        switch self {
        case .mate(let id, let name):
            try c.encode("mate", forKey: .kind); try c.encode(id, forKey: .id); try c.encode(name, forKey: .name)
        case .file(let name, let path, let message, let index, let line):
            try c.encode("file", forKey: .kind); try c.encode(name, forKey: .name); try c.encode(path, forKey: .path)
            try c.encode(message, forKey: .message); try c.encode(index, forKey: .index)
            try c.encodeIfPresent(line, forKey: .line)
        case .artifact(let id, let title):
            try c.encode("artifact", forKey: .kind); try c.encode(id, forKey: .id); try c.encode(title, forKey: .title)
        case .other:
            try c.encode("other", forKey: .kind)
        }
    }
}

/// `POST /v1/workspaces/{n}/router/chat`: your words, the files the Mac
/// already has by path, and artifacts by id. Either list may stand alone.
public struct CaptainSay: Encodable, Equatable, Sendable {
    public var text: String
    public var attachments: [AttachIn]
    public var artifacts: [String]
    /// Your name for this turn: the mates the Captain asks for it say so
    /// (`LiveTalk.clientTurn`).
    public var clientTurn: String?

    public init(text: String, attachments: [AttachIn] = [], artifacts: [String] = [], clientTurn: String? = nil) {
        self.text = text; self.attachments = attachments; self.artifacts = artifacts; self.clientTurn = clientTurn
    }

    public var isEmpty: Bool {
        text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && attachments.isEmpty && artifacts.isEmpty
    }

    enum CodingKeys: String, CodingKey { case text, attachments, artifacts, clientTurn }

    /// The lists only when they hold something, as ttyld writes them.
    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(text, forKey: .text)
        if !attachments.isEmpty { try c.encode(attachments, forKey: .attachments) }
        if !artifacts.isEmpty { try c.encode(artifacts, forKey: .artifacts) }
        try c.encodeIfPresent(clientTurn, forKey: .clientTurn)
    }
}

/// `GET`/`POST /v1/workspaces/{n}/router/chat`.
public struct CaptainChat: Decodable, Equatable, Sendable {
    public var workspace: Int
    public var messages: [CaptainLine]

    public init(workspace: Int, messages: [CaptainLine]) {
        self.workspace = workspace; self.messages = messages
    }
}

/// What the Captain chat draws, in order.
public enum CaptainRow: Equatable, Sendable, Identifiable {
    /// Your words in a bubble, or the Captain's on the ground.
    case words(CaptainLine)
    /// The tasks one answer handed out, one row per run.
    case delegation(id: String, lines: [CaptainLine])
    /// One line about a run: its finish, a handoff.
    case note(CaptainLine)
    /// The Captain quoting a mate.
    case answer(CaptainLine)
    /// A mate's question relayed to you, as a card.
    case ask(CaptainLine)

    public var id: String {
        switch self {
        case .words(let l), .note(let l), .answer(let l), .ask(let l): return l.id
        case .delegation(let id, _): return id
        }
    }
}

/// A task's state that ends its run.
private let ended: Set<String> = ["done", "failed", "canceled"]

/// The chat's lines as rows: a run's task row leaves once its finish note
/// is in, and the tasks one answer queued (same time) share a card.
public func captainRows(_ lines: [CaptainLine]) -> [CaptainRow] {
    let finished = Set(lines.filter { $0.kind == .status && ended.contains($0.state ?? "") }.compactMap(\.run))
    var out: [CaptainRow] = []
    for l in lines {
        switch l.kind {
        case .task:
            if let r = l.run, finished.contains(r) { continue }
            if case .delegation(let id, var group)? = out.last, group[0].createdAt == l.createdAt {
                group.append(l)
                out[out.count - 1] = .delegation(id: id, lines: group)
            } else {
                out.append(.delegation(id: l.id, lines: [l]))
            }
        case .status, .handoff, .bounce, .recall: out.append(.note(l))
        case .answer: out.append(.answer(l))
        case .ask: out.append(.ask(l))
        case .text, .other: out.append(.words(l))
        }
    }
    return out
}

/// Something you said to a project's Captain, until it answers.
public struct CaptainTurn: Equatable, Sendable, Identifiable {
    /// The turn's name, `CaptainSay.clientTurn`.
    public var id: String
    /// Your line as the phone wrote it, shown until ttyld's own comes.
    public var line: CaptainLine
    /// ttyld's id of your line, once it has it.
    public var stored: String?
    /// The mate the Captain is asking right now.
    public var asking: String?
    /// The call that would have brought the answer is gone, so the stream
    /// or the next read of the chat does.
    public var detached = false
    /// The lines the chat had before yours: the same words said earlier.
    var before: Set<String> = []

    public var startedAt: Int64 { line.createdAt }

    /// How far the Mac's clock may be behind the phone's.
    static let slack: Int64 = 10 * 60_000

    /// The most characters ttyld keeps of what you say (`SAY_CHARS` in
    /// crates/ttyld/src/core/router_chat.rs).
    static let kept = 4_000

    /// `text` as ttyld keeps it: a longer one is cut and ends in `…`.
    static func cut(_ text: String) -> String {
        let chars = text.unicodeScalars
        guard chars.count > kept else { return text }
        return String(chars.prefix(kept - 1)) + "…"
    }

    /// Whether `l` is this turn's line as ttyld keeps it.
    func owns(_ l: CaptainLine) -> Bool {
        l.mine && l.id != line.id && !before.contains(l.id) && l.createdAt >= line.createdAt - Self.slack
            && l.attachments.count == line.attachments.count && l.text == Self.cut(line.text)
    }
}

/// Who asks whom right now (`talking`), with its end under the same id.
public struct LiveTalk: Decodable, Equatable, Sendable {
    public var id: String
    public var kind: String
    public var workspace: Int
    /// `router` for the Captain.
    public var fromId: String
    public var toLabel: String
    /// The Captain turn it is for.
    public var clientTurn: String?
    public var endedAt: Int64?

    public init(id: String, kind: String, workspace: Int, fromId: String, toLabel: String,
                clientTurn: String? = nil, endedAt: Int64? = nil) {
        self.id = id; self.kind = kind; self.workspace = workspace; self.fromId = fromId
        self.toLabel = toLabel; self.clientTurn = clientTurn; self.endedAt = endedAt
    }
}

extension Board {
    /// Call before `GET /v1/workspaces/{n}/router/chat`: lines the stream
    /// brings until it answers are newer than its page. Returns the read's
    /// number for `load` or `cancelLoad`: two of one chat can overlap.
    public mutating func beginLoad(captain n: Int) -> Int {
        captainReads += 1
        loadingCaptain[n, default: [:]][captainReads] = []
        return captainReads
    }

    /// The `GET` of `read` failed.
    public mutating func cancelLoad(captain n: Int, read: Int) { loadingCaptain[n]?[read] = nil }

    /// Sets project `n`'s Captain chat from the `GET` of `read`, keeping what
    /// the stream brought since its `beginLoad` and your lines ttyld doesn't
    /// have yet. A page older than one already set is left out.
    public mutating func load(captain chat: CaptainChat, read: Int? = nil) {
        let n = chat.workspace
        var newer: Set<String> = []
        if let read {
            guard let since = loadingCaptain[n]?[read] else { return }
            newer = since
            loadingCaptain[n] = loadingCaptain[n]?.filter { $0.key > read }
        }
        let kept = (captain[n] ?? []).filter { newer.contains($0.id) }
        captain[n] = chat.messages
        for line in kept { insert(captain: n, line) }
        for turn in captainTurns[n] ?? [] where turn.stored == nil { insert(captain: n, turn.line) }
        settle(captain: n)
    }

    /// Adds the lines of a `POST`'s answer the chat misses. Those it has
    /// came on the stream and may have moved on since.
    public mutating func fill(captain chat: CaptainChat) {
        let known = Set((captain[chat.workspace] ?? []).map(\.id))
        for line in chat.messages where !known.contains(line.id) { insert(captain: chat.workspace, line) }
        settle(captain: chat.workspace)
    }

    /// A line from the stream: a known one (same `id`) is replaced in
    /// place, a new one goes in by time.
    public mutating func merge(captain n: Int, _ line: CaptainLine) {
        for read in (loadingCaptain[n] ?? [:]).keys { loadingCaptain[n]?[read]?.insert(line.id) }
        insert(captain: n, line)
        settle(captain: n)
    }

    /// You said `line`: it shows at once, and the Captain thinks.
    public mutating func begin(captain n: Int, turn id: String, _ line: CaptainLine) {
        let before = Set((captain[n] ?? []).map(\.id))
        captainTurns[n, default: []].append(CaptainTurn(id: id, line: line, before: before))
        insert(captain: n, line)
    }

    /// The turn is over: answered, or it failed. A line ttyld never got
    /// leaves the chat.
    public mutating func end(captain n: Int, turn id: String) {
        guard let turn = captainTurns[n]?.first(where: { $0.id == id }) else { return }
        captainTurns[n]?.removeAll { $0.id == id }
        if turn.stored == nil { captain[n]?.removeAll { $0.id == turn.line.id } }
    }

    /// The call of turn `id` was lost on the way. Answers whether ttyld has
    /// your words: then the Captain's answer is still to come, and the turn
    /// ends with it.
    public mutating func detach(captain n: Int, turn id: String) -> Bool {
        guard let i = captainTurns[n]?.firstIndex(where: { $0.id == id }) else { return true }
        guard captainTurns[n]![i].stored != nil else { return false }
        captainTurns[n]![i].detached = true
        settle(captain: n)
        return true
    }

    private mutating func insert(captain n: Int, _ line: CaptainLine) {
        var lines = captain[n] ?? []
        if let i = lines.firstIndex(where: { $0.id == line.id }) {
            lines[i] = line
        } else {
            var at = lines.count
            while at > 0 && lines[at - 1].createdAt > line.createdAt { at -= 1 }
            lines.insert(line, at: at)
        }
        captain[n] = lines
    }

    /// Puts ttyld's line in the place of the phone's own copy, and ends the
    /// turns without a call that the Captain has answered.
    private mutating func settle(captain n: Int) {
        guard var open = captainTurns[n], !open.isEmpty, var lines = captain[n] else { return }
        var taken = Set(open.compactMap(\.stored))
        for i in open.indices where open[i].stored == nil {
            guard let l = lines.first(where: { !taken.contains($0.id) && open[i].owns($0) }) else { continue }
            open[i].stored = l.id
            taken.insert(l.id)
            lines.removeAll { $0.id == open[i].line.id }
        }
        open.removeAll { turn in
            guard turn.detached, let at = lines.firstIndex(where: { $0.id == turn.stored }) else { return false }
            return lines[(at + 1)...].contains { $0.role == "router" && $0.kind == .text }
        }
        captain[n] = lines
        captainTurns[n] = open
    }

    /// The open turn a talk of the Captain's is for.
    func turn(of t: LiveTalk) -> Int? {
        guard t.kind == "consult", t.fromId == "router", let id = t.clientTurn else { return nil }
        return captainTurns[t.workspace]?.firstIndex { $0.id == id }
    }

    mutating func follow(talk t: LiveTalk) {
        guard let i = turn(of: t) else { return }
        captainTurns[t.workspace]![i].asking = t.endedAt == nil ? t.toLabel : nil
    }
}
