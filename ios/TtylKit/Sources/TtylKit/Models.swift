import Foundation

// The session server's types, as ttyld serializes them (crates/ttyl-api).
// Every decoder tolerates fields it doesn't know and values added later, so
// an older phone keeps working against a newer Mac.

/// A mate's status, as on its icon.
public enum MateStatus: String, Codable, Sendable {
    case running, waiting, ask, stalled, error
    /// Its host is offline: the hub can't reach it. It may still be working.
    case unreachable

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

/// A pull request a mate opened or linked (`PrLink`, crates/ttyl-api).
public enum PrState: String, Codable, Sendable {
    case open, draft, merged, closed

    public init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = PrState(rawValue: raw) ?? .open
    }
}

public struct PrLink: Codable, Equatable, Sendable, Identifiable {
    public var repo: String
    public var number: Int
    public var url: String
    public var state: PrState
    public var title: String?
    public var id: String { "\(repo)#\(number)" }

    public init(repo: String, number: Int, url: String, state: PrState, title: String? = nil) {
        self.repo = repo; self.number = number; self.url = url; self.state = state; self.title = title
    }
}

/// A file a pull request changes (`PullFile`, crates/ttyl-api).
public struct PullFile: Codable, Equatable, Sendable {
    public var path: String
    public var status: String
    public var additions: Int
    public var deletions: Int
    /// The unified diff's hunks; absent for binary and very large files.
    public var patch: String?

    public init(path: String, status: String, additions: Int, deletions: Int, patch: String? = nil) {
        self.path = path; self.status = status; self.additions = additions
        self.deletions = deletions; self.patch = patch
    }
}

/// A pull request's diff, for the Finished card (`PullDetail`,
/// crates/ttyl-api; `GET /v1/github/pulls/{owner}/{repo}/{number}`). Only
/// the fields the phone's diff viewer needs.
public struct PullDetail: Codable, Equatable, Sendable {
    public var repo: String
    public var number: Int
    public var url: String
    public var title: String
    public var state: PrState
    public var additions: Int
    public var deletions: Int
    public var changedFiles: Int
    public var files: [PullFile]

