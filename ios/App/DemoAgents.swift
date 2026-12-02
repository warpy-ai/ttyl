#if DEBUG
import TtylKit

extension Demo {
    /// The demo Mac's agents: Claude Code, Codex, Gemini CLI and OpenCode
    /// installed, each with the models it reports the way ttyld lists them
    /// (crates/ttyld/src/agents.rs); the rest not on this Mac.
    static let agents: [AgentView] = [
        AgentView(id: "claude", label: "Claude Code", maker: "Anthropic", installed: true, effort: true, models: [
            ModelView(id: nil, label: "Default", hint: "the profile's model"),
            ModelView(id: "opus", label: "Opus 5.5", hint: "Best for everyday, complex tasks"),
            ModelView(id: "fable", label: "Fable 5.2", hint: "Most capable for your hardest and longest-running tasks"),
            ModelView(id: "sonnet", label: "Sonnet 5.5", hint: "Efficient for routine tasks"),
            ModelView(id: "haiku", label: "Haiku 5.5", hint: "Fastest for quick answers"),
        ]),
        AgentView(id: "codex", label: "Codex", maker: "OpenAI", installed: true, effort: true, models: [
            ModelView(id: "codex", label: "Codex", hint: "its default model"),
            ModelView(id: "codex/gpt-5.5", label: "GPT-5.5", hint: "Latest frontier agentic coding model"),
            ModelView(id: "codex/gpt-5.5-codex-mini", label: "GPT-5.5 Codex Mini", hint: "Cheaper, faster, less capable"),
        ]),
        AgentView(id: "antigravity", label: "Antigravity", maker: "Google", installed: false,
                  models: [ModelView(id: "antigravity", label: "Antigravity", hint: "its default model")]),
        AgentView(id: "gemini", label: "Gemini CLI", maker: "Google", installed: true, models: [
            ModelView(id: "gemini", label: "Gemini", hint: "its default model"),
            ModelView(id: "gemini/auto", label: "Auto", hint: "Let Gemini CLI decide the best model for the task"),
            ModelView(id: "gemini/gemini-2.5-pro", label: "gemini-2.5-pro"),
            ModelView(id: "gemini/gemini-3-flash-preview", label: "gemini-3-flash-preview"),
        ]),
        AgentView(id: "opencode", label: "OpenCode", maker: "SST", installed: true, models: [
            ModelView(id: "opencode", label: "OpenCode", hint: "its configured model"),
            ModelView(id: "opencode/opencode/big-pickle", label: "Big Pickle", hint: "opencode"),
            ModelView(id: "opencode/anthropic/claude-sonnet-5-5", label: "Claude Sonnet 5.5", hint: "anthropic"),
        ]),
        AgentView(id: "cursor", label: "Cursor", maker: "Anysphere", installed: false,
                  models: [ModelView(id: "cursor", label: "Cursor", hint: "its default model")]),
    ]
}
#endif
