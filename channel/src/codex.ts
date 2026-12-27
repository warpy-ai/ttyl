// A mate on Codex, through `codex app-server`: the JSON-RPC protocol Codex's
// own IDE extension uses (github.com/openai/codex, codex-rs/app-server).
// Codex signs in with the owner's own `codex login`; ttyl never sees it.

import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { chunkedDraft, planItems, type LiveSink, type ToolEnd } from './activity.ts'
import type { QuickAsk } from './ask.ts'
import type { BackgroundSink } from './background.ts'
import { codexItemLine, record } from './journal.ts'
import type { McpServer } from './mcp-config.ts'
import { memoryAccess, NO_MEMORY, type MemoryRoots } from './memory-access.ts'
import type { Behavior, PermissionMode } from './protocol.ts'
import { RpcError, type Rpc } from './rpc.ts'
import { ModelAccessDenied, modelAccessDenied } from './agents.ts'
import { codexSearch } from './search.ts'
import { reachesOf } from './sdk.ts'
import type { Ask, Backend, TurnInput, TurnResult, TurnUsage } from './turns.ts'

function codexModelDenied(error: any): boolean {
  return modelAccessDenied(error) || modelAccessDenied(error?.codexErrorInfo)
}

async function codexRequest(rpc: Rpc, method: string, params: unknown) {
  try {
    return await rpc.request(method, params)
  } catch (e) {
    if (e instanceof RpcError && codexModelDenied(e.data)) throw new ModelAccessDenied(e.message)
    throw e
  }
}

export interface CodexOptions {
  rpc: Rpc
  ask(a: Ask): Promise<Behavior>
  /** The running turn, live in the mate's box. */
  live?: LiveSink
  /** Where the session runs. */
  cwd: string
  /** Folders outside it the mate may write to (its worktrees' git folders). */
  writableRoots: string[]
  /** The memory folders it reads or writes without asking (memory-access.ts). */
  memory?: MemoryRoots
  /** The model to ask Codex for; its own default when absent. */
  model?: string
  /** Persona and rules, from the profile's CLAUDE.md. */
  instructions: string
  /** The profile's MCP servers and ttyl's own (src/relay.ts). */
  mcpServers?: Record<string, McpServer>
  /** Variables its shell commands must see whatever the owner's Codex config inherits. */
  shellEnv?: Record<string, string>
  /** The worker's socket for `ttyl handoff` and friends (src/shell-tools.ts). */
  toolsSocket?: string
  /** Keeps the thread id, so a restart resumes the conversation. */
  home: string
  /** Hears each thread id it starts or resumes, for ttyld's ledger of ttyl's own. */
  nativeId?(id: string): void
  /** Hears of commands that outlive their turn, and of their end (src/background.ts). */
  background?: BackgroundSink
  /** Hears that Codex went away after its thread was up (src/turns.ts). */
  gone?(): void
  version: string
  log?(m: string): void
}

/** ttyl's effort levels in Codex's words. */
export function codexEffort(e: string | null): string | undefined {
  if (!e) return undefined
  return e === 'max' ? 'xhigh' : e
}

/**
 * The first Codex whose network proxy was measured to hold a command to the
 * tools socket's folder (docs/MATE-CLI.md). On a Codex without that proxy,
 * turning the network on would open every socket, ttyld's owner socket included.
 */
const PROXY_SINCE = [0, 160, 0]

/** Whether Codex's user agent (`ttyl/0.160.0 (Mac OS …)`) names PROXY_SINCE or later. */
function hasSocketProxy(userAgent: unknown): boolean {
  const v = /\/(\d+)\.(\d+)\.(\d+)/.exec(typeof userAgent === 'string' ? userAgent : '')?.slice(1).map(Number)
  if (!v) return false
  const i = v.findIndex((n, k) => n !== PROXY_SINCE[k])
  return i < 0 || v[i] > PROXY_SINCE[i]
}

/**
 * ttyl's permission modes as Codex's approval policy and sandbox. Full access
 * is never asked for. A tools socket turns the network on, because Codex
 * lets a command reach a Unix socket only through its network proxy, and
 * that proxy (codexConfig) allows the socket's folder and no host.
 */