    public init(
        repo: String, number: Int, url: String, title: String, state: PrState,
        additions: Int, deletions: Int, changedFiles: Int, files: [PullFile]
    ) {
        self.repo = repo; self.number = number; self.url = url; self.title = title
        self.state = state; self.additions = additions; self.deletions = deletions
        self.changedFiles = changedFiles; self.files = files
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
    /// It is its `parent` on another task (`Workspace.mateTasks`), not a
    /// helper that one started.
    public var secondWorker: Bool
    public var attention: Attention
    public var laterUntil: Int64?
    public var back: Bool
    public var lastReply: String?
    public var settledSince: Int64?
    public var helperAsk: String?
    /// What it does, in a line or two: the router reads it.
    public var role: String?
    /// The workspaces it is invited into, besides its own.
    public var invited: [Int]
    /// Its current session's id.
    public var session: String?
    /// How hard it thinks (`low` … `max`); `nil` is the model's own.
    public var effort: String?
    /// What it may do without asking.
    public var permissionMode: PermissionMode
    /// Slash commands its session can run, without the slash, as it reported them.
    public var commands: [String]
    /// The peer it runs on, by host id; `nil` for the hub's own mates.
    public var host: String?
    /// Its session is stopped to give memory back; a message wakes it.
    public var asleep: Bool
    /// Pull requests it linked in its replies, with their state on GitHub.
    public var prs: [PrLink]
    /// The branch it last cut across its repositories.
    public var branch: String?

    enum CodingKeys: String, CodingKey {
        case id, number, name, profile, slot, status, statusNote, statusEmoji, unread
        case workspace, model, createdAt, statusSince, queued, parent, secondWorker, attention
        case laterUntil, back, lastReply, settledSince, helperAsk, role, invited, session
        case effort, permissionMode, commands, host, asleep, prs, branch
    }

    public init(
        id: String, number: Int, name: String? = nil, profile: String = "default",
        slot: Int = 0, status: MateStatus = .waiting, statusNote: String? = nil,
        unread: Int = 0, workspace: Int = 1, model: String? = nil,
        createdAt: Int64 = 0, statusSince: Int64 = 0, queued: [QueuedMessage] = [],
        parent: String? = nil, secondWorker: Bool = false, attention: Attention = .settled, laterUntil: Int64? = nil,
        back: Bool = false, lastReply: String? = nil, settledSince: Int64? = nil,
        helperAsk: String? = nil, role: String? = nil, invited: [Int] = [], session: String? = nil,
        effort: String? = nil, permissionMode: PermissionMode = .ask, commands: [String] = [],
        host: String? = nil, asleep: Bool = false, prs: [PrLink] = [], branch: String? = nil
    ) {
        self.id = id; self.number = number; self.name = name; self.profile = profile
        self.slot = slot; self.status = status; self.statusNote = statusNote
        self.statusEmoji = nil; self.unread = unread; self.workspace = workspace
        self.model = model; self.createdAt = createdAt; self.statusSince = statusSince
        self.queued = queued; self.parent = parent; self.secondWorker = secondWorker; self.attention = attention
        self.laterUntil = laterUntil; self.back = back; self.lastReply = lastReply
        self.settledSince = settledSince; self.helperAsk = helperAsk
        self.role = role; self.invited = invited; self.session = session
        self.effort = effort; self.permissionMode = permissionMode; self.commands = commands
        self.host = host; self.asleep = asleep; self.prs = prs; self.branch = branch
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
        secondWorker = (try? c.decodeIfPresent(Bool.self, forKey: .secondWorker)) ?? false
        attention = try c.decodeIfPresent(Attention.self, forKey: .attention) ?? .settled
        laterUntil = try c.decodeIfPresent(Int64.self, forKey: .laterUntil)
        back = try c.decodeIfPresent(Bool.self, forKey: .back) ?? false
        lastReply = try c.decodeIfPresent(String.self, forKey: .lastReply)
        settledSince = try c.decodeIfPresent(Int64.self, forKey: .settledSince)
        helperAsk = try c.decodeIfPresent(String.self, forKey: .helperAsk)
        role = try? c.decodeIfPresent(String.self, forKey: .role)
        invited = (try? c.decodeIfPresent([Int].self, forKey: .invited)) ?? []
        session = try? c.decodeIfPresent(String.self, forKey: .session)
        effort = try? c.decodeIfPresent(String.self, forKey: .effort)
        permissionMode = (try? c.decodeIfPresent(PermissionMode.self, forKey: .permissionMode)) ?? .ask
        commands = (try? c.decodeIfPresent([String].self, forKey: .commands)) ?? []
        host = try? c.decodeIfPresent(String.self, forKey: .host)
        asleep = (try? c.decodeIfPresent(Bool.self, forKey: .asleep)) ?? false
        prs = (try? c.decodeIfPresent([PrLink].self, forKey: .prs)) ?? []
        branch = try? c.decodeIfPresent(String.self, forKey: .branch)
    }

    /// The PR a settled Finished card should show: its last linked PR, but only once merged.
    /// An open, closed or merely-mentioned PR (`link_prs` records any PR URL a mate writes) isn't done.
    public var finishedPr: PrLink? {
        guard attention == .settled, let pr = prs.last, pr.state == .merged else { return nil }
        return pr
    }

    /// `#3 inbox`, or `#3` for a mate without a name.
    public var label: String { name ?? "#\(number)" }
    /// `#3 inbox`, as the Mac names a mate in a route's chip.
    public var tag: String { name.map { "#\(number) \($0)" } ?? "#\(number)" }
    public var isHelper: Bool { parent != nil }
    /// What a helper is called: the job it was given. An extra worker is a
    /// mate, so it goes by its name (`eng-b`).
    public var jobName: String? { secondWorker ? label : statusNote }
    /// Whether it is in project `n`'s roster: its own, or invited in.
    public func inRoster(_ n: Int) -> Bool { !isHelper && (workspace == n || invited.contains(n)) }
    /// Waiting on a message held until the usage limit resets.
    public var isHeld: Bool { queued.contains { $0.holdUntil != nil } }
    /// Asleep with a message that waits for room to wake it (memory, or the
    /// running cap): `statusNote` says why.
    public var waitsForRoom: Bool { asleep && status == .running }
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

/// What a mate may do without asking (`PATCH /v1/mates/{id} {permission_mode}`).
/// Full access is not offered.
public enum PermissionMode: String, Codable, Sendable, CaseIterable {
    case ask, acceptEdits = "accept_edits", plan, auto

    public init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = PermissionMode(rawValue: raw) ?? .ask
    }
}

/// A file going with a message, by its full path on the Mac (an upload's `path`).
public struct AttachIn: Codable, Equatable, Sendable, Hashable {
    public var path: String
    public init(path: String) { self.path = path }
}

/// A file, image or folder the owner attached to a message on the Mac,
/// by its path there (`GET /v1/messages/{id}/attachments/{n}`).
public struct Attachment: Codable, Equatable, Sendable, Hashable {
    /// The file's name; an artifact's title.
    public var name: String
    public var path: String
    public var kind: AttachmentKind
    public var size: Int64
    /// The artifact it is, when one was attached to the Captain by id.
    public var artifact: String?

    public init(name: String, path: String, kind: AttachmentKind, size: Int64, artifact: String? = nil) {
        self.name = name; self.path = path; self.kind = kind; self.size = size; self.artifact = artifact
    }
}

/// `POST /v1/previews`: an attached image's bytes, base64.
public struct Preview: Decodable, Sendable {
    public var mime: String
    public var dataB64: String
}

/// How the owner rated a mate's reply, from any of their devices.
public enum Rating: String, Codable, Equatable, Sendable {
    case up, down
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
    /// On your message: how it found this mate, and what you did with it since.
    public var route: RouteView?
    /// You took it back after the mate's turn took it.
    public var withdrawn: Bool
    /// Its place in the mate's conversation, which reads in the order the
    /// mate worked. It grows when the mate moves into the session the
    /// message waited in (a routed message, a picked-up session's history).
    public var seq: Int64?
    /// On a mate's reply: how you rated it.
    public var rating: Rating?

    enum CodingKeys: String, CodingKey {
        case id, mateId, role, text, replyTo, options, createdAt, from, file, attachments, artifact
        case wrapUp, memoryPass, route, withdrawn, seq, rating
    }

