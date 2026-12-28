// A mate on any agent that speaks the Agent Client Protocol, version 1
// (agentclientprotocol.com): Gemini CLI, OpenCode, Cursor, Copilot, Goose,
// Qwen Code, Kimi and others. Each signs in with its own login.

import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { acpTerminals } from './acp-terminal.ts'
import { ModelAccessDenied, modelAccessDenied, SignedOut, type AgentSpec } from './agents.ts'
import type { QuickAsk } from './ask.ts'
import type { BackgroundSink } from './background.ts'
import { chunkedDraft, planItems, type LiveSink, type ToolEnd } from './activity.ts'
import { acpToolLine, record } from './journal.ts'
import type { McpServer } from './mcp-config.ts'
import { memoryAccess, NO_MEMORY, realPath, type FileCall, type MemoryRoots } from './memory-access.ts'
import type { Behavior, PermissionMode, ToolKind } from './protocol.ts'
import { RpcError, type Rpc } from './rpc.ts'
import { acpSearchTracker } from './search.ts'
import { reachesOf } from './sdk.ts'
import { TOOLS } from './tools.ts'
import type { Ask, Backend, TurnInput, TurnResult, TurnUsage } from './turns.ts'

export interface AcpOptions {
  rpc: Rpc
  agent: AgentSpec
  ask(a: Ask): Promise<Behavior>
  /** The running turn, live in the mate's box. */
  live?: LiveSink
  cwd: string
  /** What the agent's terminals run with: the same env as the agent, none of ttyl's own. */
  env?: Record<string, string | undefined>
  /** Persona and rules, sent ahead of the first message of a session. */
  instructions: string
  /** The profile's MCP servers and ttyl's own (src/relay.ts). */
  mcpServers?: Record<string, McpServer>
  /** Keeps the session id, so a restart resumes it where the agent can. */
  home: string
  /** Hears each session id it starts or loads, for ttyld's ledger of ttyl's own. */
  nativeId?(id: string): void
  /** Hears the mode the agent really runs in, in ttyl's terms (see `appliedMode`). */
  modeApplied?(mode: PermissionMode | null): void
  /** Hears that the agent went away after its session was up (src/turns.ts). */
  gone?(): void
  version: string
  /** The memory folders it reads or writes without asking (memory-access.ts). */
  memory?: MemoryRoots
  /** The mate's model on this agent (`gemini/gemini-2.5-pro` gives `gemini-2.5-pro`); its own default when absent. */
  model?: string
  /** Hears of commands that outlive their turn, and of their end (src/background.ts). */
  background?: BackgroundSink
  log?(m: string): void
}

const IMAGE_TYPES: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' }
const MAX_IMAGE = 5 * 1024 * 1024

/** Modes that only read or answer: Cursor's "ask" is Q&A with no edits, not ttyl's ask-before-acting. */
const READ_ONLY = /plan|^ask$/i

/**
 * The agent's session mode closest to ttyl's permission mode, if it offers
 * one. `started` is the mode the session came up in: the agent's usual
 * working mode (Cursor's "agent", OpenCode's "build") unless it is a
 * read-only one, so leaving plan always lands somewhere that can edit.
 */
export function pickMode(mode: PermissionMode, available: { id: string; name?: string }[], started?: string | null): string | null {
  const find = (re: RegExp) => available.find((m) => re.test(m.id) || re.test(m.name ?? ''))?.id ?? null
  const working =
    find(/^(default|normal)$/i) ??
    (started && available.some((m) => m.id === started) && !READ_ONLY.test(started) ? started : null) ??
    available.find((m) => !READ_ONLY.test(m.id))?.id ??
    null
  if (mode === 'plan') return find(/plan/i)
  if (mode === 'accept_edits') return find(/accept|auto.?edit/i) ?? working
  if (mode === 'auto') return find(/^auto$|auto.?(mode|approve)/i) ?? find(/accept|auto.?edit/i) ?? working
  return working
}

