// ttyl-sdk with TTYL_ASK=1: a quick call (docs/PROJECTS-PHASE-4.md, 4.2).
// ttyld asks one mate's agent one question, outside the mate's worker, and
// gets text back. It writes {prompt, system, model} on stdin, the model in a
// mate's terms (src/agents.ts), and reads {text} from stdout. A failure
// exits 1 with the reason as the last line on stderr. The agent gets no
// tools, no MCP servers, no memory and no saved session where it allows it:
// - Claude: the Agent SDK's query, one turn, in the profile's auth mode.
// - Codex: an ephemeral app-server thread, read-only, approvals never.
// - ACP: a session of its own, permissions denied, closed when it can be.
// TTYL_PROFILE_DIR is the mate's profile, TTYL_SDK_HOME a folder for an
// API-key profile's Claude Code config, TTYL_CLAUDE the owner's `claude`.
// The working directory is ttyld's quick folder.

import type { Options, SDKMessage } from '@anthropic-ai/claude-agent-sdk'
import { askAcp } from './acp.ts'
import { agentEnv, findCommand, VERSION } from './agent-env.ts'
import { parseModel, type AgentSpec } from './agents.ts'
import { askCodex } from './codex.ts'
import { Rpc, processTransport } from './rpc.ts'
import { hasBundledCli, readApiKey, readProfileConfig, sdkEnv, type Auth, type KeyLookup } from './sdk.ts'

/** One question, as each agent's asker takes it. */
export interface QuickAsk {
  prompt: string
  /** Who the agent is and how it answers. */
  system: string
  /** The model on the agent; its own default when absent. */
  model?: string
}

/** What ttyld writes on stdin. */
export interface AskRequest {
  prompt: string
  system: string
  /** In a mate's terms (`haiku`, `codex/gpt-5.5`); Claude on the profile's model when null. */
  model: string | null
}

export function parseAsk(text: string): AskRequest {
  const v = JSON.parse(text)
  if (typeof v?.prompt !== 'string' || !v.prompt.trim()) throw new Error('the question has no prompt')
  return {
    prompt: v.prompt,
    system: typeof v.system === 'string' ? v.system : '',
    model: typeof v.model === 'string' && v.model ? v.model : null,
  }
}

/** The bit of the Agent SDK a quick call uses; a fake in tests. */
export interface ClaudeQuery {
  query(params: { prompt: string; options: Options }): AsyncIterable<SDKMessage>
}

export interface ClaudeAskOptions {
  cwd: string
  profileDir: string
  /** An API-key profile's Claude Code config goes in here. */
  home: string
  /** The owner's installed `claude`. */
  claudePath?: string
  baseEnv: Record<string, string | undefined>
  /** Read for an API-key profile; its `.env` when absent. */
  apiKey?: () => KeyLookup
  log(m: string): void
}

/** The profile's auth (rule 3): the owner's plan login, or its Console key and nothing else. */
function profileAuth(o: ClaudeAskOptions): Auth {
  if (readProfileConfig(o.profileDir).mode === 'subscription') return { kind: 'plan' }
  const k = (o.apiKey ?? (() => readApiKey(o.profileDir)))()
  if (!k.ok) throw new Error(`this profile runs in API-key mode and has no key yet: ${k.why}`)
  return { kind: 'key', key: k.key }
}

/** One turn on Claude Code with no tools, no settings and nothing saved. */
export async function askClaude(sdk: ClaudeQuery, q: QuickAsk, o: ClaudeAskOptions): Promise<string> {
  const auth = profileAuth(o)
  const model = q.model ?? readProfileConfig(o.profileDir).model
  const options: Options = {
    cwd: o.cwd,
    systemPrompt: q.system,
    tools: [],
    mcpServers: {},
    strictMcpConfig: true,
    settingSources: [],
    persistSession: false,
    maxTurns: 1,
    permissionMode: 'dontAsk',
    thinking: { type: 'disabled' },
    // No CLAUDE.md, skills, plugins, hooks or agents either.
    extraArgs: { 'safe-mode': null },
    env: sdkEnv(o.baseEnv, auth, o.home),
    ...(o.claudePath && (auth.kind === 'plan' || !hasBundledCli()) ? { pathToClaudeCodeExecutable: o.claudePath } : {}),
    ...(model ? { model } : {}),
    stderr: (d) => o.log(d.trimEnd()),
  }
  for await (const m of sdk.query({ prompt: q.prompt, options })) {
    if (m.type === 'assistant') {
      for (const b of m.message.content) if (b.type === 'tool_use') o.log(`tool call: ${b.name}`)
    }
    if (m.type !== 'result') continue
    if (m.subtype !== 'success') throw new Error(m.errors?.join('; ') || m.subtype.replace(/_/g, ' '))
    if (m.is_error) throw new Error(m.result)
    const text = m.result.trim()
    if (!text) throw new Error('Claude answered with nothing')
    return text
  }
  throw new Error('Claude Code ended without an answer')
}

/** Starts Codex or an ACP agent, asks it, and stops it. */
export async function askAgent(agent: AgentSpec, q: QuickAsk, o: { cwd: string; env: Record<string, string | undefined>; log(m: string): void }): Promise<string> {
  const command = findCommand(agent.command, o.env)
  if (!command) throw new Error(`${agent.label} isn't installed: ttyl couldn't find \`${agent.command}\`.`)
  const transport = processTransport(command, agent.args, { cwd: o.cwd, env: agentEnv(o.env), log: o.log })
  const rpc = new Rpc(transport, { jsonrpc: agent.protocol === 'acp', log: o.log })
  const common = { ...q, cwd: o.cwd, version: VERSION, log: o.log }
  try {
    return agent.protocol === 'codex' ? await askCodex(rpc, common) : await askAcp(rpc, { ...common, agent })
  } finally {
    rpc.close()
  }
}

function need(env: Record<string, string | undefined>, name: string): string {
  const v = env[name]
  if (!v) throw new Error(`${name} is not set`)
  return v
}

/** Reads the question, asks the agent its model runs on, and prints the answer. Returns the exit code. */
export async function runAsk(input: string, env: Record<string, string | undefined>, sdk: ClaudeQuery, claudePath?: string): Promise<number> {
  const began = performance.now()
  const log = (m: string) => console.error(`ttyl-sdk ask +${Math.round(performance.now() - began)}ms: ${m}`)
  try {
    const req = parseAsk(input)
    const picked = parseModel(req.model)
    const q: QuickAsk = { prompt: req.prompt, system: req.system, ...(picked.model ? { model: picked.model } : {}) }
    const cwd = process.cwd()
    const text =
      picked.agent.protocol === 'claude'
        ? await askClaude(sdk, q, {
            cwd,
            profileDir: need(env, 'TTYL_PROFILE_DIR'),
            home: need(env, 'TTYL_SDK_HOME'),
            ...(claudePath ? { claudePath } : {}),
            baseEnv: env,
            log,
          })
        : await askAgent(picked.agent, q, { cwd, env, log })
    log(`${picked.agent.id} answered`)
    const line = `${JSON.stringify({ text })}\n`
    await new Promise<void>((resolve, reject) => process.stdout.write(line, (e) => (e ? reject(e) : resolve())))
    return 0
  } catch (e) {
    console.error(`ttyl-sdk ask: ${(e as Error).message}`)
    return 1
  }
}