    public init(id: String, mateId: String, role: Role, text: String, createdAt: Int64,
                options: [String] = [], replyTo: String? = nil, from: String? = nil,
                file: FileRef? = nil, attachments: [Attachment] = [],
                artifact: ArtifactRef? = nil, wrapUp: Bool = false, memoryPass: MemoryPass? = nil,
                route: RouteView? = nil, withdrawn: Bool = false, seq: Int64? = nil,
                rating: Rating? = nil) {
        self.id = id; self.mateId = mateId; self.role = role; self.text = text
        self.createdAt = createdAt; self.options = options; self.replyTo = replyTo
        self.from = from; self.file = file; self.attachments = attachments
        self.artifact = artifact; self.wrapUp = wrapUp; self.memoryPass = memoryPass
        self.route = route; self.withdrawn = withdrawn; self.seq = seq
        self.rating = rating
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
        route = try? c.decodeIfPresent(RouteView.self, forKey: .route)
        withdrawn = (try? c.decodeIfPresent(Bool.self, forKey: .withdrawn)) ?? false
        seq = try? c.decodeIfPresent(Int64.self, forKey: .seq)
        rating = try? c.decodeIfPresent(Rating.self, forKey: .rating)
    }

    /// Whether it comes before `other` in the conversation: by place when
    /// both have one, else by when it was said.
    public func comesBefore(_ other: Message) -> Bool {
        // Messages without a seq (an older ttyld) come first, so the order
        // stays a strict weak ordering when a list mixes the two.
        switch (seq, other.seq) {
        case let (a?, b?): return a < b
        case (nil, nil): return createdAt < other.createdAt
        case (nil, _?): return true
        case (_?, nil): return false
        }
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
    /// The workspace directory the tool would run in, for the ask's
    /// Folder row.
    public var folder: String?
    /// The file the call would write, for the ask's Changes row.
    public var changes: String?
    /// The path, resolved, when the call reaches past `folder`, for the
    /// ask's Reaches row.
    public var reaches: String?

    public init(id: String, mateId: String, toolName: String, description: String,
                inputPreview: String, createdAt: Int64, folder: String? = nil,
                changes: String? = nil, reaches: String? = nil) {
        self.id = id; self.mateId = mateId; self.toolName = toolName
        self.description = description; self.inputPreview = inputPreview
        self.createdAt = createdAt; self.folder = folder
        self.changes = changes; self.reaches = reaches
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
    /// The mate the owner picked to lead it; nil leaves it to its first
    /// own mate.
    public var lead: String?
    /// The project's folder, absolute; the first of the server's `dirs`.
    public var folder: String?
    /// Crew is on: the project has a Captain, its chat at
    /// `/v1/workspaces/{n}/router/chat`.
    public var crew: Bool
    /// The lead the Captain stands in for while Crew is on: the phone
    /// leaves it out of the mates, as the Mac does.
    public var retiredLead: String?
    /// How many tasks each mate works on at once, 1 to 3; nil from a Mac
    /// whose ttyld can't set it.
    public var mateTasks: Int?
    /// Each mate gets its own worktrees; off, they share the folders.
    public var worktrees: Bool
    public var id: Int { n }

    public init(n: Int, name: String? = nil, mates: [String] = [], lead: String? = nil, folder: String? = nil,
                crew: Bool = false, retiredLead: String? = nil, mateTasks: Int? = nil, worktrees: Bool = false) {
        self.n = n; self.name = name; self.mates = mates; self.lead = lead; self.folder = folder
        self.crew = crew; self.retiredLead = retiredLead
        self.mateTasks = mateTasks; self.worktrees = worktrees
    }

    enum CodingKeys: String, CodingKey { case n, name, mates, lead, folder = "dir", crew, retiredLead, mateTasks, worktrees }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        n = try c.decode(Int.self, forKey: .n)
        name = try c.decodeIfPresent(String.self, forKey: .name)
        mates = try c.decodeIfPresent([String].self, forKey: .mates) ?? []
        lead = try c.decodeIfPresent(String.self, forKey: .lead)
        folder = try c.decodeIfPresent(String.self, forKey: .folder)
        crew = try c.decodeIfPresent(Bool.self, forKey: .crew) ?? false
        retiredLead = try c.decodeIfPresent(String.self, forKey: .retiredLead)
        mateTasks = try c.decodeIfPresent(Int.self, forKey: .mateTasks)
        worktrees = try c.decodeIfPresent(Bool.self, forKey: .worktrees) ?? false
    }
}

/// `/Users/alice/projects/ttyl` -> `~/projects/ttyl`, like the desktop app's
/// own `shortPath` (app/src/lib/import.ts).
public func shortHomePath(_ path: String) -> String {
    guard let range = path.range(of: #"^/Users/[^/]+"#, options: .regularExpression) else { return path }
    return path.replacingCharacters(in: range, with: "~")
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
    /// Which rule addressed it; none when ttyld routes it.
    public var via: Via?
    /// With no targets: ttyld finds its mate in project `n`
    /// (docs/PROJECTS-PHASE-4.md, 4.4). Without it, no targets start a mate.
    public var route: Int?
    /// With no targets: it goes in project `n`'s backlog, for whichever
    /// mate picks it up, and no mate gets it now.
    public var backlog: Int?
    /// Files going with it, uploaded first (`POST /v1/uploads`).
    public var attachments: [AttachIn]?
    /// Client-generated key so retrying a timed-out send returns the first
    /// response instead of delivering a duplicate.
    public var idempotencyKey: String?

    /// From a mate's screen: `box`.
    public init(to ids: [String], text: String, steer: Bool = false, atReset: Bool = false,
                attachments: [AttachIn] = [], idempotencyKey: String? = UUID().uuidString) {
        self.targets = Targets(ids: ids); self.text = text
        self.steer = steer; self.atReset = atReset
        self.via = .box
        self.attachments = attachments.isEmpty ? nil : attachments
        self.idempotencyKey = idempotencyKey
    }

    /// Starts a new mate with this as its first message.
    public init(newMate text: String, workspace: Int?, model: String?,
                attachments: [AttachIn] = [], idempotencyKey: String? = UUID().uuidString) {
        self.targets = Targets(); self.text = text
        self.newWorkspace = workspace; self.newModel = model
        self.via = .new
        self.attachments = attachments.isEmpty ? nil : attachments
        self.idempotencyKey = idempotencyKey
    }

    /// Asks project `n`: ttyld picks the mate. `model` rides along for the
    /// mate the route starts, if it starts one; one it lands on instead
    /// keeps its own.
    public init(ask text: String, project n: Int, model: String? = nil,
                attachments: [AttachIn] = [], idempotencyKey: String? = UUID().uuidString) {
        self.targets = Targets(); self.text = text
        self.route = n
        self.newModel = model
        self.attachments = attachments.isEmpty ? nil : attachments
        self.idempotencyKey = idempotencyKey
    }

    /// Puts it in project `n`'s backlog: no mate gets it until one picks
    /// it up.
    public init(backlog text: String, project n: Int,
                attachments: [AttachIn] = [], idempotencyKey: String? = UUID().uuidString) {
        self.targets = Targets(); self.text = text
        self.backlog = n
        self.attachments = attachments.isEmpty ? nil : attachments
        self.idempotencyKey = idempotencyKey
    }
}

public struct Delivery: Codable, Equatable, Sendable {
    public var mateId: String
    public var msgId: String

    public init(mateId: String, msgId: String) { self.mateId = mateId; self.msgId = msgId }
}

public struct SendResult: Codable, Equatable, Sendable {
    /// Mates started by this message.
    public var created: [String]
    /// The mates it reached, and its message in each.
    public var deliveries: [Delivery]
    /// An ask waiting for the router: its route, `deciding`. A route event
    /// says where it went.
    public var route: RouteView?

    enum CodingKeys: String, CodingKey { case created, deliveries, route }

    public init(created: [String] = [], deliveries: [Delivery] = [], route: RouteView? = nil) {
        self.created = created; self.deliveries = deliveries; self.route = route
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        created = try c.decodeIfPresent([String].self, forKey: .created) ?? []
        deliveries = (try? c.decodeIfPresent([Delivery].self, forKey: .deliveries)) ?? []
        route = try? c.decodeIfPresent(RouteView.self, forKey: .route)
    }
}

// ---- routes (docs/PROJECTS-PHASE-4.md, 4.4 to 4.7) -------------------------

/// How a message found its mate: the client's `Via`, or a rule ttyld ran.
public enum RouteRule: String, Codable, Sendable {
    case mention, leading, sticky, box, new
    /// The only open mate in the project.
    case onlyMate = "only_mate"
    /// The router call picked it.
    case router
    /// The router couldn't decide, and you had messaged no mate there, so
    /// it went to the project's lead.
    case lead
    /// The router couldn't decide, so it went to the mate you messaged last.
    case lastUsed = "last_used"
    /// You reassigned it.
    case owner
    /// A mate handed work to a name nobody has: a proposal from that mate.
    case handoff
    /// An import into a project with no mate offered one of its team, with
    /// no message.
    case `import`
    case unknown

    public init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = RouteRule(rawValue: raw) ?? .unknown
    }
}

/// Where a route stands.
public enum RouteState: String, Codable, Sendable {
    /// The router call runs, or it waits behind one in its project.
    case deciding
    /// Its message went to the mate.
    case delivered
    /// It proposed a new mate, and waits for you.
    case proposed
    /// You took it back.
    case undone
    /// You sent it to another mate, on a new route.
    case reassigned
    /// The router couldn't decide, and the Mac's "Ask me which mate" holds
    /// it for you to pick (`RouterSettings.ask`).
    case asking

