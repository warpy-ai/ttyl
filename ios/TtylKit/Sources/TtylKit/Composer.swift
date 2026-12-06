import Foundation

// What the mate screen's input bar needs besides text, as the Mac's bar has
// it (app/src/views/Bar.tsx): files and photos uploaded to the Mac, and
// Claude Code's own slash commands (app/src/lib/commands-claude.ts).

/// The largest file the Mac takes as an upload (`MAX_UPLOAD_BYTES` in ttyld).
public let maxUploadBytes = 25 * 1024 * 1024

public extension Client {
    /// Saves a file on the Mac for the next message; answers with its path there.
    func upload(name: String, data: Data, idempotencyKey: String = UUID().uuidString) async throws -> Attachment {
        let body = try JSONSerialization.data(withJSONObject: [
            "name": name,
            "data_b64": data.base64EncodedString(),
            "idempotency_key": idempotencyKey,
        ])
        let out = try await raw("POST", "/v1/uploads", body: body, timeout: 120, retry: true)
        return try Wire.decoder().decode(Attachment.self, from: out)
    }
}

public enum SlashCommands {
    /// The well-known ones, first and in this order.
    public static let known = ["goal", "compact", "context", "btw", "cost", "usage", "review",
                               "security-review", "pr-comments", "init", "todos"]

    /// Shown before the session has reported its own list.
    public static let fallback = ["compact", "context", "goal"]

    /// Interactive terminal screens, sign-in, and ones ttyl does its own way.
    static let hidden: Set<String> = [
        "model", "exit", "quit", "login", "logout", "config", "settings", "vim", "terminal-setup", "ide", "resume",
        "status", "doctor", "help", "theme", "permissions", "agents", "mcp", "hooks", "memory", "bug", "feedback",
        "release-notes", "upgrade", "add-dir", "export", "privacy-settings", "statusline", "output-style", "plugin",
        "rewind", "install-github-app", "migrate-installer", "stop", "workspace", "rename", "clear",
    ]

    /// The commands to offer for a mate: what its session reported (or the
    /// fallback), without plugin ones or hidden ones, known ones first.
    public static func offered(_ reported: [String]) -> [String] {
        let names = Set(reported.isEmpty ? fallback : reported).filter { !$0.contains(":") && !hidden.contains($0) }
        func rank(_ n: String) -> Int { known.firstIndex(of: n) ?? known.count }
        return names.sorted { (rank($0), $0) < (rank($1), $1) }
    }

    /// What a new Claude Code mate can take as its first message. Before a
    /// session lists its own commands it runs only Claude Code's built-in
    /// ones (`BUILTIN_COMMANDS` in channel/src/sdk.ts); of those, these
    /// start work instead of acting on a conversation it doesn't have yet.
    public static let firstMessage = ["goal", "review", "security-review", "init"]

    /// The command being typed: `/go` is `go`, a lone `/` is empty, and a
    /// draft that isn't a bare command is `nil`.
    public static func typed(_ draft: String) -> String? {
        guard draft.hasPrefix("/"), !draft.contains(where: \.isWhitespace) else { return nil }
        return String(draft.dropFirst())
    }

    /// The draft with `/name` at its head: it takes the place of a command
    /// already there and keeps the rest (`/review 12` → `/goal 12`).
    public static func insert(_ name: String, into draft: String) -> String {
        let trimmed = draft.drop(while: \.isWhitespace)
        let rest = trimmed.hasPrefix("/")
            ? trimmed.drop { !$0.isWhitespace }.drop(while: \.isWhitespace)
            : trimmed
        return "/\(name) " + rest
    }
}
