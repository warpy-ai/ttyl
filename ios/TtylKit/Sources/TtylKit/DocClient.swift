import Foundation

// Your edits and comments on a mate's doc, over ttyld's routes
// (docs/ARTIFACTS-PHASE-3.md, C6), which a paired phone may call.

/// `POST /v1/artifacts/{id}/edit`.
public struct EditArtifact: Codable, Equatable, Sendable {
    public var base: Int
    public var text: String

    public init(base: Int, text: String) { self.base = base; self.text = text }
}

/// `POST /v1/artifacts/{id}/comments`.
public struct AddComment: Codable, Equatable, Sendable {
    public var version: Int
    public var line: Int
    public var body: String

    public init(version: Int, line: Int, body: String) {
        self.version = version; self.line = line; self.body = body
    }
}

extension Client {
    /// Your text as the next version of a doc, edited from version `base`.
    /// ttyld answers 409 when `base` isn't the latest any more, and wakes
    /// the mate with your change. Answers with the artifact after.
    public func edit(_ id: String, base: Int, text: String) async throws -> ArtifactView {
        let body = try Wire.encoder().encode(EditArtifact(base: base, text: text))
        return try Wire.decoder().decode(ArtifactView.self, from: try await raw("POST", "/v1/artifacts/\(id)/edit", body: body))
    }

    /// A doc's comments, oldest first.
    public func comments(_ id: String) async throws -> [ArtifactComment] {
        try await get("/v1/artifacts/\(id)/comments")
    }

    /// Your comment on line `line` of version `version`. The mate hears of
    /// it with any others made within 30 seconds.
    public func comment(_ id: String, version: Int, line: Int, body: String) async throws -> ArtifactComment {
        let req = try Wire.encoder().encode(AddComment(version: version, line: line, body: body))
        return try Wire.decoder().decode(ArtifactComment.self, from: try await raw("POST", "/v1/artifacts/\(id)/comments", body: req))
    }
}