/**
 * The ttyl mode the agent's current session mode stands for, or null when it
 * is a mode ttyl has no name for. Only a mode of the agent's own counts for
 * plan, accept-edits and auto (never `pickMode`'s fall back to another one);
 * what is left is ask, the agent's working mode. Cursor has no mode named
 * auto: when ttyl asked for Auto and the session is in its working mode,
 * that is Auto, because the permission requests are approved here.
 */
export function appliedMode(
  current: string | null,
  available: { id: string; name?: string }[],
  started?: string | null,
  wanted?: PermissionMode | null,
): PermissionMode | null {
  if (!current) return null
  const find = (re: RegExp) => available.find((m) => re.test(m.id) || re.test(m.name ?? ''))?.id ?? null
  if (find(/plan/i) === current) return 'plan'
  if (find(/^auto$|auto.?(mode|approve)/i) === current) return 'auto'
  if (find(/accept|auto.?edit/i) === current) return 'accept_edits'
  if (wanted === 'auto' && pickMode('auto', available, started) === current) return 'auto'
  return pickMode('ask', available, started) === current ? 'ask' : null
}

type Pair = { name: string; value: string }
/** An MCP server as session/new and session/load take it. */
type AcpMcpServer =
  | { name: string; command: string; args: string[]; env: Pair[] }
  | { type: 'http' | 'sse'; name: string; url: string; headers: Pair[] }

const pairs = (r: Record<string, string> = {}) => Object.entries(r).map(([name, value]) => ({ name, value }))

/**
 * The MCP servers in the protocol's shape. Every agent takes stdio; one
 * that doesn't say it takes HTTP or SSE gets those left out, since it would
 * refuse the whole session over them.
 */
function acpMcpServers(servers: Record<string, McpServer>, caps: { http?: boolean; sse?: boolean } = {}, log: (m: string) => void = () => {}): AcpMcpServer[] {
  return Object.entries(servers).flatMap(([name, s]): AcpMcpServer[] => {
    if (s.type === 'stdio') return [{ name, command: s.command, args: s.args ?? [], env: pairs(s.env) }]
    if (caps[s.type]) return [{ type: s.type, name, url: s.url, headers: pairs(s.headers) }]
    log(`leaving out ${name}: the agent doesn't take ${s.type.toUpperCase()} MCP servers`)
    return []
  })
}

const TTYL_TOOLS = new Set<string>(TOOLS.map((t) => t.name))

/**
 * Whether a permission request is for a tool of ttyl's own MCP server, which
 * runs without a card as it does for Claude and Codex. Each agent says so
 * its own way (test/fixtures/acp-permissions.json):
 * - Gemini CLI: `_meta["gemini-cli"].mcp.server_name` on the request.
 * - Cursor: `rawInput.providerIdentifier` on the tool_call_update it sends
 *   for the same call just before the request (`servers` holds those).
 * - Antigravity from 1.5.26: `title` is `MCP Tool <tool>`, with
 *   `rawInput.ServerName` and `rawInput.ToolName`.
 * - Antigravity before: `name` is `mcp_<server>_<tool>`.
 * - OpenCode: `title` is `<server>_<tool>`.
 * The last two are only names, so they count only for a tool ttyl serves,
 * and not at all while another server's name starts with `ttyl_` and could
 * spell the same thing.
 */
function isTtylTool(call: any, servers: Map<string, string>, otherServers: string[]): boolean {
  const gemini = call?._meta?.['gemini-cli']?.mcp
  if (gemini) return gemini.server_name === 'ttyl' && TTYL_TOOLS.has(gemini.tool_name)
  const cursor = servers.get(call?.toolCallId)
  if (cursor) return cursor === 'ttyl'
  const agy = call?.rawInput
  if (typeof agy?.ServerName === 'string') return agy.ServerName === 'ttyl' && TTYL_TOOLS.has(agy.ToolName) && call.title === `MCP Tool ${agy.ToolName}`
  if (otherServers.some((s) => /^ttyl[^a-z0-9-]/i.test(s))) return false
  const named = (v: unknown, prefix: string) => typeof v === 'string' && v.startsWith(prefix) && TTYL_TOOLS.has(v.slice(prefix.length))
  return named(call?.name, 'mcp_ttyl_') || (call?.kind === 'other' && named(call?.title, 'ttyl_'))
}