export function codexPolicy(mode: PermissionMode, writableRoots: string[], toolsSocket?: string) {
  const networkAccess = !!toolsSocket
  const write = { type: 'workspaceWrite', writableRoots, networkAccess }
  const approvalsReviewer = mode === 'auto' ? 'auto_review' : 'user'
  switch (mode) {
    case 'plan':
      return { approvalsReviewer, approvalPolicy: 'on-request', sandboxPolicy: { type: 'readOnly', networkAccess } }
    case 'accept_edits':
    case 'auto':
      return { approvalsReviewer, approvalPolicy: 'on-request', sandboxPolicy: write }
    default:
      return { approvalsReviewer, approvalPolicy: 'untrusted', sandboxPolicy: write }
  }
}

/**
 * The thread's config overrides: the MCP servers in Codex's own shape, the
 * shell variables, and the proxy that lets commands reach the tools socket.
 * ttyl's own tools run without asking, as they do for Claude mates; Codex
 * has no SSE transport, so an SSE server is left out. The proxy allows the
 * socket's folder and nothing else, because allowing every socket would let
 * a command reach ttyld's owner socket.
 */
function codexConfig(servers: Record<string, McpServer>, shellEnv: Record<string, string> = {}, toolsSocket?: string, log: (m: string) => void = () => {}) {
  const mcp: Record<string, unknown> = {}
  for (const [name, s] of Object.entries(servers)) {
    if (s.type === 'stdio') {
      mcp[name] = { command: s.command, args: s.args ?? [], env: s.env ?? {}, ...(name === 'ttyl' ? { default_tools_approval_mode: 'approve' } : {}) }
    } else if (s.type === 'http') {
      mcp[name] = { url: s.url, ...(s.headers ? { http_headers: s.headers } : {}) }
    } else {
      log(`leaving out ${name}: Codex can't connect to an SSE server`)
    }
  }
  return {
    'features.code_mode': true,
    mcp_servers: mcp,
    ...(Object.keys(shellEnv).length ? { shell_environment_policy: { set: shellEnv } } : {}),
    ...(toolsSocket
      ? {
          'sandbox_workspace_write.network_access': true,
          'features.network_proxy': { enabled: true, unix_sockets: { [dirname(toolsSocket)]: 'allow' } },
        }
      : {}),
  }
}

function inputs(t: TurnInput) {
  return [{ type: 'text', text: t.text, text_elements: [] }, ...t.images.map((path) => ({ type: 'localImage', path }))]
}

/**
 * Every path a Codex file change writes, a move's destination included;
 * null when one of them isn't named.
 */
export function codexChangePaths(item: any): string[] | null {
  const changes: any[] = Array.isArray(item?.changes) ? item.changes : []
  const paths: string[] = []
  for (const c of changes) {
    if (typeof c?.path !== 'string' || !c.path) return null
    paths.push(c.path)
    const to = c.kind?.move_path ?? c.kind?.movePath
    if (to != null && typeof to !== 'string') return null
    if (to) paths.push(to)
  }
  return paths.length ? paths : null
}

/** A command item's command line: as the model wrote it, else the shell's. */
export function codexCommand(item: any): string {
  const actions = Array.isArray(item?.commandActions) ? item.commandActions : []
  const asked = actions.length === 1 && typeof actions[0]?.command === 'string' ? actions[0].command : ''
  return asked || (typeof item?.command === 'string' ? item.command : '')
}

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)

/**
 * Adds one of Codex's requests (a TokenUsageBreakdown) to a turn's tokens.
 * Its input counts the cached part, as OpenAI's does; the request's whole
 * size is the conversation's.
 */
