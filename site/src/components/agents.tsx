// The coding agents a mate can run on, in the order the site lists them
// (README.md, "Supported agents"): how to sign in once (`login`, then the
// agent's own `then` command), and the route ttyl drives it through.
export const AGENTS = [
  { id: 'claude', name: 'Claude Code', maker: 'Anthropic', login: 'claude auth login', via: 'Agent SDK' },
  { id: 'codex', name: 'Codex', maker: 'OpenAI', login: 'codex login', via: 'app-server' },
  { id: 'antigravity', name: 'Antigravity', maker: 'Google', login: 'agy acp --login', via: 'ACP' },
  { id: 'gemini', name: 'Gemini CLI', maker: 'Google', login: 'gemini', via: 'ACP' },
  { id: 'cursor', name: 'Cursor', maker: 'Anysphere', login: 'cursor-agent login', via: 'ACP' },
  { id: 'opencode', name: 'OpenCode', maker: 'SST', login: 'opencode auth login', via: 'ACP' },
  { id: 'copilot', name: 'GitHub Copilot', maker: 'GitHub', login: 'copilot', then: '/login', via: 'ACP' },
  { id: 'goose', name: 'Goose', maker: 'Block', login: 'goose configure', via: 'ACP' },
  { id: 'qwen', name: 'Qwen Code', maker: 'Alibaba', login: 'qwen', via: 'ACP' },
  { id: 'kimi', name: 'Kimi Code', maker: 'Moonshot AI', login: 'kimi', then: '/login', via: 'ACP' },
] as const