/** The path fields an agent's raw tool input may carry, beside its locations. */
const PATH_FIELDS = ['path', 'file_path', 'filePath', 'absolute_path', 'notebook_path']

/**
 * A permission request's tool call on files, for the memory rule: an edit
 * or delete writes, a read or search reads, at every location it names and
 * every path in its raw input. A move, or a call naming no location, is
 * none: its destination may be anywhere.
 */
export function acpFileCall(call: any): FileCall | null {
  const kind = call?.kind
  const op = kind === 'edit' || kind === 'delete' ? 'write' : kind === 'read' || kind === 'search' ? 'read' : null
  const locations: unknown[] = Array.isArray(call?.locations) ? call.locations.map((l: any) => l?.path) : []
  if (!op || !locations.length || !locations.every((p) => typeof p === 'string' && p)) return null
  const raw = call?.rawInput && typeof call.rawInput === 'object' ? call.rawInput : {}
  const named = PATH_FIELDS.flatMap((k) => (typeof raw[k] === 'string' && raw[k] ? [raw[k] as string] : []))
  return { op, paths: [...(locations as string[]), ...named] }
}

/**
 * Auto's own policy for an agent that asks anyway. Antigravity's `auto` and
 * Cursor's working mode still send `session/request_permission`. A read, a
 * search, an edit or a delete inside the working folder, and a command or a
 * fetch, run without a card. A path outside the folder, or an edit that
 * names no path, still asks.
 */
export function autoAllows(mode: PermissionMode | null, call: any, cwd: string): boolean {
  if (mode !== 'auto') return false
  const kind = call?.kind
  if (kind === 'execute' || kind === 'fetch') return true
  const root = realPath(cwd)
  const file = acpFileCall(call)
  return !!root && !!file && memoryAccess({ write: [root], read: [root] }, file, cwd) === 'allow'
}

/**
 * ACP's tool kinds in ttyl's words: a delete or a move changes files, so it
 * counts as an edit. Thinking, a mode switch and `other` have none, and the
 * app reads those steps by their title.
 */
const TOOL_KINDS = new Map<string, ToolKind>([
  ['execute', 'run'],
  ['read', 'read'],
  ['edit', 'edit'],
  ['delete', 'edit'],
  ['move', 'edit'],
  ['search', 'search'],
  ['fetch', 'fetch'],
])

/**
 * The paths an edit, delete or move step names (its `locations`), for
 * session touches (#564, #722): exact, unlike parsing the agent's free-form
 * title. Joined by newline since a step's input is one string.
 */
function acpEditPaths(u: any): string | undefined {
  const paths: unknown[] = Array.isArray(u?.locations) ? u.locations.map((l: any) => l?.path) : []
  const valid = paths.filter((p): p is string => typeof p === 'string' && p !== '')
  return valid.length ? valid.join('\n') : undefined
}

/**
 * A shell call's command line. Cursor and OpenCode name it
 * `rawInput.command` (OpenCode only once the call runs, after its step
 * went out), Antigravity `rawInput.CommandLine`. Gemini CLI sends no raw
 * input: its title is the command.
 */
function acpCommand(u: any): string | undefined {
  const raw = u?.rawInput
  if (raw == null) return typeof u?.title === 'string' ? u.title : undefined
  const c = raw.command ?? raw.CommandLine
  return typeof c === 'string' ? c : undefined
}

/**
 * How an ACP call ended. A shell call printed the text it shows (Gemini
 * CLI, OpenCode), else its raw stdout and stderr (Cursor, which shows
 * none); its exit code is `rawOutput.exitCode` (Cursor) or
 * `rawOutput.metadata.exit` (OpenCode). Gemini CLI gives none.
 */