    public init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = RouteState(rawValue: raw) ?? .delivered
    }
}

/// The Mac's router setting (`GET /v1/router`): with `ask` on, a message
/// the router can't place waits for you (`RouteState.asking`) instead of
/// going to the project's lead.
public struct RouterSettings: Equatable, Sendable, Decodable {
    public var ask: Bool

    public init(ask: Bool = false) { self.ask = ask }

    private enum Key: String, CodingKey { case ask }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: Key.self)
        ask = (try? c.decode(Bool.self, forKey: .ask)) ?? false
    }
}

/// Where a route sent its message.
public enum RouteDecision: Equatable, Sendable {
    /// The mate's current session.
    case `continue`(mateId: String)
    /// One of the mate's earlier sessions.
    case switchBack(mateId: String, sessionId: String)
    /// A new session of the mate's.
    case clear(mateId: String, title: String?)
    /// A new mate, which waits for you; `mateId` is the one your accept started.
    case propose(name: String, role: String, mateId: String?)
    /// A session from the project's backlog, which the mate picks up: the
    /// message waits after its history.
    case pickUp(mateId: String, sessionId: String)

    /// The mate it sends the message to; none for a proposal not accepted yet.
    public var mateId: String? {
        switch self {
        case .continue(let id), .switchBack(let id, _), .clear(let id, _), .pickUp(let id, _): return id
        case .propose(_, _, let id): return id
        }
    }
}

