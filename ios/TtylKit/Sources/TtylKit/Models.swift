import Foundation

// The session server's types, as ttyld serializes them (crates/ttyl-api).
// Every decoder tolerates fields it doesn't know and values added later, so
// an older phone keeps working against a newer Mac.

/// A mate's status, as on its icon.
public enum MateStatus: String, Codable, Sendable {
    case running, waiting, ask, stalled, error

    public init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = MateStatus(rawValue: raw) ?? .waiting
    }
}

/// Which inbox group a mate is in.
public enum Attention: String, Codable, Sendable {
    case needsYou = "needs_you"
    case working
    case later
    case settled

    public init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = Attention(rawValue: raw) ?? .settled
    }
}

public struct QueuedMessage: Codable, Equatable, Sendable, Identifiable {
    public var id: String
    public var text: String
    public var createdAt: Int64
    /// Held until then (Unix ms), sent when the usage limit resets.
    public var holdUntil: Int64?

    public init(id: String, text: String, createdAt: Int64, holdUntil: Int64? = nil) {
        self.id = id; self.text = text; self.createdAt = createdAt; self.holdUntil = holdUntil
    }
}

public struct Mate: Codable, Equatable, Sendable, Identifiable {
    public var id: String
    public var number: Int
    public var name: String?
    public var profile: String
    public var slot: Int
    public var status: MateStatus
    public var statusNote: String?
    public var statusEmoji: String?
    public var unread: Int
    public var workspace: Int
    public var model: String?
    public var createdAt: Int64
    public var statusSince: Int64
    public var queued: [QueuedMessage]
    /// For a helper: the mate that started it.
    public var parent: String?
    public var attention: Attention
    public var laterUntil: Int64?
    public var back: Bool
    public var lastReply: String?
    public var settledSince: Int64?
    public var helperAsk: String?

    enum CodingKeys: String, CodingKey {
        case id, number, name, profile, slot, status, statusNote, statusEmoji, unread
        case workspace, model, createdAt, statusSince, queued, parent, attention
        case laterUntil, back, lastReply, settledSince, helperAsk
    }

    public init(
        id: String, number: Int, name: String? = nil, profile: String = "default",
        slot: Int = 0, status: MateStatus = .waiting, statusNote: String? = nil,
        unread: Int = 0, workspace: Int = 1, model: String? = nil,
        createdAt: Int64 = 0, statusSince: Int64 = 0, queued: [QueuedMessage] = [],
        parent: String? = nil, attention: Attention = .settled, laterUntil: Int64? = nil,
        back: Bool = false, lastReply: String? = nil, settledSince: Int64? = nil,
        helperAsk: String? = nil
    ) {
        self.id = id; self.number = number; self.name = name; self.profile = profile
        self.slot = slot; self.status = status; self.statusNote = statusNote
        self.statusEmoji = nil; self.unread = unread; self.workspace = workspace
        self.model = model; self.createdAt = createdAt; self.statusSince = statusSince
        self.queued = queued; self.parent = parent; self.attention = attention
        self.laterUntil = laterUntil; self.back = back; self.lastReply = lastReply
        self.settledSince = settledSince; self.helperAsk = helperAsk
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        number = try c.decode(Int.self, forKey: .number)
        name = try c.decodeIfPresent(String.self, forKey: .name)
        profile = try c.decodeIfPresent(String.self, forKey: .profile) ?? "default"
        slot = try c.decodeIfPresent(Int.self, forKey: .slot) ?? 0
        status = try c.decodeIfPresent(MateStatus.self, forKey: .status) ?? .waiting
        statusNote = try c.decodeIfPresent(String.self, forKey: .statusNote)
        statusEmoji = try c.decodeIfPresent(String.self, forKey: .statusEmoji)
        unread = try c.decodeIfPresent(Int.self, forKey: .unread) ?? 0
        workspace = try c.decodeIfPresent(Int.self, forKey: .workspace) ?? 1
        model = try c.decodeIfPresent(String.self, forKey: .model)
        createdAt = try c.decodeIfPresent(Int64.self, forKey: .createdAt) ?? 0
        statusSince = try c.decodeIfPresent(Int64.self, forKey: .statusSince) ?? 0
        queued = try c.decodeIfPresent([QueuedMessage].self, forKey: .queued) ?? []
        parent = try c.decodeIfPresent(String.self, forKey: .parent)
        attention = try c.decodeIfPresent(Attention.self, forKey: .attention) ?? .settled
        laterUntil = try c.decodeIfPresent(Int64.self, forKey: .laterUntil)
        back = try c.decodeIfPresent(Bool.self, forKey: .back) ?? false
        lastReply = try c.decodeIfPresent(String.self, forKey: .lastReply)
        settledSince = try c.decodeIfPresent(Int64.self, forKey: .settledSince)
        helperAsk = try c.decodeIfPresent(String.self, forKey: .helperAsk)
    }