function acpEnd(u: any, command: boolean): ToolEnd {
  const failed = u.status === 'failed'
  if (!command) return { failed }
  const raw = u.rawOutput
  const exit = raw?.exitCode ?? raw?.metadata?.exit
  const shown: string[] = (Array.isArray(u.content) ? u.content : []).flatMap((c: any) =>
    c?.type === 'content' && c.content?.type === 'text' && typeof c.content.text === 'string' ? [c.content.text] : [],
  )
  const streams = [raw?.stdout, raw?.stderr].filter((s): s is string => typeof s === 'string' && s !== '')
  const output = shown.length ? shown.join('\n') : streams.length ? streams.map((s) => s.replace(/\n$/, '')).join('\n') : undefined
  return { failed, ...(Number.isInteger(exit) ? { exit_code: exit } : {}), ...(output !== undefined ? { output } : {}) }
}

/**
 * The model id to pass `session/set_model` for the one a mate asked for,
 * among those its session offers: the same id, or one with that name or
 * that base before Cursor's `[options]`.
 */
export function pickModel(want: string, available: { modelId: string; name?: string }[]): string | null {
  const base = (id: string) => id.split('[')[0]
  return (
    available.find((m) => m.modelId === want)?.modelId ??
    available.find((m) => m.name === want || base(m.modelId) === base(want))?.modelId ??
    null
  )
}

/** The option to pick for an allow or a deny: once, never "always". */
export function permissionOutcome(b: Behavior, options: { optionId: string; kind: string }[]) {
  const allowed = b !== 'deny'
  const want = allowed ? 'allow_once' : 'reject_once'
  const o = options.find((x) => x.kind === want) ?? options.find((x) => x.kind.startsWith(allowed ? 'allow' : 'reject'))
  return o ? { outcome: { outcome: 'selected', optionId: o.optionId } } : { outcome: { outcome: 'cancelled' } }
}

/**
 * `terminal`: a mate's session runs the agent's shells through ttyl
 * (src/acp-terminal.ts), so it hears when one that outlived a turn ends. A
 * quick call has no turn to wake, and its agent runs its own.
 */
export const initParams = (version: string, terminal = false) => ({
  protocolVersion: 1,
  clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal },
  clientInfo: { name: 'ttyl', title: 'ttyl', version },
})

/**
 * Whether the agent takes the persona as part of its system prompt rather
 * than ahead of the first message: Antigravity, an extension it advertises
 * in initialize.
 */
const takesSystemPrompt = (init: any) => init?.agentCapabilities?._meta?.antigravity?.systemPrompt?.append === true

const signedOut = (agent: AgentSpec) => new SignedOut(`${agent.label} isn't signed in. Run \`${agent.login}\` in Terminal, then send this again.`)

/** session/new, with the sign-in hint when the agent refuses for want of one. */
async function newSession(rpc: Rpc, agent: AgentSpec, params: Record<string, unknown>): Promise<any> {
  try {
    return await rpc.request('session/new', params)
  } catch (e) {
    const msg = (e as Error).message
    if (/auth/i.test(msg)) throw signedOut(agent)
    throw e
  }
}

/**
 * Switches a session to `model`, among those it offers. Some agents keep
 * the pick as their own default too (Cursor does, measured 2026-12-01).
 */
async function setModel(rpc: Rpc, sessionId: string, model: string | undefined, session: any) {
  if (!model) return
  const config = Array.isArray(session?.configOptions)
    ? session.configOptions.find((o: any) => o?.category === 'model' && o.type === 'select')
    : undefined
  try {
    if (config && typeof config.id === 'string') {
      if (config.currentValue !== model) {
        await rpc.request('session/set_config_option', { sessionId, configId: config.id, value: model })
      }
      return
    }
    const models = session?.models
    const available = Array.isArray(models?.availableModels) ? models.availableModels : []
    const want = model.includes('[')
      ? model
      : pickModel(model, available) ?? model
    if (want !== models?.currentModelId) await rpc.request('session/set_model', { sessionId, modelId: want })
  } catch (e) {
    if (e instanceof RpcError && modelAccessDenied(e.data)) throw new ModelAccessDenied(e.message)
    throw e
  }
}

/**
 * A quick call (src/ask.ts): one prompt in a session of its own, with no
 * MCP servers and every permission request denied. The session is closed
 * afterwards when the agent can close one, so it stays out of the agent's
 * history.
 */