extension RouteDecision: Codable {
    // ttyld tags each with its name: `{"switch_back": {"mate_id": …, "session_id": …}}`.
    enum Kind: String, CodingKey { case `continue`, switchBack, clear, propose, pickUp }
    enum Field: String, CodingKey { case mateId, sessionId, title, name, role }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: Kind.self)
        guard let kind = c.allKeys.first else {
            throw DecodingError.dataCorrupted(.init(codingPath: c.codingPath, debugDescription: "no decision"))
        }
        let f = try c.nestedContainer(keyedBy: Field.self, forKey: kind)
        switch kind {
        case .continue:
            self = .continue(mateId: try f.decode(String.self, forKey: .mateId))
        case .switchBack:
            self = .switchBack(mateId: try f.decode(String.self, forKey: .mateId),
                               sessionId: try f.decode(String.self, forKey: .sessionId))
        case .clear:
            self = .clear(mateId: try f.decode(String.self, forKey: .mateId),
                          title: try f.decodeIfPresent(String.self, forKey: .title))
        case .propose:
            self = .propose(name: try f.decode(String.self, forKey: .name),
                            role: try f.decodeIfPresent(String.self, forKey: .role) ?? "",
                            mateId: try f.decodeIfPresent(String.self, forKey: .mateId))
        case .pickUp:
            self = .pickUp(mateId: try f.decode(String.self, forKey: .mateId),
                           sessionId: try f.decode(String.self, forKey: .sessionId))
        }
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: Kind.self)
        switch self {
        case .continue(let id):
            var f = c.nestedContainer(keyedBy: Field.self, forKey: .continue)
            try f.encode(id, forKey: .mateId)
        case .switchBack(let id, let session):
            var f = c.nestedContainer(keyedBy: Field.self, forKey: .switchBack)
            try f.encode(id, forKey: .mateId)
            try f.encode(session, forKey: .sessionId)
        case .clear(let id, let title):
            var f = c.nestedContainer(keyedBy: Field.self, forKey: .clear)
            try f.encode(id, forKey: .mateId)
            try f.encodeIfPresent(title, forKey: .title)
        case .propose(let name, let role, let id):
            var f = c.nestedContainer(keyedBy: Field.self, forKey: .propose)
            try f.encode(name, forKey: .name)
            try f.encode(role, forKey: .role)
            try f.encodeIfPresent(id, forKey: .mateId)
        case .pickUp(let id, let session):
            var f = c.nestedContainer(keyedBy: Field.self, forKey: .pickUp)
            try f.encode(id, forKey: .mateId)
            try f.encode(session, forKey: .sessionId)
        }
    }
}

/// How one of your messages found its mate, and what you did with it since.
public struct RouteView: Codable, Equatable, Sendable, Identifiable {
    public var id: String
    public var rule: RouteRule
    public var state: RouteState
    /// The project it was routed in.
    public var workspace: Int
    /// `nil` while deciding (or a decision this phone doesn't know).
    public var decision: RouteDecision?
    /// Why the router couldn't decide, on a `lastUsed` or `lead` route:
    /// `timeout`, `no such mate`, ….
    public var why: String?
    /// The session it went into, after a switch back, a clear or a pickup.
    public var sessionTitle: String?
    /// On a pickup: the agent its backlog session ran on, outside ttyl (`codex`).
    public var pickedUpFrom: String?
    /// On a reassign's route: the mate you took it from.
    public var reassignedFrom: String?
    /// On a reassigned route: the mate you sent it to.
    public var reassignedTo: String?
    /// On a mate's handoff that waits as a proposal: that mate.
    public var from: String?
    /// On a proposal: what the new mate gets.
    public var text: String?

    enum CodingKeys: String, CodingKey {
        case id, rule, state, workspace, decision, why, sessionTitle, pickedUpFrom, reassignedFrom, reassignedTo, from, text
    }