    /// `#3 inbox`, or `#3` for a mate without a name.
    public var label: String { name ?? "#\(number)" }
    public var isHelper: Bool { parent != nil }
    /// Waiting on a message held until the usage limit resets.
    public var isHeld: Bool { queued.contains { $0.holdUntil != nil } }
}

public enum Role: String, Codable, Sendable {
    case user, mate, system

    public init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = Role(rawValue: raw) ?? .system
    }
}

/// A file a mate sent with `send_file`, kept by ttyld (`GET /v1/files/{id}`).
public struct FileRef: Codable, Equatable, Sendable, Hashable {
    public var id: String
    public var name: String
    public var size: Int64

    public init(id: String, name: String, size: Int64) {
        self.id = id; self.name = name; self.size = size
    }
}

/// What an artifact holds, from its file's extension.
public enum ArtifactKind: String, Codable, Sendable {
    case doc, code, table, image, page, diagram

    public init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = ArtifactKind(rawValue: raw) ?? .code
    }
}

/// The artifact version a message announced
/// (`GET /v1/artifacts/{id}/v/{version}/raw`).
public struct ArtifactRef: Codable, Equatable, Sendable, Hashable {
    public var id: String
    public var title: String
    public var kind: ArtifactKind
    public var version: Int

    public init(id: String, title: String, kind: ArtifactKind, version: Int) {
        self.id = id; self.title = title; self.kind = kind; self.version = version
    }
}

/// Who wrote an artifact version or a comment: the mate, or you with an
/// edit (docs/ARTIFACTS-PHASE-3.md, C6).
public enum ArtifactAuthor: String, Codable, Sendable {
    case mate, owner

    public init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = ArtifactAuthor(rawValue: raw) ?? .mate
    }
}

public struct ArtifactVersion: Codable, Equatable, Sendable, Hashable {
    public var n: Int
    public var size: Int64
    public var createdAt: Int64
    /// The mate, or you when you edited it (a Mac older than C6 sends none).
    public var author: ArtifactAuthor

    enum CodingKeys: String, CodingKey { case n, size, createdAt, author }

    public init(n: Int, size: Int64, createdAt: Int64, author: ArtifactAuthor = .mate) {
        self.n = n; self.size = size; self.createdAt = createdAt; self.author = author
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        n = try c.decode(Int.self, forKey: .n)
        size = try c.decode(Int64.self, forKey: .size)
        createdAt = try c.decode(Int64.self, forKey: .createdAt)
        author = try c.decodeIfPresent(ArtifactAuthor.self, forKey: .author) ?? .mate
    }
}

/// Your comment on one line of a doc version
/// (`GET /v1/artifacts/{id}/comments`, docs/ARTIFACTS-PHASE-3.md, C6).
public struct ArtifactComment: Codable, Equatable, Sendable, Identifiable {
    public var id: String
    public var artifactId: String
    public var version: Int
    /// From 1, in `version`'s text.
    public var line: Int
    public var body: String
    public var author: ArtifactAuthor
    public var createdAt: Int64
    /// When the mate was sent it: comments within 30 s of the first go out together.
    public var sentAt: Int64?
    /// The mate's version that changed the line, which answers it.
    public var resolvedBy: Int?

    public init(id: String, artifactId: String, version: Int, line: Int, body: String,
                author: ArtifactAuthor = .owner, createdAt: Int64, sentAt: Int64? = nil, resolvedBy: Int? = nil) {
        self.id = id; self.artifactId = artifactId; self.version = version; self.line = line
        self.body = body; self.author = author; self.createdAt = createdAt
        self.sentAt = sentAt; self.resolvedBy = resolvedBy
    }

    /// Whether it still waits for the mate: no version of its has changed the line.
    public var isOpen: Bool { resolvedBy == nil }
}

/// A file a mate published to look at again (`GET /v1/artifacts/{id}`).
public struct ArtifactView: Codable, Equatable, Sendable, Identifiable {
    public var id: String
    public var mateId: String
    public var workspaceId: Int
    public var title: String
    public var kind: ArtifactKind
    /// The published file's name, e.g. `meal-plan.md`: what a saved copy is
    /// called, and its extension picks how it's shown.
    public var name: String
    /// The newest version's number.
    public var latest: Int
    public var createdAt: Int64
    public var updatedAt: Int64
    /// The versions kept, oldest first. Old ones are pruned, never the
    /// first, so the numbers can skip.
    public var versions: [ArtifactVersion]
    /// What its page may do through the bridge, in order. Empty until the
    /// owner allows something; a grant this phone doesn't know is left out.
    public var grants: [ArtifactGrant]