export async function askAcp(rpc: Rpc, o: QuickAsk & { agent: AgentSpec; cwd: string; version: string; log?(m: string): void }): Promise<string> {
  const session = await startAcp(rpc, o)
  try {
    return await session.ask(o.prompt)
  } finally {
    await session.close()
  }
}

/**
 * The part of {@link askAcp} that needs no prompt: the agent initialized
 * and its session made, on the model asked for. A warm quick call
 * (src/ask.ts) does it ahead. `ask` takes one prompt; `close` closes the
 * session when the agent can close one, asked or not.
 */
export async function startAcp(
  rpc: Rpc,
  o: Omit<QuickAsk, 'prompt'> & { agent: AgentSpec; cwd: string; version: string; log?(m: string): void },
): Promise<{ ask(prompt: string): Promise<string>; close(): Promise<void> }> {
  const log = (m: string) => o.log?.(m)
  let prompting = false
  const texts: string[] = []
  rpc.on('session/update', (p: any) => {
    const u = p?.update
    if (!prompting || !u) return
    if (u.sessionUpdate === 'agent_message_chunk' && u.content?.type === 'text') {
      if (!texts.length) texts.push('')
      texts[texts.length - 1] += u.content.text
      o.live?.append(u.content.text)
    } else if (u.sessionUpdate === 'tool_call') {
      o.live?.reset()
      log(`tool call: ${acpToolLine(u) ?? u.kind ?? 'tool'}`)
      // What it says after its last tool call is the answer.
      if (texts.at(-1)) texts.push('')
    }
  })
  rpc.handle('session/request_permission', (p: any) => {
    log(`denied: ${p?.toolCall?.title ?? p?.toolCall?.kind ?? 'a tool'}`)
    return permissionOutcome('deny', Array.isArray(p?.options) ? p.options : [])
  })
  const init = await rpc.request('initialize', initParams(o.version))
  const append = takesSystemPrompt(init) && !!o.system
  const r = await newSession(rpc, o.agent, {
    cwd: o.cwd,
    mcpServers: [],
    ...(append ? { _meta: { antigravity: { systemPrompt: { append: o.system } } } } : {}),
  })
  const sessionId: string = r.sessionId
  const closes = !!init?.agentCapabilities?.sessionCapabilities?.close
  let closing: Promise<void> | null = null
  const close = () =>
    (closing ??= closes
      ? rpc.request('session/close', { sessionId }).then(
          () => {},
          (e) => log(`couldn't close ${sessionId}: ${(e as Error).message}`),
        )
      : Promise.resolve())
  try {
    await setModel(rpc, sessionId, o.model, r)
  } catch (e) {
    await close()
    throw e
  }
  return {
    async ask(prompt) {
      const text = append || !o.system ? prompt : `${o.system}\n\n${prompt}`
      prompting = true
      const done = await rpc.request('session/prompt', { sessionId, prompt: [{ type: 'text', text }] })
      prompting = false
      if (done?.stopReason === 'refusal') throw new Error(`${o.agent.label} refused this`)
      const answer = texts.filter((x) => x.trim()).at(-1)?.trim()
      if (!answer) throw new Error(`${o.agent.label} ended its turn without replying (stop reason: ${done?.stopReason ?? 'none'})`)
      return answer
    },
    close,
  }
}

/**
 * A turn's tokens from a prompt's `usage` (unstable in ACP), with the
 * session's size from its last `usage_update`. Agents differ on whether
 * input counts the cached part: when the total leaves no room for it, it
 * does, and comes off.
 */
export function acpUsage(usage: any, context?: number): TurnUsage | null {
  const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0)
  if (typeof usage?.inputTokens !== 'number') return null
  const read = n(usage.cachedReadTokens)
  const write = n(usage.cachedWriteTokens)
  const output = n(usage.outputTokens)
  let input = n(usage.inputTokens)
  if (n(usage.totalTokens) < input + output + read + write) input = Math.max(0, input - read - write)
  return { input, cache_read: read, cache_write: write, output, ...(context !== undefined ? { context } : {}) }
}

