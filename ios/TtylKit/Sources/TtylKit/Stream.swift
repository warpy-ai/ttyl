import Foundation

/// Whether this phone app and the Mac's `ttyld` speak compatible API versions.
public enum VersionCompatibility: Equatable, Sendable {
    case ok
    /// The Mac's `ttyld` is older than what this app needs.
    case updateMac
    /// This phone app is older than what the Mac's `ttyld` requires.
    case updateApp
}

/// The `hello` frame: where ttyld's event numbering and API version stand.
public struct Hello: Codable, Equatable, Sendable {
    public static let supportedProtocol = 2
    public static let clientApiLevel = 5
    public static let minServerApiLevel = 1

    public var protocolVersion: Int
    public var epoch: String
    public var seq: UInt64
    public var caps: [String]
    public var host: String
    /// What the Mac's `ttyld` API offers (`API_LEVEL`). `nil` on older Macs.
    public var apiLevel: Int?
    /// The lowest client API level the Mac still supports (`MIN_CLIENT_LEVEL`). `nil` on older Macs.
    public var minClientLevel: Int?

    enum CodingKeys: String, CodingKey {
        case protocolVersion = "protocol"
        case epoch, seq, caps, host, apiLevel, minClientLevel
    }

    public init(protocolVersion: Int, epoch: String, seq: UInt64, caps: [String], host: String,
                apiLevel: Int? = nil, minClientLevel: Int? = nil) {
        self.protocolVersion = protocolVersion; self.epoch = epoch; self.seq = seq
        self.caps = caps; self.host = host
        self.apiLevel = apiLevel; self.minClientLevel = minClientLevel
    }

    /// Checks whether this phone and the Mac speak compatible protocol and API levels.
    public func compatibility(
        clientProtocol: Int = Hello.supportedProtocol,
        clientApiLevel: Int = Hello.clientApiLevel,
        minServerApiLevel: Int = Hello.minServerApiLevel
    ) -> VersionCompatibility {
        if protocolVersion < clientProtocol { return .updateMac }
        if protocolVersion > clientProtocol { return .updateApp }
        if let minClient = minClientLevel, clientApiLevel < minClient { return .updateApp }
        if let serverApi = apiLevel, serverApi < minServerApiLevel { return .updateMac }
        return .ok
    }
}

/// One event on `/v1/stream`. Kinds the phone doesn't use decode as
/// `.other` so a newer Mac never breaks the stream.
public enum StreamEvent: Equatable, Sendable {
    case hello(Hello)
    case snapshot(mates: [Mate], approvals: [Approval])
    case mate(Mate)
    case mateClosed(id: String)
    case message(Message)
    /// An artifact got a new version or a new title.
    case artifact(ArtifactView)
    /// A comment on a doc was added, sent to the mate, or answered.
    case artifactComment(ArtifactComment)
    case approval(Approval)
    case approvalResolved(id: String, mateId: String)
    /// A mate asked to merge a pull request, or its card's state moved on.
    case merge(MergeView)
    case usage(Usage)
    case messageDeleted(id: String, mateId: String)
    /// A reply was rated, or its rating cleared (`nil`), on any device.
    case messageRated(id: String, mateId: String, rating: Rating?)
    case workspace(Workspace)
    case workspaceRemoved(n: Int)
    case alert(Alert)
    /// A mate's turn moved on: new steps, the draft, or its end.
    case turn(TurnUpdate)
    /// Where a message with no target went, or what you did with it since.
    case route(RouteView)
    /// A session started, or its title, state, mate or project changed.
    case session(SessionView)
    /// The owner picked another look on the Mac.
    case appearance(Appearance)
    /// A Captain chat line is new, or a task line's state changed.
    case captain(workspace: Int, line: CaptainLine)
    /// Someone asks someone something, or got the answer.
    case talking(LiveTalk)
    case other(String)
}

/// A stream event and its number (none for `hello` and the snapshot).
public struct StreamFrame: Equatable, Sendable {
    public var seq: UInt64?
    public var event: StreamEvent