    public init(id: String, mateId: String, workspaceId: Int, title: String, kind: ArtifactKind,
                name: String, latest: Int, createdAt: Int64, updatedAt: Int64, versions: [ArtifactVersion],
                grants: [ArtifactGrant] = []) {
        self.id = id; self.mateId = mateId; self.workspaceId = workspaceId; self.title = title
        self.kind = kind; self.name = name; self.latest = latest; self.createdAt = createdAt
        self.updatedAt = updatedAt; self.versions = versions; self.grants = grants
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        mateId = try c.decode(String.self, forKey: .mateId)
        workspaceId = try c.decode(Int.self, forKey: .workspaceId)
        title = try c.decode(String.self, forKey: .title)
        kind = try c.decode(ArtifactKind.self, forKey: .kind)
        name = try c.decode(String.self, forKey: .name)
        latest = try c.decode(Int.self, forKey: .latest)
        createdAt = try c.decode(Int64.self, forKey: .createdAt)
        updatedAt = try c.decode(Int64.self, forKey: .updatedAt)
        versions = try c.decode([ArtifactVersion].self, forKey: .versions)
        grants = (try c.decodeIfPresent([String].self, forKey: .grants) ?? []).compactMap(ArtifactGrant.init(rawValue:))
    }
}

/// What changed between two versions of a text artifact
/// (`GET /v1/artifacts/{id}/changes?from=&to=`).
public struct ArtifactChanges: Codable, Equatable, Sendable {
    public var from: Int
    public var to: Int
    /// A unified diff, its files named `a/v<from>` and `b/v<to>`. Empty when
    /// the two are the same.
    public var diff: String

    public init(from: Int, to: Int, diff: String) {
        self.from = from; self.to = to; self.diff = diff
    }
}

public enum AttachmentKind: String, Codable, Sendable {
    case image, file, folder

    public init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = AttachmentKind(rawValue: raw) ?? .file
    }
}

/// A file, image or folder the owner attached to a message on the Mac,
/// by its path there (`GET /v1/messages/{id}/attachments/{n}`).
public struct Attachment: Codable, Equatable, Sendable, Hashable {
    public var name: String
    public var path: String
    public var kind: AttachmentKind
    public var size: Int64

    public init(name: String, path: String, kind: AttachmentKind, size: Int64) {
        self.name = name; self.path = path; self.kind = kind; self.size = size
    }
}

public struct Message: Codable, Equatable, Sendable, Identifiable {
    public var id: String
    public var mateId: String
    public var role: Role
    public var text: String
    public var replyTo: String?
    /// Suggested answers the mate offered with a question.
    public var options: [String]
    public var createdAt: Int64
    public var from: String?
    /// A file the mate sent; the text is then just its name.
    public var file: FileRef?
    public var attachments: [Attachment]
    /// An artifact version the mate published; the text is then its title.
    /// `nil` once the artifact is deleted.
    public var artifact: ArtifactRef?
    /// Part of a session's wrap-up: ttyld's prompt (a `user` message) or
    /// the mate's answer.
    public var wrapUp: Bool
    /// On ttyld's prompt for a pass over a project's memory: the pass as it
    /// stands.
    public var memoryPass: MemoryPass?

    enum CodingKeys: String, CodingKey {
        case id, mateId, role, text, replyTo, options, createdAt, from, file, attachments, artifact
        case wrapUp, memoryPass
    }

