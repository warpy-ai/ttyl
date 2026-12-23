// How the worker starts each coding agent a mate can run on. A mate's model
// says which: `opus` is Claude, `codex` is Codex on its default model,
// `codex/gpt-5.5` is Codex on that model, `antigravity` is Google's Antigravity CLI.
// The models each offers are ttyld's (crates/ttyld/src/agents.rs, served at
// GET /v1/agents); keep the ids and commands in step with it.

export type AgentProtocol = 'claude' | 'codex' | 'acp'

export interface AgentSpec {
  id: string
  /** The name people know it by. */
  label: string
  /** Its maker, for the icon and the menu. */
  maker: string
  protocol: AgentProtocol
  /** The program, found on PATH or in the usual install folders. */
  command: string
  /** Arguments that start its protocol server on stdio. */
  args: string[]
  /** How the owner signs in, said when a mate can't start. */
  login: string
}

export const AGENTS: AgentSpec[] = [
  { id: 'claude', label: 'Claude Code', maker: 'Anthropic', protocol: 'claude', command: 'claude', args: [], login: 'claude auth login' },
  // Codex's own app server, the protocol its IDE extension uses.
  { id: 'codex', label: 'Codex', maker: 'OpenAI', protocol: 'codex', command: 'codex', args: ['app-server'], login: 'codex login' },
  // The rest speak the Agent Client Protocol (agentclientprotocol.com).
  // Google's own ACP server; its docs say any ACP client may launch it.
  { id: 'antigravity', label: 'Antigravity', maker: 'Google', protocol: 'acp', command: 'agy', args: ['acp'], login: 'agy acp --login' },
  { id: 'gemini', label: 'Gemini CLI', maker: 'Google', protocol: 'acp', command: 'gemini', args: ['--experimental-acp'], login: 'gemini (then pick a sign-in)' },
  { id: 'opencode', label: 'OpenCode', maker: 'SST', protocol: 'acp', command: 'opencode', args: ['acp'], login: 'opencode auth login' },
  { id: 'cursor', label: 'Cursor', maker: 'Anysphere', protocol: 'acp', command: 'cursor-agent', args: ['acp'], login: 'cursor-agent login' },
  { id: 'copilot', label: 'GitHub Copilot', maker: 'GitHub', protocol: 'acp', command: 'copilot', args: ['--acp'], login: 'copilot (then /login)' },
  { id: 'goose', label: 'Goose', maker: 'Block', protocol: 'acp', command: 'goose', args: ['acp'], login: 'goose configure' },
  { id: 'qwen', label: 'Qwen Code', maker: 'Alibaba', protocol: 'acp', command: 'qwen', args: ['--acp'], login: 'qwen (then pick a sign-in)' },
  { id: 'kimi', label: 'Kimi Code', maker: 'Moonshot AI', protocol: 'acp', command: 'kimi', args: ['acp'], login: 'kimi (then /login)' },
]

export const agentById = (id: string): AgentSpec | undefined => AGENTS.find((a) => a.id === id)

/** Which agent a mate's model runs on, and the model to ask that agent for. */
export function parseModel(model: string | undefined | null): { agent: AgentSpec; model?: string } {
  const claude = AGENTS[0]
  const m = (model ?? '').trim()
  if (!m) return { agent: claude }
  const slash = m.indexOf('/')
  const head = slash >= 0 ? m.slice(0, slash) : m
  const agent = agentById(head)
  if (!agent) return { agent: claude, model: m }
  const rest = slash >= 0 ? m.slice(slash + 1) : ''
  return rest ? { agent, model: rest } : { agent }
}

/**
 * Folders apps install command-line tools into, beyond PATH. Linux adds
 * mise's shims: Omarchy installs Node, and npm's agents, through mise.
 * Keep in step with crates/ttyl-setup/src/lib.rs and crates/ttyld/src/agents.rs.
 */
export function searchDirs(home: string, platform: string = process.platform): string[] {
  return [
    `${home}/.local/bin`,
    '/opt/homebrew/bin',
    '/usr/local/bin',
    `${home}/.bun/bin`,
    `${home}/.npm-global/bin`,
    `${home}/.opencode/bin`,
    `${home}/.cargo/bin`,
    ...(platform === 'linux' ? [`${home}/.local/share/mise/shims`] : []),
  ]
}


/** A provider reported an explicit model-specific rejection. */
export class ModelAccessDenied extends Error {}

/** The agent says nobody is signed in to it. */
export class SignedOut extends Error {}

/** Generic permission, auth, quota and invalid-parameter errors are inconclusive. */
export function modelAccessDenied(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return false
  const code = (value as Record<string, unknown>).code
  return code === 'model_not_found' || code === 'model_access_denied' || code === 'model_not_supported'
}