export function addCodexUsage(sum: TurnUsage | null, last: any): TurnUsage | null {
  const input = num(last?.inputTokens)
  if (input === undefined) return sum
  const read = num(last?.cachedInputTokens) ?? 0
  const write = num(last?.cacheWriteInputTokens) ?? 0
  const output = num(last?.outputTokens) ?? 0
  return {
    input: (sum?.input ?? 0) + Math.max(0, input - read - write),
    cache_read: (sum?.cache_read ?? 0) + read,
    cache_write: (sum?.cache_write ?? 0) + write,
    output: (sum?.output ?? 0) + output,
    context: num(last?.totalTokens) ?? input + output,
  }
}

/** A Codex item that is a step of its own, as one line. */
export function codexStepLine(item: any): string | null {
  const str = (v: unknown) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '')
  const clip = (t: string) => (t.length > 200 ? `${t.slice(0, 199)}…` : t)
  switch (item?.type) {
    case 'commandExecution':
      return str(item.command) ? clip(`Bash ${str(item.command)}`) : 'Bash'
    case 'fileChange': {
      const paths = Array.isArray(item.changes) ? item.changes.map((c: any) => str(c?.path)).filter(Boolean) : []
      return clip(paths.length ? `Edit ${paths.join(', ')}` : 'Edit')
    }
    case 'mcpToolCall':
      return clip(`${str(item.server)} ${str(item.tool)}`.trim() || 'Tool')
    case 'dynamicToolCall':
      return clip(str(item.tool) || 'Tool')
    case 'webSearch':
      return str(item.query) ? clip(`WebSearch ${str(item.query)}`) : 'WebSearch'
    case 'collabAgentToolCall':
      return clip(`Subagent ${str(item.prompt)}`.trim())
    default:
      return null
  }
}

/** How a finished Codex item ended: a command gives its exit code and what it printed. */
function codexEnd(item: any): ToolEnd {
  const command = item.type === 'commandExecution'
  return {
    failed: item.status === 'failed' || item.status === 'declined',
    ...(command && Number.isInteger(item.exitCode) ? { exit_code: item.exitCode } : {}),
    ...(command && typeof item.aggregatedOutput === 'string' ? { output: item.aggregatedOutput } : {}),
  }
}

/**
 * A quick call (src/ask.ts): one turn on an ephemeral thread, in a
 * read-only sandbox with no MCP servers, where Codex never asks for
 * approval. A request that comes anyway is declined.
 */
export async function askCodex(rpc: Rpc, o: QuickAsk & { cwd: string; version: string; log?(m: string): void }): Promise<string> {
  return (await startCodex(rpc, o))(o.prompt)
}

/**
 * The part of {@link askCodex} that needs no prompt: Codex initialized and
 * its thread started. A warm quick call (src/ask.ts) does it ahead.
 * Returns the asker, for one prompt.
 */
