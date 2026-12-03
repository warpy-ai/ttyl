import Foundation

/// The `hello` frame: where ttyld's event numbering stands.
public struct Hello: Codable, Equatable, Sendable {
    public var protocolVersion: Int
    public var epoch: String
    public var seq: UInt64
    public var caps: [String]
    public var host: String

    enum CodingKeys: String, CodingKey {
        case protocolVersion = "protocol"
        case epoch, seq, caps, host
    }

    public init(protocolVersion: Int, epoch: String, seq: UInt64, caps: [String], host: String) {
        self.protocolVersion = protocolVersion; self.epoch = epoch; self.seq = seq
        self.caps = caps; self.host = host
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
    case usage(Usage)
    case messageDeleted(id: String, mateId: String)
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
        case type, seq, mates, approvals, mate, id, mateId, message, approval
        case usage, workspace, n, alert, artifact, comment, route, session, appearance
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
        case "usage":
            event = .usage(try c.decode(Usage.self, forKey: .usage))
        case "message_deleted":
            event = .messageDeleted(
                id: try c.decode(String.self, forKey: .id),
                mateId: try c.decodeIfPresent(String.self, forKey: .mateId) ?? "")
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
        default:
            event = .other(type)
        }
    }

    /// Decodes one text frame; `nil` for a frame that isn't an event.
    public static func parse(_ text: String) -> StreamFrame? {
        guard let data = text.data(using: .utf8) else { return nil }
        return try? Wire.decoder().decode(StreamFrame.self, from: data)
    }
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