    public init(seq: UInt64?, event: StreamEvent) {
        self.seq = seq; self.event = event
    }
}

extension StreamFrame: Decodable {
    enum Key: String, CodingKey {
        case type, seq, mates, approvals, mate, id, mateId, message, approval, merge
        case usage, workspace, n, alert, artifact, comment, route, session, appearance, rating, talk
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: Key.self)
        seq = try c.decodeIfPresent(UInt64.self, forKey: .seq)
        let type = try c.decode(String.self, forKey: .type)
        switch type {
        case "hello":
            event = .hello(try Hello(from: decoder))
        case "snapshot":
            event = .snapshot(
                mates: try c.decodeIfPresent([Mate].self, forKey: .mates) ?? [],
                approvals: try c.decodeIfPresent([Approval].self, forKey: .approvals) ?? [])
        case "mate":
            event = .mate(try c.decode(Mate.self, forKey: .mate))
        case "mate_closed":
            event = .mateClosed(id: try c.decode(String.self, forKey: .id))
        case "message":
            event = .message(try c.decode(Message.self, forKey: .message))
        case "artifact":
            event = .artifact(try c.decode(ArtifactView.self, forKey: .artifact))
        case "artifact_comment":
            event = .artifactComment(try c.decode(ArtifactComment.self, forKey: .comment))
        case "approval":
            event = .approval(try c.decode(Approval.self, forKey: .approval))
        case "approval_resolved":
            event = .approvalResolved(
                id: try c.decode(String.self, forKey: .id),
                mateId: try c.decodeIfPresent(String.self, forKey: .mateId) ?? "")
        case "merge":
            event = .merge(try c.decode(MergeView.self, forKey: .merge))
        case "usage":
            event = .usage(try c.decode(Usage.self, forKey: .usage))
        case "message_deleted":
            event = .messageDeleted(
                id: try c.decode(String.self, forKey: .id),
                mateId: try c.decodeIfPresent(String.self, forKey: .mateId) ?? "")
        case "message_rated":
            event = .messageRated(
                id: try c.decode(String.self, forKey: .id),
                mateId: try c.decodeIfPresent(String.self, forKey: .mateId) ?? "",
                rating: try? c.decodeIfPresent(Rating.self, forKey: .rating))
        case "workspace":
            event = .workspace(try c.decode(Workspace.self, forKey: .workspace))
        case "workspace_removed":
            event = .workspaceRemoved(n: try c.decode(Int.self, forKey: .n))
        case "alert":
            event = .alert(try c.decode(Alert.self, forKey: .alert))
        case "turn":
            event = .turn(try TurnUpdate(from: decoder))
        case "route":
            event = .route(try c.decode(RouteView.self, forKey: .route))
        case "session":
            event = .session(try c.decode(SessionView.self, forKey: .session))
        case "appearance":
            event = .appearance(try c.decode(Appearance.self, forKey: .appearance))
        case "router_chat":
            event = .captain(workspace: try c.decode(Int.self, forKey: .workspace),
                             line: try c.decode(CaptainLine.self, forKey: .message))
        case "talking":
            event = .talking(try c.decode(LiveTalk.self, forKey: .talk))
        default:
            event = .other(type)
        }
    }

    /// Decodes one text frame; `nil` for a frame that isn't an event.
    public static func parse(_ text: String) -> StreamFrame? {
        guard let data = text.data(using: .utf8) else { return nil }
        return try? decoder.decode(StreamFrame.self, from: data)
    }

    /// One for every frame: they come many times a second.
    private static let decoder = Wire.decoder()
}

/// Where to pick the stream up after a reconnect.
public struct Resume: Equatable, Sendable {
    public var epoch: String
    public var since: UInt64

    public init(epoch: String, since: UInt64) {
        self.epoch = epoch; self.since = since
    }

    public var query: [URLQueryItem] {
        [URLQueryItem(name: "epoch", value: epoch), URLQueryItem(name: "since", value: String(since))]
    }
}