    public init(id: String, mateId: String, role: Role, text: String, createdAt: Int64,
                options: [String] = [], replyTo: String? = nil, from: String? = nil,
                file: FileRef? = nil, attachments: [Attachment] = [],
                artifact: ArtifactRef? = nil, wrapUp: Bool = false, memoryPass: MemoryPass? = nil) {
        self.id = id; self.mateId = mateId; self.role = role; self.text = text
        self.createdAt = createdAt; self.options = options; self.replyTo = replyTo
        self.from = from; self.file = file; self.attachments = attachments
        self.artifact = artifact; self.wrapUp = wrapUp; self.memoryPass = memoryPass
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        mateId = try c.decode(String.self, forKey: .mateId)
        role = try c.decodeIfPresent(Role.self, forKey: .role) ?? .system
        text = try c.decodeIfPresent(String.self, forKey: .text) ?? ""
        replyTo = try c.decodeIfPresent(String.self, forKey: .replyTo)
        options = try c.decodeIfPresent([String].self, forKey: .options) ?? []
        createdAt = try c.decodeIfPresent(Int64.self, forKey: .createdAt) ?? 0
        from = try c.decodeIfPresent(String.self, forKey: .from)
        file = try? c.decodeIfPresent(FileRef.self, forKey: .file)
        attachments = (try? c.decodeIfPresent([Attachment].self, forKey: .attachments)) ?? []
        artifact = try? c.decodeIfPresent(ArtifactRef.self, forKey: .artifact)
        wrapUp = (try? c.decodeIfPresent(Bool.self, forKey: .wrapUp)) ?? false
        memoryPass = try? c.decodeIfPresent(MemoryPass.self, forKey: .memoryPass)
    }

    /// The prompt ttyld itself sent the mate in your place, if this is one.
    /// It is shown as a one-line note, never as your words; the mate's
    /// answer is an ordinary reply.
    public var ttyldPrompt: TtyldPrompt? {
        guard role == .user else { return nil }
        if let p = memoryPass { return .memoryPass(p.state, changes: p.changes.count) }
        return wrapUp ? .wrapUp : nil
    }
}

/// A prompt ttyld sends a mate as if you had typed it
/// (docs/PROJECTS-PHASE-3.md, 3.1 and 3.6).
public enum TtyldPrompt: Equatable, Sendable {
    /// The session is ending: the mate files what lasts and says what the
    /// session did.
    case wrapUp
    /// The project's lead tidies its memory, in a pass that waits for you.
    case memoryPass(MemoryPassState, changes: Int)
}

/// Where a pass over a project's memory stands.
public enum MemoryPassState: String, Codable, Sendable {
    case running, proposed, accepted, rejected, empty, skipped

    public init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = MemoryPassState(rawValue: raw) ?? .empty
    }
}

/// A pass over a project's memory, as its prompt carries it. The phone only
/// says where it stands; you answer it on the Mac.
public struct MemoryPass: Codable, Equatable, Sendable {
    public struct Change: Codable, Equatable, Sendable {
        public var file: String
        public init(file: String) { self.file = file }
    }

    public var id: String
    public var state: MemoryPassState
    /// The subject files it changes, once its turn ends.
    public var changes: [Change]

    enum CodingKeys: String, CodingKey { case id, state, changes }

    public init(id: String, state: MemoryPassState, changes: [Change] = []) {
        self.id = id; self.state = state; self.changes = changes
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        state = try c.decode(MemoryPassState.self, forKey: .state)
        changes = (try? c.decodeIfPresent([Change].self, forKey: .changes)) ?? []
    }
}

/// A tool call waiting for a yes.
public struct Approval: Codable, Equatable, Sendable, Identifiable {
    public var id: String
    public var mateId: String
    public var toolName: String
    public var description: String
    public var inputPreview: String
    public var createdAt: Int64

    public init(id: String, mateId: String, toolName: String, description: String,
                inputPreview: String, createdAt: Int64) {
        self.id = id; self.mateId = mateId; self.toolName = toolName
        self.description = description; self.inputPreview = inputPreview
        self.createdAt = createdAt
    }
}

public enum Behavior: String, Codable, Sendable {
    case allow, deny
}

public enum LimitStatus: String, Codable, Sendable {
    case allowed, warning, limited

    public init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = LimitStatus(rawValue: raw) ?? .allowed
    }
}

public struct UsageWindow: Codable, Equatable, Sendable {
    /// `five_hour`, `seven_day`, …
    public var kind: String
    public var status: LimitStatus
    /// Percent used, 0 to 100.
    public var used: Double?
    public var resetsAt: Int64?

    public init(kind: String, status: LimitStatus, used: Double? = nil, resetsAt: Int64? = nil) {
        self.kind = kind; self.status = status; self.used = used; self.resetsAt = resetsAt
    }
}

public struct Usage: Codable, Equatable, Sendable {
    public var windows: [UsageWindow]
    public var limitedUntil: Int64?

    public init(windows: [UsageWindow] = [], limitedUntil: Int64? = nil) {
        self.windows = windows; self.limitedUntil = limitedUntil
    }

