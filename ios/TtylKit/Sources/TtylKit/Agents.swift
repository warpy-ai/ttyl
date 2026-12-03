import Foundation

// The coding agents a mate can start on and their models, as the Mac's
// ttyld lists them (`GET /v1/agents`, crates/ttyld/src/agents.rs). A mate's
// model names its agent: `opus` is Claude, `codex` is Codex on its default
// model, `codex/gpt-5.5` is Codex on that model.

/// A model an agent offers.
public struct ModelView: Codable, Hashable, Sendable {
    /// What a new mate's `model` is set to; `nil` is Claude on the profile's model.
    public var id: String?
    public var label: String
    public var hint: String

    public init(id: String?, label: String, hint: String = "") {
        self.id = id; self.label = label; self.hint = hint
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decodeIfPresent(String.self, forKey: .id)
        label = try c.decodeIfPresent(String.self, forKey: .label) ?? id ?? ""
        hint = try c.decodeIfPresent(String.self, forKey: .hint) ?? ""
    }
}

/// A coding agent, whether the Mac has it, and its models, its own default first.
public struct AgentView: Codable, Hashable, Sendable, Identifiable {
    public var id: String
    public var label: String
    public var maker: String
    public var installed: Bool
    /// Whether a mate's effort setting reaches it.
    public var effort: Bool
    public var models: [ModelView]

    public init(id: String, label: String, maker: String, installed: Bool, effort: Bool = false, models: [ModelView]) {
        self.id = id; self.label = label; self.maker = maker
        self.installed = installed; self.effort = effort; self.models = models
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        label = try c.decodeIfPresent(String.self, forKey: .label) ?? id
        maker = try c.decodeIfPresent(String.self, forKey: .maker) ?? ""
        installed = try c.decodeIfPresent(Bool.self, forKey: .installed) ?? false
        effort = try c.decodeIfPresent(Bool.self, forKey: .effort) ?? false
        // An older ttyld says no models: the agent's own default stands in.
        let models = try c.decodeIfPresent([ModelView].self, forKey: .models) ?? []
        self.models = models.isEmpty ? [ModelView(id: id == "claude" ? nil : id, label: label)] : models
    }

    /// What a new mate starts on until ttyld answers: Claude on the profile's model.
    public static let fallback = [
        AgentView(id: "claude", label: "Claude Code", maker: "Anthropic", installed: true, effort: true,
                  models: [ModelView(id: nil, label: "Default", hint: "the profile's model")]),
    ]
}

public extension Array where Element == AgentView {
    /// What a new mate can start on: the agents this Mac has, Claude always.
    var offered: [AgentView] { filter { $0.installed || $0.id == "claude" } }

    /// The agent a model runs on; Claude when it names none.
    func agent(of model: String?) -> AgentView? {
        let m = model ?? ""
        let head = m.split(separator: "/", maxSplits: 1, omittingEmptySubsequences: false).first.map(String.init) ?? ""
        let other = head != "claude" && first { $0.id == head } != nil
        return first { $0.id == (other ? head : "claude") }
    }

    /// An agent's name by its id (`Codex`); one this Mac doesn't list keeps its id.
    func label(of id: String) -> String { first { $0.id == id }?.label ?? id }

    /// A model's short name, for a chip: `Claude` (the profile's model),
    /// `Opus 5.5`, `Codex` (its default), `GPT-5.5`.
    func title(of model: String?) -> String {
        guard let model else { return "Claude" }
        let agent = agent(of: model)
        if let known = agent?.models.first(where: { $0.id == model }) { return known.label }
        guard agent?.id != "claude", let slash = model.firstIndex(of: "/") else { return model }
        return String(model[model.index(after: slash)...])
    }
}

public extension Client {
    /// The agents a new mate can start on and their models.
    func agents() async throws -> [AgentView] { try await get("/v1/agents") }
}