    public init(id: String, rule: RouteRule, state: RouteState, workspace: Int = 1,
                decision: RouteDecision? = nil, why: String? = nil, sessionTitle: String? = nil,
                pickedUpFrom: String? = nil, reassignedFrom: String? = nil, reassignedTo: String? = nil,
                from: String? = nil, text: String? = nil) {
        self.id = id; self.rule = rule; self.state = state; self.workspace = workspace
        self.decision = decision; self.why = why; self.sessionTitle = sessionTitle
        self.pickedUpFrom = pickedUpFrom
        self.reassignedFrom = reassignedFrom; self.reassignedTo = reassignedTo
        self.from = from; self.text = text
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decodeIfPresent(String.self, forKey: .id) ?? ""
        rule = try c.decodeIfPresent(RouteRule.self, forKey: .rule) ?? .unknown
        state = try c.decodeIfPresent(RouteState.self, forKey: .state) ?? .delivered
        workspace = try c.decodeIfPresent(Int.self, forKey: .workspace) ?? 1
        decision = try? c.decodeIfPresent(RouteDecision.self, forKey: .decision)
        why = try c.decodeIfPresent(String.self, forKey: .why)
        sessionTitle = try c.decodeIfPresent(String.self, forKey: .sessionTitle)
        pickedUpFrom = try c.decodeIfPresent(String.self, forKey: .pickedUpFrom)
        reassignedFrom = try c.decodeIfPresent(String.self, forKey: .reassignedFrom)
        reassignedTo = try c.decodeIfPresent(String.self, forKey: .reassignedTo)
        from = try c.decodeIfPresent(String.self, forKey: .from)
        text = try c.decodeIfPresent(String.self, forKey: .text)
    }

    /// The mate it sent its message to.
    public var mateId: String? { decision?.mateId }

    /// Shown as a chip: what ttyld decided, and your reassigns. A proposal
    /// has its card instead, and a mention or a box needs no chip.
    public var chipped: Bool {
        (rule == .router || rule == .lastUsed || rule == .lead || rule == .owner) && state != .proposed
    }

    /// Whether an undo or a reassign may still apply. ttyld refuses the
    /// rest with why: an undo of a message its mate answered.
    public var movable: Bool { !id.isEmpty && (state == .deciding || state == .delivered) }

    /// Whether a proposal has a message to give a mate there is: an
    /// import's offer has none, so it can only be started or declined
    /// (the Mac's `givable`, app/src/lib/routing.ts).
    public var givable: Bool { rule != .import }

    /// The proposed mate's name and role, on a proposal.
    public var proposed: (name: String, role: String)? {
        if case .propose(let name, let role, _) = decision { return (name, role) }
        return nil
    }

    /// What its chip says, in the Mac's words (app/src/lib/routing.ts,
    /// `routeLine`); the app fills in the names.
    public var chip: RouteChip {
        switch state {
        case .proposed: return .proposal(name: proposed?.name, role: proposed?.role)
        case .undone: return .undone
        case .reassigned: return .reassignedTo(reassignedTo)
        // The phone has no picker for it yet: it reads as routing.
        case .deciding, .delivered, .asking: break
        }
        guard state == .delivered, let to = mateId, let decision else { return .routing }
        if rule == .owner { return .reassigned(to: to, from: reassignedFrom) }
        if rule == .lastUsed { return .lastUsed(to: to, why: why) }
        if rule == .lead { return .lead(to: to, why: why) }
        switch decision {
        case .switchBack: return .resumed(to: to, title: sessionTitle ?? "")
        case .clear(_, let title): return .newSession(to: to, title: sessionTitle ?? title ?? "")
        case .propose: return .newMate(to: to)
        case .continue: return .sent(to: to)
        case .pickUp: return .pickedUp(to: to, title: sessionTitle ?? "", agent: pickedUpFrom ?? "")
        }
    }
}

/// A route's chip, by kind. Mates are by id.
public enum RouteChip: Equatable, Sendable {
    /// The router is deciding.
    case routing
    /// The current session of mate `to`.
    case sent(to: String)
    case resumed(to: String, title: String)
    case newSession(to: String, title: String)
    /// A session from the backlog that ran on `agent` (an agent id), which `to` picked up.
    case pickedUp(to: String, title: String, agent: String)
    /// The mate your accept of a proposal started.
    case newMate(to: String)
    /// The router failed, so the mate you messaged last got it.
    case lastUsed(to: String, why: String?)
    /// The router failed and you had messaged no mate, so the lead got it.
    case lead(to: String, why: String?)
    /// You gave it to `to`, from `from` when the router had picked one.
    case reassigned(to: String, from: String?)
    case undone
    /// Moved on to another mate, `nil` when ttyld didn't say which.
    case reassignedTo(String?)
    /// A new mate waits for you.
    case proposal(name: String?, role: String?)
}

/// `POST /v1/routes/{id}/undo`: the route, now `undone`, and what you sent.
public struct UndoneRoute: Codable, Equatable, Sendable {
    public var route: RouteView
    public var text: String
    public var attachments: [Attachment]

    enum CodingKeys: String, CodingKey { case route, text, attachments }

    public init(route: RouteView, text: String, attachments: [Attachment] = []) {
        self.route = route; self.text = text; self.attachments = attachments
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        route = try c.decode(RouteView.self, forKey: .route)
        text = try c.decodeIfPresent(String.self, forKey: .text) ?? ""
        attachments = (try? c.decodeIfPresent([Attachment].self, forKey: .attachments)) ?? []
    }
}

// ---- sessions and runs (docs/PROJECTS-PHASE-4.md, 4.7) ---------------------

public enum SessionState: String, Codable, Sendable {
    /// `backlog`: imported from another agent, with no mate until one picks
    /// it up.
    case active, waiting, done, archived, backlog