    enum CodingKeys: String, CodingKey { case windows, limitedUntil }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        windows = try c.decodeIfPresent([UsageWindow].self, forKey: .windows) ?? []
        limitedUntil = try c.decodeIfPresent(Int64.self, forKey: .limitedUntil)
    }

    /// The window the ring shows: the five-hour one when Claude Code
    /// reported it, else the fullest.
    public var headline: UsageWindow? {
        windows.first { $0.kind == "five_hour" } ?? windows.max { ($0.used ?? 0) < ($1.used ?? 0) }
    }
}

public struct Workspace: Codable, Equatable, Sendable, Identifiable {
    public var n: Int
    public var name: String?
    public var mates: [String]
    public var id: Int { n }

    public init(n: Int, name: String? = nil, mates: [String] = []) {
        self.n = n; self.name = name; self.mates = mates
    }

    enum CodingKeys: String, CodingKey { case n, name, mates }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        n = try c.decode(Int.self, forKey: .n)
        name = try c.decodeIfPresent(String.self, forKey: .name)
        mates = try c.decodeIfPresent([String].self, forKey: .mates) ?? []
    }
}

public enum AlertKind: String, Codable, Sendable {
    case reply, question, approval, reminder, error, routine, group, note

    public init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = AlertKind(rawValue: raw) ?? .note
    }
}

/// Something worth a notification, decided by ttyld.
public struct Alert: Codable, Equatable, Sendable, Identifiable {
    public var id: String
    public var kind: AlertKind
    public var mateId: String?
    public var title: String
    public var body: String
    /// The message or approval it's about.
    public var about: String?
    public var at: Int64
}

// ---- requests -------------------------------------------------------------

public struct Targets: Codable, Equatable, Sendable {
    public var all: Bool = false
    public var ids: [String] = []
    public var names: [String] = []

    public init(ids: [String] = []) { self.ids = ids }
}

/// How a message was addressed; ttyld stores it on the message's route.
public enum Via: String, Codable, Equatable, Sendable {
    case mention, leading, sticky, box, new
}

public struct SendMessage: Codable, Equatable, Sendable {
    public var targets: Targets
    public var text: String
    public var newWorkspace: Int?
    public var newModel: String?
    public var steer: Bool = false
    public var atReset: Bool = false
    public var via: Via

    /// From a mate's screen: `box`.
    public init(to ids: [String], text: String, steer: Bool = false, atReset: Bool = false) {
        self.targets = Targets(ids: ids); self.text = text
        self.steer = steer; self.atReset = atReset
        self.via = .box
    }

    /// Starts a new mate with this as its first message.
    public init(newMate text: String, workspace: Int?, model: String?) {
        self.targets = Targets(); self.text = text
        self.newWorkspace = workspace; self.newModel = model
        self.via = .new
    }
}

public struct SendResult: Codable, Equatable, Sendable {
    /// Mates started by this message.
    public var created: [String]

    enum CodingKeys: String, CodingKey { case created }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        created = try c.decodeIfPresent([String].self, forKey: .created) ?? []
    }
}

/// `PATCH /v1/mates/:id`, only the fields the phone changes.
public struct PatchMate: Encodable, Equatable, Sendable {
    public var read: Bool?
    public var workspace: Int?
    public var later: LaterChoice?

    public init(read: Bool? = nil, workspace: Int? = nil, later: LaterChoice? = nil) {
        self.read = read; self.workspace = workspace; self.later = later
    }
}

public enum LaterChoice: Encodable, Equatable, Sendable {
    /// Until it next replies, asks or fails.
    case changes
    /// Back now.
    case off
    case until(Int64)

    public func encode(to encoder: Encoder) throws {
        switch self {
        case .changes:
            var c = encoder.singleValueContainer(); try c.encode("changes")
        case .off:
            var c = encoder.singleValueContainer(); try c.encode("off")
        case .until(let ms):
            var c = encoder.container(keyedBy: Key.self); try c.encode(ms, forKey: .until)
        }
    }

    enum Key: String, CodingKey { case until }
}

public struct PairRequest: Codable, Equatable, Sendable {
    public var code: String
    public var name: String
    public init(code: String, name: String) { self.code = code; self.name = name }
}

public struct PairResponse: Codable, Equatable, Sendable {
    public var deviceId: String
    public var token: String
    public var host: String
}

public struct ErrorBody: Codable, Sendable {
    public var error: String
}

/// The JSON coders that match ttyld's snake_case field names.
public enum Wire {
    public static func decoder() -> JSONDecoder {
        let d = JSONDecoder()
        d.keyDecodingStrategy = .convertFromSnakeCase
        return d
    }

    public static func encoder() -> JSONEncoder {
        let e = JSONEncoder()
        e.keyEncodingStrategy = .convertToSnakeCase
        return e
    }
}