export async function startCodex(
  rpc: Rpc,
  o: Omit<QuickAsk, 'prompt'> & { cwd: string; version: string; log?(m: string): void },
): Promise<(prompt: string) => Promise<string>> {
  const log = (m: string) => o.log?.(m)
  const decline = (what: string) => (p: any) => {
    log(`declined: ${p?.command ?? p?.reason ?? what}`)
    return { decision: 'decline' }
  }
  rpc.handle('item/commandExecution/requestApproval', decline('a command'))
  rpc.handle('item/fileChange/requestApproval', decline('a file change'))
  rpc.handle('mcpServer/elicitation/request', () => ({ action: 'decline', content: null, _meta: null }))
  const texts: string[] = []
  let turnId: string | null = null
  /** turn/completed can come before turn/start answers. */
  const early = new Map<string, any>()
  let finish: (t: any) => void = () => {}
  const finished = new Promise<any>((resolve) => (finish = resolve))
  rpc.on('item/started', (p: any) => {
    const line = codexStepLine(p?.item)
    if (line) log(`tool call: ${line}`)
  })
  rpc.on('item/completed', (p: any) => {
    if (p?.item?.type === 'agentMessage' && typeof p.item.text === 'string') texts.push(p.item.text)
  })
  /** The message being written: each one starts the answer over. */
  let writing: string | null = null
  rpc.on('item/agentMessage/delta', (p: any) => {
    if (!o.live || typeof p?.delta !== 'string') return
    if (writing !== p.itemId) o.live.reset()
    writing = p.itemId
    o.live.append(p.delta)
  })
  rpc.on('turn/completed', (p: any) => {
    const t = p?.turn
    if (t?.id && t.id === turnId) finish(t)
    else if (t?.id) early.set(t.id, t)
  })
  rpc.onClose = (why) => finish({ status: 'failed', error: { message: why } })
  await rpc.request('initialize', { clientInfo: { name: 'ttyl', title: 'ttyl', version: o.version } })
  rpc.notify('initialized')
  const model = o.model ? { model: o.model } : {}
  const r = await codexRequest(rpc, 'thread/start', {
    cwd: o.cwd,
    approvalPolicy: 'never',
    sandbox: 'read-only',
    ephemeral: true,
    config: { mcp_servers: {} },
    ...(o.system ? { developerInstructions: o.system } : {}),
    ...model,
  })
  return async (prompt) => {
    const turn = await codexRequest(rpc, 'turn/start', {
      threadId: r.thread.id,
      input: inputs({ text: prompt, images: [] }),
      approvalPolicy: 'never',
      sandboxPolicy: { type: 'readOnly', networkAccess: false },
      ...model,
    })
    turnId = turn.turn.id as string
    const t = early.get(turnId)
    if (t) finish(t)
    const done = await finished
    if (done.status === 'failed') {
      const message = done.error?.message ?? 'Codex failed'
      throw codexModelDenied(done.error) ? new ModelAccessDenied(message) : new Error(message)
    }
    const answer = texts.at(-1)?.trim()
    if (!answer) throw new Error('Codex ended its turn without replying')
    return answer
  }
}