    public init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = SessionState(rawValue: raw) ?? .done
    }
}

/// One piece of a mate's work (`GET /v1/mates/{id}/sessions`).
public struct SessionView: Codable, Equatable, Sendable, Identifiable {
    public var id: String
    /// Your first message in it, cut; "New session" until then.
    public var title: String
    public var state: SessionState
    /// The agent it runs on.
    public var agent: String
    public var mateId: String?
    /// The run of handoffs it belongs to.
    public var runId: String?
    public var updatedAt: Int64
    public var lastMessage: String?
    /// What it did, in one line, once wrapped up.
    public var outcome: String?
    public var workspace: Int
    /// Where an import brought it in from; nil for ttyl's own.
    public var imported: ImportedFrom?

    enum CodingKeys: String, CodingKey {
        case id, title, state, agent, mateId, runId, updatedAt, lastMessage, outcome, workspace, imported
    }

    public init(id: String, title: String, state: SessionState = .done, agent: String = "claude",
                mateId: String?, runId: String? = nil, updatedAt: Int64, lastMessage: String? = nil,
                outcome: String? = nil, workspace: Int = 1, imported: ImportedFrom? = nil) {
        self.id = id; self.title = title; self.state = state; self.agent = agent
        self.mateId = mateId; self.runId = runId; self.updatedAt = updatedAt
        self.lastMessage = lastMessage; self.outcome = outcome; self.workspace = workspace
        self.imported = imported
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        title = try c.decodeIfPresent(String.self, forKey: .title) ?? ""
        state = try c.decodeIfPresent(SessionState.self, forKey: .state) ?? .done
        agent = try c.decodeIfPresent(String.self, forKey: .agent) ?? ""
        mateId = try c.decodeIfPresent(String.self, forKey: .mateId)
        runId = try c.decodeIfPresent(String.self, forKey: .runId)
        updatedAt = try c.decodeIfPresent(Int64.self, forKey: .updatedAt) ?? 0
        lastMessage = try c.decodeIfPresent(String.self, forKey: .lastMessage)
        outcome = try c.decodeIfPresent(String.self, forKey: .outcome)
        workspace = try c.decodeIfPresent(Int.self, forKey: .workspace) ?? 1
        imported = try? c.decodeIfPresent(ImportedFrom.self, forKey: .imported)
    }
}

/// An imported session's life outside ttyl.
public struct ImportedFrom: Codable, Equatable, Sendable {
    /// The agent it ran on.
    public var agent: String
    /// The folder it ran in, where it resumes.
    public var folder: String
    /// Its last turn there, Unix ms.
    public var lastActive: Int64
    /// The folder no longer exists.
    public var gone: Bool

    public init(agent: String, folder: String, lastActive: Int64, gone: Bool = false) {
        self.agent = agent; self.folder = folder; self.lastActive = lastActive; self.gone = gone
    }
}

/// One step of a run: a mate handing work to another.
public struct HandoffView: Codable, Equatable, Sendable, Identifiable {
    public var id: String
    public var run: String
    public var fromId: String
    public var fromLabel: String
    public var toId: String
    public var toLabel: String
    public var task: String
    public var createdAt: Int64

    public init(id: String, run: String, fromId: String, fromLabel: String, toId: String,
                toLabel: String, task: String, createdAt: Int64) {
        self.id = id; self.run = run; self.fromId = fromId; self.fromLabel = fromLabel
        self.toId = toId; self.toLabel = toLabel; self.task = task; self.createdAt = createdAt
    }
}

/// One chain of handoffs (`GET /v1/runs`).
public struct RunView: Codable, Equatable, Sendable, Identifiable {
    public var id: String
    public var startedAt: Int64
    public var updatedAt: Int64
    public var steps: [HandoffView]
    /// Its last merge card merged: nothing left to move.
    public var shipped: Bool
    /// The session its latest handoff landed in: the step a reassign moves.
    public var active: SessionView?

    enum CodingKeys: String, CodingKey { case id, startedAt, updatedAt, steps, merges, active }
    private struct Merge: Codable { var state: String }

    public init(id: String, startedAt: Int64, updatedAt: Int64, steps: [HandoffView],
                shipped: Bool = false, active: SessionView? = nil) {
        self.id = id; self.startedAt = startedAt; self.updatedAt = updatedAt; self.steps = steps
        self.shipped = shipped; self.active = active
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        startedAt = try c.decodeIfPresent(Int64.self, forKey: .startedAt) ?? 0
        updatedAt = try c.decodeIfPresent(Int64.self, forKey: .updatedAt) ?? 0
        steps = (try? c.decodeIfPresent([HandoffView].self, forKey: .steps)) ?? []
        let merges = (try? c.decodeIfPresent([Merge].self, forKey: .merges)) ?? []
        shipped = merges.last?.state == "merged"
        active = try? c.decodeIfPresent(SessionView.self, forKey: .active)
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(id, forKey: .id)
        try c.encode(startedAt, forKey: .startedAt)
        try c.encode(updatedAt, forKey: .updatedAt)
        try c.encode(steps, forKey: .steps)
        try c.encode(shipped ? [Merge(state: "merged")] : [], forKey: .merges)
        try c.encodeIfPresent(active, forKey: .active)
    }