export function createAcp(o: AcpOptions): Backend {
  const log = (m: string) => o.log?.(m)
  const sessionFile = join(o.home, `acp-${o.agent.id}-session`)
  let mode: PermissionMode = 'ask'
  let session: Promise<string> | null = null
  let up = false
  let images = false
  let modes: { id: string; name?: string }[] = []
  let currentMode: string | null = null
  /** The mode the session came up in. */
  let startedMode: string | null = null
  /** The persona still has to go with the next message. */
  let introduce = false
  let turn: { texts: string[]; acted: boolean; stopped: boolean } | null = null
  const live: LiveSink = o.live ?? { step() {}, draft() {} }
  const chunks = chunkedDraft(live)
  /** Tool calls already shown, by id. */
  const shown = new Set<string>()
  /** Shell calls, by id: their kind may come only with the call itself. */
  const commands = new Set<string>()
  const searches = acpSearchTracker()
  /** The MCP server of each tool call Cursor named one for, by id. */
  const servers = new Map<string, string>()
  /** Tokens in the session's context, from its last usage_update. */
  let used: number | undefined
  const otherServers = Object.keys(o.mcpServers ?? {}).filter((n) => n !== 'ttyl')
  const terminals = acpTerminals({ rpc: o.rpc, cwd: o.cwd, env: o.env, background: o.background, log })

  o.rpc.on('session/update', (p: any) => {
    const u = p?.update
    // The session's size, whenever the agent says (usage_update).
    if (u?.sessionUpdate === 'usage_update' && typeof u.used === 'number') used = u.used
    if (!turn || !u) return
    if (typeof u.rawInput?.providerIdentifier === 'string') servers.set(u.toolCallId, u.rawInput.providerIdentifier)
    for (const frame of searches.update(u)) live.search?.(frame)
    const id = typeof u.toolCallId === 'string' ? u.toolCallId : undefined
    if (id && u.kind === 'execute') commands.add(id)
    const ended = u.status === 'completed' || u.status === 'failed'
    if (u.sessionUpdate === 'tool_call') {
      turn.acted = true
      const line = acpToolLine(u)
      if (line) record(o.home, [line])
      chunks.settle()
      if (line && !shown.has(u.toolCallId)) {
        shown.add(u.toolCallId)
        live.step({
          kind: 'tool',
          text: line,
          tool_kind: TOOL_KINDS.get(u.kind),
          id,
          input:
            u.kind === 'execute'
              ? acpCommand(u)
              : u.kind === 'edit' || u.kind === 'delete' || u.kind === 'move'
                ? acpEditPaths(u)
                : undefined,
        })
      }
      if (id && !ended) live.toolStart?.(id, line ?? 'a tool')
      // An agent may report a call that already ended.
      if (id && ended) live.toolEnd?.(id, acpEnd(u, commands.has(id)))
    } else if (u.sessionUpdate === 'tool_call_update' && u.status === 'failed') {
      const title = acpToolLine(u)
      chunks.flush()
      if (id) live.toolEnd?.(id, acpEnd(u, commands.has(id)))
      live.step({ kind: 'error', text: title ? `${title} failed` : 'Tool failed' })
    } else if (u.sessionUpdate === 'tool_call_update' && u.status === 'completed') {
      if (id) live.toolEnd?.(id, acpEnd(u, commands.has(id)))
    } else if (u.sessionUpdate === 'agent_message_chunk' && u.content?.type === 'text') {
      chunks.add('text', u.content.text)
    } else if (u.sessionUpdate === 'agent_thought_chunk' && u.content?.type === 'text') {
      chunks.add('thinking', u.content.text)
    } else if (u.sessionUpdate === 'plan') {
      chunks.flush()
      live.plan?.(planItems(u.entries, 'content'))
    }
    if (u.sessionUpdate === 'agent_message_chunk' && u.content?.type === 'text') {
      if (!turn.texts.length) turn.texts.push('')
      turn.texts[turn.texts.length - 1] += u.content.text
    } else if (u.sessionUpdate === 'tool_call' && turn.texts.at(-1)) {
      // What it says after its last tool call is the answer.
      turn.texts.push('')
    } else if (u.sessionUpdate === 'current_mode_update' && typeof u.currentModeId === 'string') {
      currentMode = u.currentModeId
      reportMode()
    }
  })
  o.rpc.handle('session/request_permission', async (p: any) => {
    const call = p?.toolCall ?? {}
    const raw = (call.rawInput && typeof call.rawInput === 'object' ? call.rawInput : {}) as Record<string, unknown>
    // Antigravity names a shell command `CommandLine`; the card and the ttyl
    // tool check read `command`.
    const input = typeof raw.command !== 'string' && typeof raw.CommandLine === 'string' ? { ...raw, command: raw.CommandLine } : raw
    const tool = call.kind === 'execute' ? 'Bash' : call.kind === 'edit' ? 'Edit' : call.kind === 'fetch' ? 'WebFetch' : (call.kind ?? 'tool')
    // ttyl's own tools and the mate's memory (memory-access.ts) need no card.
    const free =
      isTtylTool(call, servers, otherServers) ||
      memoryAccess(o.memory ?? NO_MEMORY, acpFileCall(call), o.cwd) === 'allow' ||
      autoAllows(appliedMode(currentMode, modes, startedMode, mode), call, o.cwd)
    // What it wrote before asking shows while the question waits.
    chunks.flush()
    // An edit naming no location could reach anywhere (acpFileCall's own
    // comment); that's a reach for the rule, not a path inside the folder.
    const fileCall = acpFileCall(call)
    const reaches = call.kind === 'edit' && !fileCall ? '(unknown paths)' : reachesOf(fileCall, o.cwd)
    const b = turn?.stopped
      ? 'deny'
      : free
        ? 'allow'
        : await o.ask({ tool, description: call.title ?? '', input, folder: o.cwd, reaches })
    return permissionOutcome(b, Array.isArray(p?.options) ? p.options : [])
  })
  o.rpc.onClose = () => {
    if (up) o.gone?.()
  }

  async function start(): Promise<string> {
    const init = await o.rpc.request('initialize', initParams(o.version, true))
    images = !!init?.agentCapabilities?.promptCapabilities?.image
    const mcpServers = acpMcpServers(o.mcpServers ?? {}, init?.agentCapabilities?.mcpCapabilities, log)
    const saved = existsSync(sessionFile) ? readFileSync(sessionFile, 'utf8').trim() : ''
    if (saved && init?.agentCapabilities?.loadSession) {
      try {
        const r = await o.rpc.request('session/load', { sessionId: saved, cwd: o.cwd, mcpServers })
        modes = r?.modes?.availableModes ?? []
        currentMode = r?.modes?.currentModeId ?? null
        startedMode = currentMode
        await setModel(o.rpc, saved, o.model, r)
        o.nativeId?.(saved)
        log(`loaded ${saved}`)
        return saved
      } catch (e) {
        if (e instanceof ModelAccessDenied) throw e
        log(`couldn't load ${saved}, starting fresh: ${(e as Error).message}`)
      }
    }
    const append = takesSystemPrompt(init) && !!o.instructions
    const r = await newSession(o.rpc, o.agent, {
      cwd: o.cwd,
      mcpServers,
      ...(append ? { _meta: { antigravity: { systemPrompt: { append: o.instructions } } } } : {}),
    })
    modes = r?.modes?.availableModes ?? []
    currentMode = r?.modes?.currentModeId ?? null
    startedMode = currentMode
    introduce = !!o.instructions && !append
    writeFileSync(sessionFile, r.sessionId, { mode: 0o600 })
    o.nativeId?.(r.sessionId)
    await setModel(o.rpc, r.sessionId, o.model, r)
    return r.sessionId
  }

  // One switch at a time: `currentMode` only moves once the agent answers,
  // so a quick A then B must wait for A or B would see nothing to change.
  let modeQueue: Promise<void> = Promise.resolve()
  function applyMode(sessionId: string) {
    modeQueue = modeQueue.then(() => switchMode(sessionId))
    return modeQueue
  }

  async function switchMode(sessionId: string) {
    const want = pickMode(mode, modes, startedMode)
    if (want && want !== currentMode) {
      try {
        await o.rpc.request('session/set_mode', { sessionId, modeId: want })
        currentMode = want
        log(`mode ${want}`)
      } catch (e) {
        log(`couldn't switch to ${want}: ${(e as Error).message}`)
      }
    }
    reportMode()
  }

  /** Tells ttyld the mode the agent is really in, once per change. */
  let reported: PermissionMode | null | undefined
  function reportMode() {
    const now = appliedMode(currentMode, modes, startedMode, mode)
    if (now === reported) return
    reported = now
    o.modeApplied?.(now)
  }

  function prompt(t: TurnInput) {
    const text = introduce ? `${o.instructions}\n\n${t.text}` : t.text
    introduce = false
    const blocks: unknown[] = [{ type: 'text', text }]
    if (images) {
      for (const path of t.images) {
        const mimeType = IMAGE_TYPES[path.split('.').pop()?.toLowerCase() ?? '']
        try {
          if (mimeType && statSync(path).size <= MAX_IMAGE) blocks.push({ type: 'image', mimeType, data: readFileSync(path).toString('base64') })
        } catch (e) {
          log(`couldn't read ${path}: ${(e as Error).message}`)
        }
      }
    }
    return blocks
  }

  /** Begins starting the session (process, initialize, session); a turn awaits the same promise. */
  function begin(): Promise<string> {
    if (!session) {
      const began = Date.now()
      const p = start()
      session = p
      p.then(
        () => {
          up = true
          log(`session ready in ${Date.now() - began} ms`)
        },
        () => {
          if (session === p) session = null
        },
      )
    }
    return session
  }

  return {
    warm() {
      begin().catch((e) => log(`couldn't start early: ${(e as Error).message}`))
    },
    async turn(input): Promise<TurnResult> {
      const sessionId = await begin()
      await applyMode(sessionId)
      turn = { texts: [], acted: false, stopped: false }
      terminals.begin()
      shown.clear()
      commands.clear()
      servers.clear()
      const t = turn
      try {
        const r = await o.rpc.request('session/prompt', { sessionId, prompt: prompt(input) })
        const text = t.texts.filter((x) => x.trim()).at(-1) ?? null
        const usage = acpUsage(r?.usage, used)
        const tokens = usage ? { usage } : {}
        // Antigravity ends a turn with `refusal` only when its quota ran out.
        if (r?.stopReason === 'refusal')
          return { text: null, error: o.agent.id === 'antigravity' ? 'Antigravity is out of quota for now; it resets on its own' : `${o.agent.label} refused this`, ...tokens }
        // Some agents (opencode with an expired key) end the turn with no output and no error.
        if (!text && !t.acted && !t.stopped && r?.stopReason === 'end_turn') {
          return { text: null, error: `${o.agent.label} ended its turn without replying. Its sign-in or API key may have expired: run \`${o.agent.login}\` in Terminal, then send this again.`, signedOut: true, ...tokens }
        }
        // What it left running wakes it when it ends; a stopped turn's is no work to go on with.
        if (!t.stopped) terminals.outlived()
        return { text, error: null, ...tokens }
      } catch (e) {
        // The protocol's own "authentication required", from a session that was signed in when it opened.
        if (e instanceof RpcError && e.code === -32000 && /auth/i.test(e.message)) throw signedOut(o.agent)
        throw e
      } finally {
        // The last text is the reply, which lands as a message of its own,
        // in the draft's place (src/turns.ts). A stopped turn has none.
        if (!t.stopped) chunks.keep()
        chunks.drop()
        for (const frame of searches.end()) live.search?.(frame)
        if (turn === t) turn = null
      }
    },
    async interrupt() {
      if (turn) turn.stopped = true
      const sessionId = session && (await session.catch(() => null))
      if (sessionId) o.rpc.notify('session/cancel', { sessionId })
    },
    settings(_effort, m) {
      mode = m
      // Each pick is reported again, even to the same mode: ttyld forgot the last.
      reported = undefined
      // A pick mid-turn reaches the running session now, not at the next
      // turn: ACP lets a client switch modes while the agent works.
      session?.then(applyMode, () => {})
    },
    close() {
      terminals.close()
      o.rpc.close()
    },
  }
}