export function createCodex(o: CodexOptions): Backend {
  const log = (m: string) => o.log?.(m)
  const threadFile = join(o.home, 'codex-thread')
  let effort: string | null = null
  let mode: PermissionMode = 'ask'
  let thread: Promise<string> | null = null
  let up = false
  /** The tools socket, once this Codex is known to proxy it (hasSocketProxy). */
  let socket: string | undefined
  /** The running turn: its id once Codex gives it, and how it ends. */
  let turn: { id: string | null; texts: string[]; done(r: TurnResult): void; compaction?: boolean } | null = null
  /** What the running turn's requests read and wrote (thread/tokenUsage/updated). */
  let usage: TurnUsage | null = null
  /** The thread's running total last heard, so a repeat of the same count isn't added twice. */
  let total = -1
  /** turn/completed can come before turn/start answers. */
  const early = new Map<string, any>()
  const live: LiveSink = o.live ?? { step() {}, draft() {} }
  const chunks = chunkedDraft(live)
  /** Whether a notification belongs to the running turn. */
  const ours = (p: any) => !!turn && (!turn.id || !p?.turnId || p.turnId === turn.id)
  /** Each file change's paths, by item id: its approval names only the item. */
  const changes = new Map<string, string[] | null>()
  /**
   * Commands that haven't ended, by item id. One still open when its turn
   * completes keeps running in the background (a unified exec session):
   * Codex completes its item later, with the exit code and the output.
   */
  const commands = new Map<string, { command: string; startedAt: number }>()
  const outlived = new Set<string>()

  // What it writes and thinks, as it streams. Deltas from one read of
  // Codex's stdout go out as one draft (chunkedDraft); anything that must
  // come after the text flushes it first.
  o.rpc.on('item/agentMessage/delta', (p: any) => {
    if (ours(p) && typeof p?.delta === 'string') chunks.add('text', p.delta)
  })
  const thinking = (p: any) => {
    if (ours(p) && typeof p?.delta === 'string') chunks.add('thinking', p.delta)
  }
  o.rpc.on('item/reasoning/summaryTextDelta', thinking)
  o.rpc.on('item/reasoning/textDelta', thinking)
  // Its plan, whole, each time it changes (TurnPlanUpdatedNotification).
  o.rpc.on('turn/plan/updated', (p: any) => {
    if (!ours(p)) return
    chunks.flush()
    live.plan?.(planItems(p?.plan, 'step'))
  })
  o.rpc.on('item/commandExecution/outputDelta', (p: any) => {
    if (ours(p) && commands.has(p.itemId) && typeof p.delta === 'string') live.toolOutput?.(p.itemId, p.delta)
  })
  // Each tool as it starts.
  o.rpc.on('item/started', (p: any) => {
    if (p?.item?.type === 'fileChange' && typeof p.item.id === 'string') changes.set(p.item.id, codexChangePaths(p.item))
    if (p?.item?.type === 'commandExecution' && typeof p.item.id === 'string') {
      commands.set(p.item.id, { command: codexCommand(p.item), startedAt: num(p.item.startedAtMs) ?? Date.now() })
    }
    if (!ours(p)) return
    const line = codexStepLine(p?.item)
    if (!line) return
    chunks.settle()
    const id = typeof p.item.id === 'string' ? p.item.id : undefined
    live.step({ kind: 'tool', text: line, id, input: p.item.type === 'commandExecution' && typeof p.item.command === 'string' ? p.item.command : undefined })
    if (id) live.toolStart?.(id, line)
    if (id && p.item.type === 'mcpToolCall' && p.item.server === 'ttyl' && p.item.tool === 'artifact') {
      live.artifactInput?.(id, p.item.arguments)
    }
  })

  o.rpc.on('item/completed', (p: any) => {
    const item = p?.item
    if (typeof item?.id === 'string') live.toolEnd?.(item.id, codexEnd(item))
    if (item?.type === 'fileChange') changes.delete(item.id)
    if (item?.type === 'commandExecution') {
      commands.delete(item.id)
      if (outlived.delete(item.id)) {
        o.background?.ended(item.id, {
          status: item.status === 'completed' ? 'completed' : 'failed',
          ...(num(item.exitCode) !== undefined ? { exit_code: num(item.exitCode) } : {}),
          tail: typeof item.aggregatedOutput === 'string' ? item.aggregatedOutput : '',
        })
      }
    }
    const line = codexItemLine(item)
    if (line) record(o.home, [line])
    if (turn && item?.type === 'agentMessage' && typeof item.text === 'string' && (!turn.id || p.turnId === turn.id)) {
      turn.texts.push(item.text)
    }
    if (!ours(p)) return
    // A reasoning item settles the text below; anything else goes after it.
    if (item?.type !== 'reasoning') chunks.flush()
    const search = codexSearch(item)
    if (search) live.search?.(search)
    // Text waits: if nothing follows it, it is the reply, which lands as a message.
    if (item?.type === 'reasoning') chunks.settle()
    else if (item?.status === 'failed' || item?.status === 'declined') {
      const line = codexStepLine(item)
      live.step({ kind: 'error', text: line ? `${line} ${item.status}` : `Tool ${item.status}` })
    }
  })
  o.rpc.on('turn/completed', (p: any) => {
    const t = p?.turn
    if (!t?.id) return
    if (!turn || (turn.id && turn.id !== t.id)) return void early.set(t.id, t)
    if (!turn.id) return void early.set(t.id, t)
    finish(t)
  })
  // A compaction's turn is known only from its start: thread/compact/start answers nothing.
  o.rpc.on('turn/started', (p: any) => {
    const id = p?.turn?.id
    if (!turn?.compaction || turn.id || typeof id !== 'string') return
    turn.id = id
    const t = early.get(id)
    early.clear()
    if (t) finish(t)
  })
  // Sent after each of a turn's requests: `last` is that request's.
  o.rpc.on('thread/tokenUsage/updated', (p: any) => {
    const u = p?.tokenUsage
    if (!ours(p) || num(u?.total?.totalTokens) === total) return
    total = num(u?.total?.totalTokens) ?? total
    usage = addCodexUsage(usage, u?.last)
  })
  o.rpc.on('error', (p: any) => log(`codex: ${p?.error?.message ?? JSON.stringify(p)}`))
  o.rpc.onClose = (why) => {
    chunks.drop()
    // Its commands end with it, and nobody hears how: they leave the list.
    for (const id of outlived) o.background?.ended(id, { status: 'stopped', tail: '' })
    outlived.clear()
    commands.clear()
    turn?.done({ text: null, error: why })
    if (up) o.gone?.()
  }

  function finish(t: any) {
    const cur = turn
    if (!cur) return
    // The last text is the reply, which takes the draft's place (src/turns.ts).
    if (t.status === 'completed') chunks.keep()
    turn = null
    chunks.drop()
    // What the turn left running. An interrupted or failed turn's commands
    // are no work the mate goes on with, nor are they the next turn's.
    if (t.status === 'completed') {
      for (const [id, c] of commands) {
        if (outlived.has(id)) continue
        outlived.add(id)
        o.background?.outlived({ id, command: c.command, started_at: c.startedAt })
      }
    }
    commands.clear()
    const text = cur.texts.at(-1) ?? null
    // What a compaction read is the old conversation, not what it left.
    const used = usage && cur.compaction ? { ...usage, context: undefined } : usage
    usage = null
    const tokens = used ? { usage: used } : {}
    if (t.status === 'failed') cur.done({ text: null, error: t.error?.message ?? 'Codex failed', modelAccessDenied: codexModelDenied(t.error), signedOut: t.error?.codexErrorInfo === 'unauthorized', ...tokens })
    else cur.done({ text, error: null, ...tokens })
  }

  const approval = (accept: string) => async (p: any, tool: string, description: string, input: Record<string, unknown>, reaches?: string) => {
    // What it wrote before asking shows while the question waits.
    chunks.flush()
    const b = await o.ask({ tool, description, input, folder: o.cwd, reaches })
    return { decision: b !== 'deny' ? accept : 'decline' }
  }
  const command = approval('accept')
  o.rpc.handle('item/commandExecution/requestApproval', (p: any) =>
    command(p, 'Bash', p?.reason ?? '', { command: p?.command ?? '', ...(p?.cwd ? { cwd: p.cwd } : {}) }),
  )
  o.rpc.handle('item/fileChange/requestApproval', (p: any) => {
    // Its memory needs no card; a change Codex named no paths for asks.
    const paths = changes.get(p?.itemId)
    if (memoryAccess(o.memory ?? NO_MEMORY, paths ? { op: 'write', paths } : null, o.cwd) === 'allow') return { decision: 'accept' }
    // `grantRoot` asks to write outside the folder by definition; paths
    // Codex named no tracked change for could be anywhere. Either one is a
    // reach for the rule, not a path inside the folder.
    const reaches = p?.grantRoot
      ? String(p.grantRoot)
      : paths?.length
        ? reachesOf({ op: 'write', paths }, o.cwd)
        : '(unknown paths)'
    return command(p, 'Edit', p?.reason || 'Change files', p?.grantRoot ? { folder: p.grantRoot } : {}, reaches)
  })
  // An MCP server's question. Codex asks this way before an MCP tool call;
  // a form with fields or a link to open has nothing an approval can fill.
  o.rpc.handle('mcpServer/elicitation/request', async (p: any) => {
    const fields = Object.keys(p?.requestedSchema?.properties ?? {})
    if (p?.mode !== 'form' || fields.length) {
      log(`declined ${p?.serverName}'s ${p?.mode} request: ${p?.message}`)
      return { action: 'decline', content: null, _meta: null }
    }
    const meta = p?._meta ?? {}
    const tool = typeof meta.tool_name === 'string' ? `mcp__${p.serverName}__${meta.tool_name}` : `mcp__${p.serverName}`
    const input = meta.tool_params && typeof meta.tool_params === 'object' ? meta.tool_params : {}
    chunks.flush()
    const b = await o.ask({ tool, description: p?.message ?? '', input, folder: o.cwd })
    return b !== 'deny' ? { action: 'accept', content: {}, _meta: null } : { action: 'decline', content: null, _meta: null }
  })

  async function start(): Promise<string> {
    const init = await o.rpc.request('initialize', { clientInfo: { name: 'ttyl', title: 'ttyl', version: o.version } })
    o.rpc.notify('initialized')
    socket = o.toolsSocket && hasSocketProxy(init?.userAgent) ? o.toolsSocket : undefined
    if (o.toolsSocket && !socket) log(`\`ttyl handoff\` is off in this Codex's shell: it needs Codex ${PROXY_SINCE.join('.')} or later (${init?.userAgent})`)
    const policy = codexPolicy(mode, o.writableRoots, socket)
    const base = {
      cwd: o.cwd,
      approvalPolicy: policy.approvalPolicy,
      approvalsReviewer: policy.approvalsReviewer,
      // Codex starts the proxy only for a thread that starts with the network on.
      // A turn that turns it on later gets no proxy, and every socket and host.
      // So with a socket the thread starts writable, and each turn sets the mode's sandbox.
      sandbox: mode === 'plan' && !socket ? 'read-only' : 'workspace-write',
      config: codexConfig(o.mcpServers ?? {}, o.shellEnv, socket, log),
      ...(o.model ? { model: o.model } : {}),
    }
    const saved = existsSync(threadFile) ? readFileSync(threadFile, 'utf8').trim() : ''
    if (saved) {
      try {
        const r = await codexRequest(o.rpc, 'thread/resume', { threadId: saved, ...base })
        o.nativeId?.(r.thread.id)
        return r.thread.id
      } catch (e) {
        if (e instanceof ModelAccessDenied) throw e
        log(`couldn't resume ${saved}, starting fresh: ${(e as Error).message}`)
      }
    }
    const r = await codexRequest(o.rpc, 'thread/start', { ...base, developerInstructions: o.instructions })
    writeFileSync(threadFile, r.thread.id, { mode: 0o600 })
    o.nativeId?.(r.thread.id)
    return r.thread.id
  }

  /** Begins starting the thread (process, initialize, thread); a turn awaits the same promise. */
  function begin(): Promise<string> {
    if (!thread) {
      const began = Date.now()
      const p = start()
      thread = p
      p.then(
        () => {
          up = true
          log(`thread ready in ${Date.now() - began} ms`)
        },
        () => {
          if (thread === p) thread = null
        },
      )
    }
    return thread
  }

  return {
    warm() {
      begin().catch((e) => log(`couldn't start early: ${(e as Error).message}`))
    },
    async turn(input) {
      const threadId = await begin()
      const done = new Promise<TurnResult>((resolve) => (turn = { id: null, texts: [], done: resolve }))
      const policy = codexPolicy(mode, o.writableRoots, socket)
      const r = await codexRequest(o.rpc, 'turn/start', {
        threadId,
        input: inputs(input),
        approvalPolicy: policy.approvalPolicy,
        approvalsReviewer: policy.approvalsReviewer,
        sandboxPolicy: policy.sandboxPolicy,
        ...(o.model ? { model: o.model } : {}),
        ...(codexEffort(effort) ? { effort: codexEffort(effort) } : {}),
      })
      const id: string = r.turn.id
      if (turn) {
        turn.id = id
        const t = early.get(id)
        early.clear()
        if (t) finish(t)
      }
      return done
    },
    async compact() {
      const threadId = await begin()
      const done = new Promise<TurnResult>((resolve) => (turn = { id: null, texts: [], done: resolve, compaction: true }))
      try {
        await o.rpc.request('thread/compact/start', { threadId })
      } catch (e) {
        // A Codex without it: the turn fails, and the next one starts clean.
        turn = null
        throw e
      }
      return done
    },
    async interrupt() {
      const t = turn
      const threadId = thread && (await thread)
      if (t?.id && threadId) await o.rpc.request('turn/interrupt', { threadId, turnId: t.id })
    },
    async steer(input) {
      const t = turn
      const threadId = thread && (await thread)
      if (!t?.id || !threadId) return false
      try {
        await o.rpc.request('turn/steer', { threadId, input: inputs(input), expectedTurnId: t.id })
        return true
      } catch (e) {
        log(`steer refused: ${(e as Error).message}`)
        return false
      }
    },
    settings(e, m) {
      effort = e
      mode = m
    },
    close() {
      o.rpc.close()
    },
  }
}