    /// Its headline: the first task handed over, first line.
    public var title: String { steps.first?.task.split(separator: "\n").first.map(String.init) ?? "" }

    /// Whether mate `id` handed or took a step of it, or holds its current one.
    public func involves(_ mateId: String) -> Bool {
        active?.mateId == mateId || steps.contains { $0.fromId == mateId || $0.toId == mateId }
    }
}

public enum MergeState: String, Codable, Sendable {
    case open, merging, merged, declined

    public init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = MergeState(rawValue: raw) ?? .open
    }
}

/// How GitHub merges a pull request. A merge commit unless the owner picks another.
public enum MergeMethod: String, Codable, Sendable {
    case merge, squash, rebase
}

/// Which of a set's pull requests to merge, when not all are green.
public enum MergeScope: String, Codable, Sendable {
    case all, green, wait
}

public enum MergeAction: String, Codable, Sendable {
    case merge, decline
}

/// One pull request of a merge card's set.
public struct SetPr: Codable, Equatable, Sendable, Identifiable {
    public var repo: String
    public var number: Int
    public var url: String
    public var title: String?
    public var state: PrState
    /// No failing or running checks and no conflicts; `nil` until looked at.
    public var green: Bool?
    public var id: String { "\(repo)#\(number)" }

    public init(repo: String, number: Int, url: String, title: String? = nil, state: PrState, green: Bool? = nil) {
        self.repo = repo; self.number = number; self.url = url; self.title = title
        self.state = state; self.green = green
    }
}

/// A mate asking the owner to merge a pull request.
public struct MergeView: Codable, Equatable, Sendable, Identifiable {
    public var id: String
    public var mateId: String
    public var run: String?
    /// `owner/name`.
    public var repo: String
    public var number: Int
    public var url: String
    public var summary: String
    public var state: MergeState
    /// Why the last merge failed, the decline note, or the merge commit.
    public var note: String?
    public var createdAt: Int64
    public var resolvedAt: Int64?
    /// Every pull request the mate opened from the same branch across its
    /// repositories, this one included, in merge order. Empty when alone.
    public var set: [SetPr]
    /// The owner chose to wait until every one is green.
    public var waiting: Bool

    enum CodingKeys: String, CodingKey {
        case id, mateId, run, repo, number, url, summary, state, note, createdAt, resolvedAt, set, waiting
    }

    public init(id: String, mateId: String, run: String? = nil, repo: String, number: Int, url: String,
                summary: String, state: MergeState, note: String? = nil, createdAt: Int64,
                resolvedAt: Int64? = nil, set: [SetPr] = [], waiting: Bool = false) {
        self.id = id; self.mateId = mateId; self.run = run; self.repo = repo; self.number = number
        self.url = url; self.summary = summary; self.state = state; self.note = note
        self.createdAt = createdAt; self.resolvedAt = resolvedAt; self.set = set; self.waiting = waiting
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        mateId = try c.decode(String.self, forKey: .mateId)
        run = try c.decodeIfPresent(String.self, forKey: .run)
        repo = try c.decode(String.self, forKey: .repo)
        number = try c.decode(Int.self, forKey: .number)
        url = try c.decode(String.self, forKey: .url)
        summary = try c.decode(String.self, forKey: .summary)
        state = try c.decode(MergeState.self, forKey: .state)
        note = try c.decodeIfPresent(String.self, forKey: .note)
        createdAt = try c.decode(Int64.self, forKey: .createdAt)
        resolvedAt = try c.decodeIfPresent(Int64.self, forKey: .resolvedAt)
        set = (try? c.decodeIfPresent([SetPr].self, forKey: .set)) ?? []
        waiting = (try? c.decodeIfPresent(Bool.self, forKey: .waiting)) ?? false
    }

    /// Lone pull request: just this repo and number.
    public var pr: String { "\(repo)#\(number)" }
}

/// `POST /v1/merges/:id`.
public struct AnswerMerge: Encodable, Equatable, Sendable {
    public var action: MergeAction
    /// Passed on to the mate when declining.
    public var note: String?
    /// For a card with a set. Left out, every open one merges when all are
    /// green, and the answer is refused when only some are.
    public var scope: MergeScope?
    /// A merge commit when left out.
    public var method: MergeMethod?

    public init(action: MergeAction, note: String? = nil, scope: MergeScope? = nil, method: MergeMethod? = nil) {
        self.action = action; self.note = note; self.scope = scope; self.method = method
    }
}

/// `PATCH /v1/mates/:id`, only the fields the phone changes.
public struct PatchMate: Encodable, Equatable, Sendable {
    public var read: Bool?
    public var workspace: Int?
    public var later: LaterChoice?
    /// `""` goes back to the profile's model. An idle mate restarts on it.
    public var model: String?
    /// `""` goes back to the model's own. From the next turn.
    public var effort: String?
    public var permissionMode: PermissionMode?

    public init(read: Bool? = nil, workspace: Int? = nil, later: LaterChoice? = nil,
                model: String? = nil, effort: String? = nil, permissionMode: PermissionMode? = nil) {
        self.read = read; self.workspace = workspace; self.later = later
        self.model = model; self.effort = effort; self.permissionMode = permissionMode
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
