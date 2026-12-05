import Foundation

// What the mate screen's input bar needs besides text, as the Mac's bar has
// it (app/src/views/Bar.tsx): files and photos uploaded to the Mac, and
// Claude Code's own slash commands (app/src/lib/commands-claude.ts).

/// The largest file the Mac takes as an upload (`MAX_UPLOAD_BYTES` in ttyld).
public let maxUploadBytes = 25 * 1024 * 1024

public extension Client {
    /// Saves a file on the Mac for the next message; answers with its path there.
    func upload(name: String, data: Data) async throws -> Attachment {
        let body = try JSONSerialization.data(withJSONObject: ["name": name, "data_b64": data.base64EncodedString()])
        let out = try await raw("POST", "/v1/uploads", body: body, timeout: 120)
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
}
