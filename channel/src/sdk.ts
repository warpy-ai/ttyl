// One mate driven by the official Agent SDK, headless, inside the app (no
// terminal). Speaks the same hub protocol as the channel, so ttyld treats
// both engines alike (docs/SPEC.md, "Engine modes").
//
// Auth depends on the profile's mode (docs/SPEC.md, rules 1 to 3):
// - subscription: the SDK runs the owner's own installed `claude` with their
//   normal environment, so Claude Code uses the login the owner made with
//   `claude auth login`. The worker never reads or passes that credential.
// - api_key: the Console API key from the profile's owner-only `.env` and
//   nothing else, with the SDK's own empty config folder so no plan login is
//   picked up. No query starts without a key.

import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { isAbsolute, join, relative, sep } from 'node:path'
import type {
  CanUseTool,
  SdkPluginConfig,
  McpServerConfig,
  Options,
  PermissionResult,
  Query,
  SDKMessage,
  SDKUserMessage,
} from '@anthropic-ai/claude-agent-sdk'
import { looseMode, parseEnv } from './env.ts'
import {
  TRUSTED_SENDERS,
  type Attachment,
  type Behavior,
  type Control,
  type EventMeta,
  type PermissionMode,
  type Request,
} from './protocol.ts'
import { record, sdkToolLines } from './journal.ts'
import { searchTracker } from './search.ts'
import { activitySender, activityTracker } from './activity.ts'
import { artifactsRule } from './agent-env.ts'
import { agentToHelper, agentTracker } from './subagents.ts'
import { backgroundSet, fileTail } from './background.ts'
import { memoryAccess, NO_MEMORY, type FileCall, type FileOp, type MemoryRoots } from './memory-access.ts'
import { acquireBuildSlot, isHeavyBuild, releaseBuildSlot } from './build-slot.ts'
import { ArgsSchemas, TOOLS, callTool, instructionsFor, isGitPush, memoryRules, toolContent, type Hub } from './tools.ts'

/** The bits of the SDK the worker uses; fakes in tests. */
export interface Sdk {
  query(params: { prompt: AsyncIterable<SDKUserMessage>; options: Options }): Query | AsyncIterable<SDKMessage>
  createSdkMcpServer: typeof import('@anthropic-ai/claude-agent-sdk').createSdkMcpServer
  tool: typeof import('@anthropic-ai/claude-agent-sdk').tool
}

export interface ProfileConfig {
  mode: 'subscription' | 'api_key'
  model?: string
}

/** A plugin every mate loads (crates/ttyld/src/core/plugins.rs). */
export interface PluginEntry {
  name: string
  path: string
}

/**
 * Reads ttyld's `plugins.json`: the plugins switched on (an entry without
 * `enabled` is on). Nothing when it is absent or broken.
 */
export function readPlugins(path: string | undefined): PluginEntry[] {
  if (!path || !existsSync(path)) return []
  try {
    const raw = JSON.parse(readFileSync(path, 'utf8')) as { plugins?: unknown }
    if (!Array.isArray(raw.plugins)) return []
    return raw.plugins.flatMap((p) => {
      const e = p as Partial<PluginEntry> & { enabled?: unknown }
      return typeof e.name === 'string' && typeof e.path === 'string' && e.enabled !== false && existsSync(e.path)
        ? [{ name: e.name, path: e.path }]
        : []
    })
  } catch {
    return []
  }
}

/**
 * The slash command a message starts with, when the session should run it
 * as one: plugin commands (`/huddle:unslop …`) and any command the session
 * listed when it started. Anything else is ordinary text.
 */
/**
 * Claude Code's own commands, known before a session lists its commands.
 * A session lists them only once it reads its first message, so without
 * these a `/compact` sent first after a restart would reach the model as text.
 */
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const
type EffortLevel = (typeof EFFORTS)[number]

/**
 * Claude's thinking as it streams. Newer models leave the text out of the
 * stream unless asked ("omitted": the box said Thinking and showed the
 * reasoning only at the end), and only they take the adaptive setting; an
 * older or unknown model keeps its default.
 */
export function thinkingFor(model: string | undefined): { type: 'adaptive'; display: 'summarized' } | null {
  const m = (model ?? '').toLowerCase()
  const legacy = /claude-3|(opus|sonnet|haiku)-4(-[0-5])?(-\d{8})?([@:\[]|-v\d|$)/.test(m)
  const modern = !legacy
  return modern ? { type: 'adaptive', display: 'summarized' } : null
}

/** ttyl's permission modes in Claude Code's words. Full access is never offered. */
export function sdkMode(m: PermissionMode): 'default' | 'acceptEdits' | 'plan' | 'auto' {
  return m === 'accept_edits' ? 'acceptEdits' : m === 'plan' ? 'plan' : m === 'auto' ? 'auto' : 'default'
}

export const BUILTIN_COMMANDS = [
  'clear',
  'compact',
  'context',
  'goal',
  'effort',
  'model',
  'fast',
  'usage',
  'init',
  'review',
  'security-review',
  'recap',
  'rename',
  'autocompact',
] as const

export function slashCommand(content: string, known: ReadonlySet<string>): string | null {
  const m = /^\/([A-Za-z0-9][\w.-]*(?::[\w.-]+)?)(?:\s|$)/.exec(content.trimStart())
  if (!m) return null
  const name = m[1]
  return name.includes(':') || known.has(name) ? name : null
}

/** Reads `ttyl.json` from a profile; subscription mode when absent. */
export function readProfileConfig(profileDir: string): ProfileConfig {
  const path = join(profileDir, 'ttyl.json')
  if (!existsSync(path)) return { mode: 'subscription' }
  const raw = JSON.parse(readFileSync(path, 'utf8')) as Partial<ProfileConfig>
  return {
    mode: raw.mode === 'api_key' ? 'api_key' : 'subscription',
    ...(typeof raw.model === 'string' && raw.model ? { model: raw.model } : {}),
  }
}

export const KEY_FILE = '.env'

export type KeyLookup = { ok: true; key: string } | { ok: false; why: string }

/** How a query authenticates: the owner's Claude Code login, or a Console key. */
export type Auth = { kind: 'plan' } | { kind: 'key'; key: string }

/** A key saved in Settings → Profiles: ttyld reads it from the Keychain and passes it here. */
export const KEY_VAR = 'TTYL_ANTHROPIC_API_KEY'

/**
 * The profile's Console key: the one ttyld passes in {@link KEY_VAR}, else
 * ANTHROPIC_API_KEY from the profile's `.env`. The file must be readable
 * only by its owner, like every secret ttyl keeps.
 */
export function readApiKey(
  profileDir: string,
  env: Record<string, string | undefined> = process.env,
  platform: NodeJS.Platform = process.platform,
): KeyLookup {
  const saved = env[KEY_VAR]?.trim()
  if (saved) return { ok: true, key: saved }
  const path = join(profileDir, KEY_FILE)
  if (!existsSync(path)) return { ok: false, why: `add ANTHROPIC_API_KEY to ${path}` }
  if (looseMode(path, platform) !== null) return { ok: false, why: `${path} must be readable only by you (chmod 600)` }
  const key = parseEnv(readFileSync(path, 'utf8')).ANTHROPIC_API_KEY
  if (!key) return { ok: false, why: `add ANTHROPIC_API_KEY to ${path}` }
  return { ok: true, key }
}

function savedCommands(path: string): string[] {
  try {
    const v = JSON.parse(readFileSync(path, 'utf8'))
    return Array.isArray(v) ? v.filter((n): n is string => typeof n === 'string') : []
  } catch {
    return []
  }
}

const attr = (v: string) => v.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')

/** Formats an event the way Claude Code shows a channel notification. */
export function channelTag(content: string, meta: EventMeta): string {
  const attrs = Object.entries(meta)
    .filter(([k, v]) => v !== undefined && v !== null && k !== 'sender' && /^[A-Za-z0-9_]+$/.test(k))
    .map(([k, v]) => ` ${k}="${attr(String(v))}"`)
    .join('')
  return `<channel source="ttyl"${attrs}>\n${content}\n</channel>`
}

/** Largest image sent inline (the API's limit per image); bigger ones go by path. */
export const MAX_INLINE_IMAGE = 5 * 1024 * 1024
const IMAGE_TYPES: Record<string, 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp'> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
}

type ImageBlock = {
  type: 'image'
  source: { type: 'base64'; media_type: (typeof IMAGE_TYPES)[string]; data: string }
}

/**
 * The attached images as image blocks for the model. One that is missing,
 * too big or not a known type is left out; the mate still has its path.
 */
export function imageBlocks(attachments: Attachment[], log?: (m: string) => void): ImageBlock[] {
  const out: ImageBlock[] = []
  for (const a of attachments) {
    if (a.kind !== 'image') continue
    const media = IMAGE_TYPES[a.path.split('.').pop()?.toLowerCase() ?? '']
    try {
      if (!media || statSync(a.path).size > MAX_INLINE_IMAGE) continue
      out.push({ type: 'image', source: { type: 'base64', media_type: media, data: readFileSync(a.path).toString('base64') } })
    } catch (e) {
      log?.(`couldn't read attached image ${a.path}: ${(e as Error).message}`)
    }
  }
  return out
}

/** Claude Code's file tools: what each does, and the input naming its path. */
const FILE_TOOLS: Record<string, [FileOp, string]> = {
  Read: ['read', 'file_path'],
  Glob: ['read', 'path'],
  Grep: ['read', 'path'],
  Write: ['write', 'file_path'],
  Edit: ['write', 'file_path'],
  MultiEdit: ['write', 'file_path'],
  NotebookEdit: ['write', 'notebook_path'],
}

/** A Claude Code tool call on files, for the memory rule (memory-access.ts). */
export function claudeFileCall(tool: string, input: unknown): FileCall | null {
  const spec = Object.hasOwn(FILE_TOOLS, tool) ? FILE_TOOLS[tool] : null
  const i = (input ?? {}) as Record<string, unknown>
  const path = spec && i[spec[1]]
  if (!spec || typeof path !== 'string' || !path) return null
  // A pattern that starts at / or climbs out reaches past its folder.
  const pattern = i.pattern
  if (tool === 'Glob' && (typeof pattern !== 'string' || isAbsolute(pattern) || pattern.split('/').includes('..'))) return null
  return { op: spec[0], paths: [path] }
}

/** The file a call would write, for the ask's Changes row. */
export function writePathOf(call: FileCall | null): string | undefined {
  return call?.op === 'write' ? call.paths[0] : undefined
}

/** The first of the call's paths, resolved, that reaches past `folder` (the ask's Reaches row). */
export function reachesOf(call: FileCall | null, folder: string): string | undefined {
  for (const path of call?.paths ?? []) {
    const resolved = isAbsolute(path) ? path : join(folder, path)
    const rel = relative(folder, resolved)
    if (rel === '..' || rel.startsWith(`..${sep}`)) return resolved
  }
  return undefined
}

/** Text for the app's approval card. Plain text only (rule 8). */
export function describeTool(toolName: string, input: Record<string, unknown>, title?: string): string {
  if (title) return title
  const s = (k: string) => (typeof input[k] === 'string' ? (input[k] as string) : '')
  switch (toolName) {
    case 'Bash':
      return s('description') || 'Run a command'
    case 'Write':
      return `Write ${s('file_path')}`
    case 'Edit':
    case 'MultiEdit':
      return `Edit ${s('file_path')}`
    case 'WebFetch':
      return `Fetch ${s('url')}`
    default:
      return `Use ${toolName}`
  }
}

/** The most of a call's input an approval card carries. */
const PREVIEW_MAX = 20_000

/**
 * The approval card's text: the command, or the input as JSON. Allow runs
 * all of it, so past PREVIEW_MAX the card says how much it leaves out.
 */
export function preview(input: Record<string, unknown>): string {
  const text = typeof input.command === 'string' ? input.command : JSON.stringify(input)
  if (text.length <= PREVIEW_MAX) return text
  // Half an emoji is text ttyld can't read, and it would drop the card.
  const end = /[\uD800-\uDBFF]/.test(text[PREVIEW_MAX - 1]!) ? PREVIEW_MAX - 1 : PREVIEW_MAX
  return `${text.slice(0, end)}\n… ${(text.length - end).toLocaleString('en-US')} more characters not shown`
}

/** Letters that are easy to tell apart, like the channel's request ids. */
const ID_LETTERS = 'abcdefghijkmnopqrstuvwxyz'
function requestId(): string {
  let id = ''
  for (let i = 0; i < 5; i++) id += ID_LETTERS[Math.floor(Math.random() * ID_LETTERS.length)]
  return id
}

interface Turn {
  msgId: string
  content: string
  meta: EventMeta
  replied: boolean
  attachments?: Attachment[]
  /** The owner stopped it: it ends without a reply. */
  stopped?: boolean
  /** The owner's stop ended its background commands; any it starts later stop when it ends. */
  dropBackground?: boolean
  /** The slash command it ran, when it was one. */
  command?: string
  /** Sent to the SDK with the message, and echoed on the result that answers it. */
  uuid?: string
  /** Messages the owner steered into this turn while it ran. */
  steered?: Turn[]
  /** Timestamps for turn latency tracing (#476 / #474). */
  deliveredAt?: number
  refreshMs?: number
  /** When this turn's message went to Claude Code. */
  fedAt?: number
  firstEventAt?: number
  /** Uuids sent for this turn that no result has answered yet. */
  pending?: Set<string>
  /** A result that came while steered messages were still unanswered. */
  held?: { text: string | null; error: string | null }
  /** Background command endings it took up (src/background.ts): their msg ids. */
  events?: string[]
  /** Claude Code started it itself, for background work that ended. */
  selfStarted?: boolean
  /** ttyld asked for it: a `/compact` of its own, with no reply. */
  compaction?: boolean
  /** Claude said or did something in it, beyond an error. */
  worked?: boolean
  /** It failed for want of a sign-in and ran again on a fresh Claude Code. */
  retried?: boolean
}

/** What to say when a command finished without output of its own. */
export function commandDone(name: string): string {
  if (name === 'clear') return 'Cleared. The next message starts a fresh conversation.'
  return `Ran /${name}.`
}

/** How long an interrupted turn gets to wind down before the query is aborted. */
export const STOP_GRACE_MS = 10_000

/**
 * How long the next message waits for the turn Claude Code starts by itself
 * when a background command ends with no turn to take it up. It starts
 * within a second or two (measured: 0.1 to 1.5 s).
 */
export const WAKE_GRACE_MS = 5_000

/** The exit code in a task notification's summary, e.g. "completed (exit code 0)". */
export function exitCode(summary: string): number | undefined {
  const m = /exit code (-?\d+)/.exec(summary)
  return m ? Number(m[1]) : undefined
}

export interface WorkerOptions {
  hub: Hub
  sdk: Sdk
  profileDir: string
  workspace: string
  /** Git folders behind the mate's worktrees, where its commits are written. */
  addDirs?: string[]
  /** The model the mate picked in the app; overrides the profile's. */
  model?: string
  /** The SDK's own config folder (CLAUDE_CONFIG_DIR) and session file. */
  home: string
  /** Read on each start so a key added later is picked up. */
  apiKey?: () => KeyLookup
  /**
   * The owner's installed Claude Code, for subscription mode. API-key
   * profiles use it too when the SDK's own CLI isn't installed, as in the
   * release app, which bundles the channel without it. Absent, the SDK
   * finds `claude` itself.
   */
  claudePath?: string
  /**
   * The profile's connectors and integrations, with fresh headers. Read when
   * a query starts and again before each turn, so refreshed tokens reach
   * the SDK.
   */
  mcpServers?: () => Record<string, McpServerConfig>
  /**
   * The plugins every mate shares. Read when a query starts and before each
   * turn: when the list changed, the session restarts (resuming the
   * conversation) so added plugins load and removed ones are gone.
   */
  plugins?: () => PluginEntry[]
  /** For a helper: the Claude Code agent it runs as (TTYL_AGENT_TYPE). */
  agentType?: string
  /** The owner's ttyl language (TTYL_LOCALE in the env file), for the language rule. */
  locale?: string
  /** The environment passed to the SDK, before ttyl adds its own keys. */
  baseEnv?: Record<string, string | undefined>
  /** The memory folders it reads or writes without asking (memory-access.ts). */
  memory?: MemoryRoots
  /** {@link WAKE_GRACE_MS}; for tests. */
  wakeGraceMs?: number
  log?(msg: string): void
}

export interface Worker {
  /** An event from ttyld, with anything the owner attached. */
  deliver(content: string, meta: EventMeta, attachments?: Attachment[]): void
  /** An approval verdict from the app. */
  verdict(requestId: string, behavior: Behavior): void
  /** The owner stopped the turn, or changed what waits behind it. */
  control(frame: Control): void
  /**
   * Starts the agent session before the first message, so a message
   * finds it ready instead of waiting for the agent to boot. Idempotent.
   */
  warm(): void
  /** Resolves once every queued turn has finished. For tests. */
  idle(): Promise<void>
  close(): void
}

/** What Claude Code says when the session it was asked to resume is gone. */
const GONE = /No conversation found with session ID/

/** Variables the SDK may see. Everything else, plan tokens included, stays out. */
const PASS_ENV = [
  'PATH',
  'HOME',
  'USER',
  'LANG',
  'LC_ALL',
  'TMPDIR',
  'SHELL',
  'TERM',
  'TTYL_ARTIFACTS',
  'TTYL_PROJECT_MEMORY',
  'TTYL_MATE_MEMORY',
]

export function sdkEnv(
  base: Record<string, string | undefined>,
  auth: Auth,
  home: string,
): Record<string, string> {
  const env: Record<string, string> = {}
  for (const k of PASS_ENV) if (base[k]) env[k] = base[k]!
  // Without it Claude Code reads no additional directory's CLAUDE.md: not
  // the profile's persona when the session runs outside the profile, not
  // the memory indexes.
  env.CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD = '1'
  if (auth.kind === 'key') {
    env.ANTHROPIC_API_KEY = auth.key
    env.CLAUDE_CONFIG_DIR = join(home, 'config')
  }
  // Plan mode: Claude Code finds the owner's own login in its usual place.
  // No key or token is passed, so a stray ANTHROPIC_API_KEY can't take over.
  return env
}

export function createWorker(o: WorkerOptions): Worker {
  const log = (m: string) => o.log?.(m)
  const lookupKey = o.apiKey ?? (() => readApiKey(o.profileDir))
  const sessionFile = join(o.home, 'session')
  /** The running query resumes a saved session it hasn't started yet, and Claude Code said it's gone. */
  let resuming = false
  /** The session ID currently active in the worker (or being resumed). */
  let currentSessionId = ''
  /** The running total the SDK last reported: its `total_cost_usd` is cumulative for the session. */
  let lastTotalCost = 0
  /** The last total, kept beside the session: a resumed query's first total may or may not hold the earlier turns. */
  const costFile = join(o.home, 'session-cost')
  let gone = false
  /** The turn's last message from Claude Code was its error for having no login. */
  let signedOut = false
  /** Counts queries; a query's prompts stop once a newer one starts. */
  let generation = 0
  const inbox: Turn[] = []
  let wake: (() => void) | null = null
  let current: Turn | null = null
  let turnDone: (() => void) | null = null
  /** Steered messages waiting to be handed to the running turn. */
  const steers: Turn[] = []
  let poke: (() => void) | null = null
  let running: Promise<void> | null = null
  let abort: AbortController | null = null
  let closed = false
  /** Telling the person a key is missing. */
  let telling: Promise<void> | null = null
  const idleWaiters: (() => void)[] = []
  /** The running query, its mate server and the outside servers it got. */
  let activeQuery: Query | null = null
  /** The running query, when it can take new settings mid-session. */
  let tunable: Partial<Pick<Query, 'applyFlagSettings' | 'setPermissionMode'>> | null = null
  /** The running query, when it can interrupt a turn. */
  let interruptible: Pick<Query, 'interrupt'> | null = null
  /** The running query, when it can stop a task (a background shell). */
  let stoppable: Pick<Query, 'stopTask'> | null = null
  let ttylServer: McpServerConfig | null = null
  let outsideJson = ''
  /** The plugins the running query loaded, and its slash commands. */
  let pluginsJson = ''
  /** Last session's commands, kept so the first message after a restart can be one. */
  const commandsFile = join(o.home, 'commands.json')
  let listed = savedCommands(commandsFile)
  let commands = new Set<string>([...BUILTIN_COMMANDS, ...listed])
  /** The owner's effort level and permission mode for this mate. */
  let effort: EffortLevel | null = null
  let mode: PermissionMode = 'ask'
  /** The queue ttyld last heard about, so unchanged ones aren't sent again. */
  let reportedQueue = '[]'
  let reportedCommands = false
  /** The session ids ttyld has heard of from this worker. */
  const reportedIds = new Set<string>()
  /** The conversation's size after the main session's latest request this turn. */
  let context: number | null = null
  /** What a compaction this turn left of the conversation, in tokens. */
  let compactedTo: number | null = null

  // Background commands (src/background.ts). Claude Code reports each shell
  // it runs as a task; one in the background that is still running when its
  // turn ends goes in the set. When it ends, Claude Code shows the model on
  // its next request, or starts a turn of its own for it right away.
  /** The main session's shell tasks that haven't ended, by task id. */
  const shells = new Map<string, { command: string; startedAt: number; background: boolean }>()
  /** Bash commands by tool call id, until their task starts. */
  /** The build slot each running heavy Bash call holds, by its tool use id (#825). */
  const buildSlots = new Map<string, string>()
  /** The shell task each Bash call started, so a slot held for a background shell is found when it ends. */
  const toolTask = new Map<string, string>()
  const taskTool = new Map<string, string>()
  const bashCalls = new Map<string, string>()
  const bg = backgroundSet((r) => o.hub.request(r), log)
  /** Endings no turn has taken up yet, by msg id with their text. */
  const unheard = new Map<string, string>()
  /** The next message waits for the turn Claude Code starts for them, until this goes off. */
  let hold: ReturnType<typeof setTimeout> | null = null
  const wakeGrace = o.wakeGraceMs ?? WAKE_GRACE_MS
  /** The mate's id, from the messages it gets. */
  let mateId = ''

  // Approvals: while one is open, other frames wait, because ttyld takes
  // any other frame as a sign the prompt was answered elsewhere.
  const approvals = new Map<string, (b: Behavior) => void>()
  let gate: Promise<void> = Promise.resolve()
  let openGate: (() => void) | null = null

  const hub: Hub = {
    async request(req) {
      await gate
      return o.hub.request(req)
    },
    async publish(req) {
      await gate
      return o.hub.publish(req)
    },
    async preview(req) {
      await gate
      return o.hub.preview(req)
    },
    async browser(req) {
      await gate
      if (!o.hub.browser) throw new Error('the browser is not available here')
      return o.hub.browser(req)
    },
    async call(req) {
      await gate
      if (!o.hub.call) throw new Error('calls are not available here')
      return o.hub.call(req)
    },
    send: (f) => o.hub.send(f),
  }

  // The running turn, live in the box (src/activity.ts). Gated like the
  // tools, so its frames wait behind an open approval; never awaited.
  const activity = activityTracker(activitySender(hub, log))

  const tools = TOOLS.map((t) =>
    o.sdk.tool(
      t.name,
      t.description,
      ArgsSchemas[t.name].shape,
      async (args: unknown) => {
        try {
          const answer = await callTool(hub, o.workspace, t.name, args)
          if (t.name === 'reply' && current) current.replied = true
          if (t.name === 'pass' && current) current.replied = true
          return { content: toolContent(answer) }
        } catch (e) {
          return { content: [{ type: 'text' as const, text: (e as Error).message }], isError: true }
        }
      },
    ),
  )

  /** Whether the memory rule lets a file call run with no card (memory-access.ts). */
  const inMemory = (tool: string, input: unknown) =>
    memoryAccess(o.memory ?? NO_MEMORY, claudeFileCall(tool, input), o.workspace) === 'allow'

  const canUseTool: CanUseTool = async (toolName, input, opts) => {
    // Plan mode still asks for a memory write the PreToolUse hook allowed.
    if ((opts.mcpServer?.source === 'sdk' && opts.mcpServer.name === 'ttyl') || inMemory(toolName, input)) {
      return { behavior: 'allow', updatedInput: input }
    }
    const id = requestId()
    const answer = new Promise<Behavior>((resolve) => approvals.set(id, resolve))
    if (approvals.size === 1) gate = new Promise((r) => (openGate = r))
    const call = claudeFileCall(toolName, input)
    o.hub.send({
      type: 'permission_request',
      request_id: id,
      tool_name: toolName,
      description: describeTool(toolName, input, opts.title),
      input_preview: preview(input),
      folder: o.workspace,
      changes: writePathOf(call),
      reaches: reachesOf(call, o.workspace),
    })
    const onAbort = () => approvals.get(id)?.('deny')
    opts.signal.addEventListener('abort', onAbort, { once: true })
    const behavior = await answer
    opts.signal.removeEventListener('abort', onAbort)
    // Never ask the SDK to remember "always" itself: its own rule would
    // apply ahead of `canUseTool` on the next call, so it would skip the
    // `reaches` check ttyld's own rule (core.rs) already makes. ttyld's
    // rule covers every backend; this one only ever says allow or deny.
    const result: PermissionResult =
      behavior === 'deny'
        ? { behavior: 'deny', message: 'The person declined this in the ttyl app.' }
        : { behavior: 'allow', updatedInput: input }
    return result
  }

  /** When the latest message went to Claude Code, to time its init. */
  let fedAt = 0
  async function* prompts(mine: number, modelGeneration: number | undefined): AsyncGenerator<SDKUserMessage> {
    while (!closed && mine === generation) {
      // A turn Claude Code started itself runs to its end first, and so
      // does the one it is about to start for an ending no turn took up.
      const next = current || (unheard.size && hold) ? undefined : inbox.shift()
      if (!next) {
        await new Promise<void>((r) => (wake = r))
        wake = null
        continue
      }
      if (o.plugins && JSON.stringify(o.plugins()) !== pluginsJson) {
        // Plugins changed: end this query; `run` starts a fresh one that
        // resumes the conversation, with this turn still first in line.
        log('plugins changed; restarting the session')
        inbox.unshift(next)
        return
      }
      if (!next.compaction && hub.modelDispatch) {
        const waiting = inbox.filter((queued) => !queued.compaction).map((queued) => queued.msgId)
        if (!(await hub.modelDispatch(next.msgId, waiting))) {
          for (let i = inbox.length - 1; i >= 0; i--) {
            if (waiting.includes(inbox[i]!.msgId)) inbox.splice(i, 1)
          }
          reportQueue()
          continue
        }
      }
      if (modelGeneration !== hub.modelGeneration) {
        inbox.unshift(next)
        return
      }
      current = next
      if (!next.compaction) activity.begin(next.msgId)
      next.uuid = randomUUID()
      next.pending = new Set([next.uuid])
      reportQueue()
      const refreshStart = Date.now()
      await refreshServers()
      next.refreshMs = Date.now() - refreshStart
      fedAt = Date.now()
      next.fedAt = fedAt
      const done = new Promise<void>((r) => (turnDone = r))
      // The owner's slash command goes to Claude Code as typed, so it runs
      // the command; an unanswered turn still gets its reply (finishTurn).
      const m = next.meta
      const raw = next.command || (m.sender === 'owner' && m.kind === 'chat' && slashCommand(next.content, commands))
      if (raw) next.command = raw
      const text = raw ? next.content.trim() : channelTag(next.content, m)
      // Attached images reach the model as images; their paths are in the text too.
      const images = raw ? [] : imageBlocks(next.attachments ?? [], log)
      yield userMessage(next, text, images)
      // While the turn runs, steered messages join it: Claude Code takes a
      // 'next' message in between tool calls, or right after the turn.
      let over = false
      void done.then(() => {
        over = true
        poke?.()
      })
      while (!over) {
        const s = steers.shift()
        if (s) {
          s.uuid = randomUUID()
          next.pending?.add(s.uuid)
          ;(next.steered ??= []).push(s)
          yield userMessage(s, channelTag(s.content, s.meta), imageBlocks(s.attachments ?? [], log), 'next')
          continue
        }
        await new Promise<void>((r) => (poke = r))
        poke = null
      }
      // Steered after the turn ended: they wait in line like any other.
      if (steers.length) {
        inbox.unshift(...steers.splice(0))
        reportQueue()
      }
    }
  }

  function userMessage(
    turn: Turn,
    text: string,
    images: ImageBlock[],
    priority?: 'next',
  ): SDKUserMessage {
    turn.uuid ??= randomUUID()
    return {
      type: 'user',
      message: { role: 'user', content: images.length ? [{ type: 'text', text }, ...images] : text },
      parent_tool_use_id: null,
      uuid: turn.uuid as SDKUserMessage['uuid'],
      ...(priority ? { priority } : {}),
    }
  }

  function options(auth: Auth): Options {
    const settings = join(o.profileDir, '.claude/settings.json')
    const cfg = readProfileConfig(o.profileDir)
    const resume = existsSync(sessionFile) ? readFileSync(sessionFile, 'utf8').trim() : ''
    resuming = !!resume
    currentSessionId = resume
    // The first total of a resumed query counts from what was saved with the same session.
    lastTotalCost = resume ? readSavedCost(costFile, resume) : 0
    gone = false
    abort = new AbortController()
    const outside = o.mcpServers?.() ?? {}
    outsideJson = JSON.stringify(outside)
    // Always in the prompt, never behind tool search: every turn answers
    // with reply, and a deferred reply costs a ToolSearch round trip first.
    ttylServer = o.sdk.createSdkMcpServer({ name: 'ttyl', version: '0.1.0', tools, alwaysLoad: true })
    const thinking = thinkingFor(o.model || cfg.model)
    const plugins = o.plugins?.() ?? []
    pluginsJson = JSON.stringify(plugins)
    const env = sdkEnv(o.baseEnv ?? process.env, auth, o.home)
    return {
      cwd: o.workspace,
      additionalDirectories: [o.profileDir, ...(o.addDirs ?? [])],
      // `project` loads the profile's CLAUDE.md (persona and memory index).
      settingSources: ['project'],
      ...(existsSync(settings) ? { settings } : {}),
      systemPrompt: {
        type: 'preset',
        preset: 'claude_code',
        append: [instructionsFor(o.locale), ...artifactsRule(env.TTYL_ARTIFACTS), ...memoryRules(env, o.profileDir)].join(' '),
      },
      mcpServers: { ...outside, ttyl: ttylServer },
      ...(plugins.length
        ? { plugins: plugins.map((p): SdkPluginConfig => ({ type: 'local', path: p.path })) }
        : {}),
      // TodoWrite's list is the turn's plan in the app (src/activity.ts).
      // Claude Code leaves todo tools out for newer models unless one is
      // named here, and offers its Task tools instead of TodoWrite unless
      // CLAUDE_CODE_ENABLE_TASKS is false (see env below).
      allowedTools: [...TOOLS.map((t) => `mcp__ttyl__${t.name}`), 'TodoWrite'],
      // Questions go through reply with options, so the person sees them.
      disallowedTools: ['AskUserQuestion'],
      permissionMode: sdkMode(mode),
      ...(effort ? { effort } : {}),
      ...(thinking ? { thinking } : {}),
      canUseTool,
      // The box shows each subagent's transcript and a one-line summary.
      forwardSubagentText: true,
      // Text and thinking as they stream, so the box shows the turn live.
      includePartialMessages: true,
      ...(o.agentType ? { agent: o.agentType } : {}),
      hooks: {
        PreToolUse: [
          {
            // Its memory needs no card, ahead of the mode and auto mode's
            // classifier; anything else is left to Claude Code and canUseTool.
            matcher: Object.keys(FILE_TOOLS).join('|'),
            hooks: [
              async (input) => {
                if (input.hook_event_name !== 'PreToolUse' || !inMemory(input.tool_name, input.tool_input)) return {}
                return {
                  hookSpecificOutput: {
                    hookEventName: 'PreToolUse',
                    permissionDecision: 'allow',
                    permissionDecisionReason: 'A mate reads and writes its memory without approval in ttyl.',
                  },
                }
              },
            ],
          },
          {
            // Best effort (#561): a push never passes through ttyld, so only
            // a worker that has been told its claim is lost is stopped here.
            // request_merge and complete are the hard fence.
            matcher: 'Bash',
            hooks: [
              async (input) => {
                if (input.hook_event_name !== 'PreToolUse' || !o.hub.claimLost) return {}
                const cmd = (input.tool_input as { command?: unknown } | undefined)?.command
                if (!isGitPush(cmd)) return {}
                return {
                  hookSpecificOutput: {
                    hookEventName: 'PreToolUse',
                    permissionDecision: 'deny',
                    permissionDecisionReason:
                      'Your claim on this work is lost: someone else holds it now. Do not push; tell the person.',
                  },
                }
              },
            ],
          },
          {
            // A heavy build waits for a machine-wide slot (#825); it runs
            // anyway if ttyld can't say or the wait runs out.
            matcher: 'Bash',
            // The wait (20 min at most) must not be cut short by the hook's own limit.
            timeout: 25 * 60,
            hooks: [
              async (input, toolUseID, { signal }) => {
                if (input.hook_event_name !== 'PreToolUse') return {}
                const cmd = (input.tool_input as { command?: unknown } | undefined)?.command
                if (typeof cmd !== 'string' || !isHeavyBuild(cmd)) return {}
                const token = await acquireBuildSlot(hub, cmd, {
                  signal,
                  onWait: (running) => log(`build waits for a slot (${running} running): ${cmd.slice(0, 80)}`),
                })
                if (token && toolUseID) buildSlots.set(toolUseID, token)
                return {}
              },
            ],
          },
          {
            matcher: 'Agent|Task',
            hooks: [
              async (input) => {
                if (input.hook_event_name !== 'PreToolUse') return {}
                const reason = await agentToHelper(input.tool_name, input.tool_input, !!input.agent_id, (h) =>
                  hub.request({ type: 'start_helper', ...h }),
                )
                if (!reason) return {}
                return {
                  hookSpecificOutput: {
                    hookEventName: 'PreToolUse',
                    permissionDecision: 'deny',
                    permissionDecisionReason: reason,
                  },
                }
              },
            ],
          },
        ],
        // The slot goes back when the command ends, however it ended.
        ...Object.fromEntries(
          (['PostToolUse', 'PostToolUseFailure'] as const).map((ev) => [
            ev,
            [
              {
                matcher: 'Bash',
                hooks: [
                  async (input: { tool_input?: unknown }, toolUseID: string | undefined) => {
                    const token = toolUseID ? buildSlots.get(toolUseID) : undefined
                    if (!toolUseID || !token) return {}
                    // A shell in the background runs on: its slot goes back when it ends.
                    const task = toolTask.get(toolUseID)
                    const background =
                      (input.tool_input as { run_in_background?: unknown } | undefined)?.run_in_background === true ||
                      (task !== undefined && shells.get(task)?.background === true)
                    if (background && ev === 'PostToolUse') return {}
                    buildSlots.delete(toolUseID)
                    if (task) taskTool.delete(task)
                    toolTask.delete(toolUseID)
                    await releaseBuildSlot(hub, token)
                    return {}
                  },
                ],
              },
            ],
          ]),
        ),
      },
      agentProgressSummaries: true,
      env: { ...env, CLAUDE_CODE_ENABLE_TASKS: 'false' },
      ...(o.claudePath && (auth.kind === 'plan' || !hasBundledCli())
        ? { pathToClaudeCodeExecutable: o.claudePath }
        : {}),
      abortController: abort,
      ...(o.model || cfg.model ? { model: o.model || cfg.model } : {}),
      ...(resume ? { resume } : {}),
      stderr: (d) => {
        if (GONE.test(d)) gone = true
        log(d.trimEnd())
      },
    }
  }

  /** New settings reach the running session at once; a new one starts with them. */
  function applySettings(e: string | null, m: PermissionMode) {
    const nextEffort = e && (EFFORTS as readonly string[]).includes(e) ? (e as EffortLevel) : null
    const effortChanged = nextEffort !== effort
    const modeChanged = m !== mode
    effort = nextEffort
    mode = m
    const q = tunable
    if (!q) return
    if (effortChanged && typeof q.applyFlagSettings === 'function') {
      q.applyFlagSettings({ effortLevel: effort }).catch((err) => log(`effort change failed: ${err}`))
    }
    if (modeChanged && typeof q.setPermissionMode === 'function') {
      q.setPermissionMode(sdkMode(mode)).catch((err) => log(`permission mode change failed: ${err}`))
    }
  }

  /**
   * Tells ttyld which owner messages wait behind the running turn, and any
   * dropped on its request. Not gated: it is no answer to an approval.
   */
  function reportQueue(dropped: string[] = []) {
    // A compaction ttyld asked for waits too, but it is no message.
    const waiting = inbox.filter((t) => !t.compaction).map((t) => t.msgId)
    const json = JSON.stringify(waiting)
    if (json === reportedQueue && !dropped.length) return
    reportedQueue = json
    o.hub
      .request({ type: 'queue', waiting, ...(dropped.length ? { dropped } : {}) })
      .catch((e) => log(`queue report failed: ${e}`))
  }

  /**
   * Stops every shell the session runs in the background: an interrupt
   * leaves them running. Endings no turn took up go too, answered.
   */
  function stopShells() {
    const q = stoppable
    for (const [id, s] of shells) {
      if (!s.background && !bg.has(id)) continue
      shells.delete(id)
      q?.stopTask(id).catch((e) => log(`stopping ${id} failed: ${(e as Error).message}`))
    }
    bg.drop([...unheard.keys()])
    unheard.clear()
    release()
  }

  /**
   * Ends the running turn early; it finishes without a reply. Unless
   * `keepBackground` (send now, a wrap-up out of time), what the session
   * left running in the background stops too.
   */
  function stop(keepBackground: boolean) {
    if (!keepBackground) {
      stopShells()
      if (current) current.dropBackground = true
    }
    const turn = current
    if (!turn || turn.stopped) return
    turn.stopped = true
    log('stopped by the owner')
    // Open approvals end as denied; ttyld clears its cards itself.
    for (const [, resolve] of approvals) resolve('deny')
    approvals.clear()
    openGate?.()
    openGate = null
    const q = interruptible
    const hardStop = () => {
      if (current === turn) abort?.abort()
    }
    if (q) {
      q.interrupt().catch((e) => {
        log(`interrupt failed: ${(e as Error).message}`)
        hardStop()
      })
      setTimeout(hardStop, STOP_GRACE_MS).unref?.()
    } else hardStop()
  }

  /**
   * A result came. With steered messages that Claude Code ran as a turn of
   * their own, the turn ends at the result that answers the last of them.
   */
  async function onResult(text: string | null, error: string | null, answered: string[] | undefined) {
    const turn = current
    const known = turn?.pending && answered?.filter((u) => turn.pending!.has(u))
    if (turn && known?.length) {
      for (const u of known) turn.pending!.delete(u)
      if (turn.pending!.size > 0) {
        turn.held = { text, error: error ?? turn.held?.error ?? null }
        return
      }
    }
    await finishTurn(text, error ?? turn?.held?.error ?? null)
  }

  async function finishTurn(text: string | null, error: string | null) {
    const turn = current
    current = null
    const done = turnDone
    turnDone = null
    if (turn?.deliveredAt) {
      const now = Date.now()
      const queueMs = turn.fedAt ? Math.max(0, turn.fedAt - turn.deliveredAt - (turn.refreshMs ?? 0)) : 0
      const firstMs = turn.firstEventAt ? Math.max(0, turn.firstEventAt - turn.deliveredAt) : null
      log(
        `turn ${turn.msgId}: queue=${queueMs}ms refresh=${turn.refreshMs ?? 0}ms${firstMs !== null ? ` first_event=${firstMs}ms` : ''} total=${now - turn.deliveredAt}ms`,
      )
    }
    // An answer the draft shows stays up until the reply is stored in its
    // place; the turn ends after it (#453).
    if (turn && !turn.replied && !turn.stopped && !error && text?.trim() && activity.handOver(text)) {
      turn.replied = true
      await hub.request({ type: 'reply', text: text.trim(), msg_id: turn.steered?.at(-1)?.msgId ?? turn.msgId }).catch((e) => log(`${e}`))
    }
    // Otherwise the steps fold away before the reply lands, so its text isn't shown twice.
    activity.end()
    // A turn Claude Code started with no ending of ours has nothing to answer.
    if (turn && !turn.replied && !turn.stopped && turn.msgId) {
      // The model answered without the reply tool, or the turn failed:
      // either way the person should hear back.
      const body = error
        ? `Something went wrong: ${error}`
        : text?.trim() || (turn.command ? commandDone(turn.command) : '')
      if (body) {
        // Answering the last steered message answers the ones before it too.
        const msgId = turn.steered?.at(-1)?.msgId ?? turn.msgId
        await hub.request({ type: 'reply', text: body, msg_id: msgId }).catch((e) => log(`${e}`))
      }
    }
    // What the turn left running, and the endings it took up.
    if (turn?.dropBackground) stopShells()
    else {
      for (const [id, s] of shells) {
        if (s.background && !bg.has(id)) bg.outlived({ id, command: s.command, started_at: s.startedAt })
      }
    }
    bg.report(turn?.events ?? [])
    // A Bash call that started no task by now never will (denied, say).
    bashCalls.clear()
    // An ending that came during its last request gets a turn of its own.
    if (unheard.size) holdForWake()
    done?.()
    wake?.()
    settle()
  }

  /** The next message waits a moment for Claude Code's own turn. */
  function holdForWake() {
    release()
    hold = setTimeout(() => {
      hold = null
      wake?.()
    }, wakeGrace)
    hold.unref?.()
  }

  function release() {
    if (hold) clearTimeout(hold)
    hold = null
  }

  /**
   * Follows the session's shells: a Bash call starts a task, which may run
   * in the background from the start or move there, and ends with a
   * notification. Only the main session's: a subagent's are its own.
   */
  function watchShells(m: SDKMessage) {
    if (m.type === 'assistant' && m.parent_tool_use_id === null) {
      for (const b of m.message.content) {
        if (b.type !== 'tool_use' || b.name !== 'Bash') continue
        const command = (b.input as { command?: unknown } | null)?.command
        if (typeof command === 'string') bashCalls.set(b.id, command)
      }
      return
    }
    if (m.type !== 'system') return
    if (m.subtype === 'task_started') {
      if (m.task_type !== 'local_bash' || m.parent_task_id) return
      const command = (m.tool_use_id && bashCalls.get(m.tool_use_id)) || m.description
      if (m.tool_use_id) {
        bashCalls.delete(m.tool_use_id)
        toolTask.set(m.tool_use_id, m.task_id)
        taskTool.set(m.task_id, m.tool_use_id)
      }
      shells.set(m.task_id, { command, startedAt: Date.now(), background: !!m.is_backgrounded })
    } else if (m.subtype === 'task_updated') {
      const s = shells.get(m.task_id)
      if (s && m.patch.is_backgrounded) s.background = true
    } else if (m.subtype === 'task_notification') {
      const tool = taskTool.get(m.task_id)
      if (tool) {
        taskTool.delete(m.task_id)
        toolTask.delete(tool)
        const held = buildSlots.get(tool)
        buildSlots.delete(tool)
        if (held) void releaseBuildSlot(hub, held)
      }
      if (!shells.delete(m.task_id)) return
      const ending = bg.end(m.task_id, { status: m.status, exit_code: exitCode(m.summary), tail: fileTail(m.output_file) })
      if (!ending) return
      unheard.set(ending.msgId, ending.text)
      if (!current) holdForWake()
    } else if (m.subtype === 'status' && m.status === 'requesting' && current && unheard.size) {
      // Claude Code shows the model what ended on its next request.
      ;(current.events ??= []).push(...unheard.keys())
      unheard.clear()
      // A turn of its own that started before the ending came runs under it.
      if (!current.msgId) {
        current.msgId = current.events[0]
        activity.begin(current.msgId)
      }
    }
  }

  /** Follows the main session's size: each request's usage, and what a compaction leaves. */
  function watchTokens(m: SDKMessage) {
    if (m.type === 'assistant' && m.parent_tool_use_id === null) {
      const size = contextOf(m.message.usage)
      if (size !== null) context = size
    } else if (m.type === 'system' && m.subtype === 'compact_boundary') {
      const meta = m.compact_metadata
      compactedTo = meta.post_tokens ?? 0
      context = null
      log(`compacted (${meta.trigger}): ${meta.pre_tokens} tokens to ${meta.post_tokens ?? 'unknown'}`)
    }
  }

  /**
   * Tells ttyld what the turn read and wrote, and what is left of the
   * conversation (core/compact.rs). Not gated: it is no answer to an approval.
   */
  function reportUsage(usage: unknown, totalCost?: number) {
    // Only a compaction asked for counts as one: Claude Code's own, mid-turn,
    // leaves an owner's turn an owner's turn.
    const asked = current?.compaction || current?.command === 'compact'
    const compaction = asked ? (compactedTo !== null ? 'done' : 'failed') : undefined
    const size = current?.command === 'clear' ? 0 : (context ?? compactedTo)
    const cost = costOfTurn(lastTotalCost, totalCost)
    if (typeof totalCost === 'number' && Number.isFinite(totalCost) && totalCost >= 0) {
      lastTotalCost = totalCost
      if (currentSessionId) writeSavedCost(costFile, currentSessionId, totalCost)
    }
    const frame = turnUsageFrame(usage, size, compaction, cost)
    context = null
    compactedTo = null
    if (frame) o.hub.request(frame).catch((e) => log(`usage report failed: ${e}`))
  }

  /** A compaction ttyld asked for: behind whatever runs, with no reply. */
  function compact() {
    inbox.push({
      msgId: '',
      content: '/compact',
      meta: { mate_id: mateId, msg_id: '', kind: 'system', sender: 'ttyld' },
      replied: false,
      command: 'compact',
      compaction: true,
    })
    wake?.()
    start()
  }

  /**
   * Claude Code started a turn with none of ours running: for background
   * work that ended. It runs like one of ours, live in the box under the
   * ending it takes up, and the next message waits for it.
   */
  function adoptTurn() {
    const events = [...unheard.keys()]
    unheard.clear()
    release()
    const msgId = events[0] ?? ''
    current = {
      msgId,
      content: '',
      meta: { mate_id: mateId, msg_id: msgId, kind: 'system', sender: 'ttyld' },
      replied: false,
      selfStarted: true,
      events,
    }
    if (msgId) activity.begin(msgId)
    reportQueue()
  }

  function settle() {
    if (!current && inbox.length === 0 && !telling) for (const w of idleWaiters.splice(0)) w()
  }

  /** Swaps in refreshed integration headers before a turn, if any changed. */
  async function refreshServers() {
    const q = activeQuery
    if (!o.mcpServers || !q || !ttylServer || typeof q.setMcpServers !== 'function') return
    const outside = o.mcpServers()
    const json = JSON.stringify(outside)
    if (json === outsideJson) return
    outsideJson = json
    try {
      await Promise.race([
        q.setMcpServers({ ...outside, ttyl: ttylServer }),
        new Promise((_, no) => setTimeout(() => no(new Error('timed out')), 5000)),
      ])
    } catch (e) {
      log(`couldn't refresh MCP servers: ${(e as Error).message}`)
    }
  }

  function noteSession(sessionId: string) {
    if (currentSessionId && sessionId !== currentSessionId) {
      lastTotalCost = 0
      rmSync(costFile, { force: true })
    }
    currentSessionId = sessionId
    writeFileSync(sessionFile, sessionId, { mode: 0o600 })
    reportId(sessionId)
  }

  async function run(auth: Auth) {
    const q = o.sdk.query({ prompt: prompts(++generation, hub.modelGeneration), options: options(auth) })
    activeQuery = 'setMcpServers' in q ? (q as Query) : null
    interruptible = typeof (q as Query).interrupt === 'function' ? (q as Query) : null
    stoppable = typeof (q as Query).stopTask === 'function' ? (q as Query) : null
    tunable = q as Partial<Query>
    // Web searches show in the mate's box as they run (src/search.ts).
    const searches = searchTracker()
    // Subagents show as chips in the box, with a panel per subagent (src/agents.ts).
    const agents = agentTracker()
    try {
      for await (const m of q as AsyncIterable<SDKMessage>) {
        for (const frame of searches(m)) {
          // Not awaited: a search note must never hold up the turn. Gated
          // like the tools, so it waits behind an open approval.
          hub.request(frame).catch((e) => log(`search note failed: ${e}`))
        }
        for (const frame of agents(m)) {
          hub.request(frame).catch((e) => log(`subagent note failed: ${e}`))
        }
        // Claude Code reports init at the start of every turn, its own too.
        if (m.type === 'system' && m.subtype === 'init' && !current) adoptTurn()
        if (current && !current.firstEventAt && (m.type === 'stream_event' || m.type === 'assistant')) {
          current.firstEventAt = Date.now()
        }
        watchShells(m)
        watchTokens(m)
        if (m.type === 'assistant' && m.parent_tool_use_id === null) signedOut = m.error === 'authentication_failed'
        if (m.type === 'assistant' && !m.error && current) current.worked = true
        activity.feed(m)
        // What it ran and changed, for a later switch to another agent.
        record(o.home, sdkToolLines(m))
        if (m.type === 'system' && m.subtype === 'init') {
          // Claude Code reports init only once it reads the first message,
          // so time it from that message, not from a warm start.
          log(`session init ${Date.now() - fedAt} ms after the first message`)
          noteSession(m.session_id)
          if (typeof m.model === 'string' && m.model) {
            o.hub.request({ type: 'model_applied', model: m.model }).catch((e) => log(`model report failed: ${e}`))
          }
          resuming = false
          const names = m.slash_commands ?? []
          const changed = JSON.stringify(listed) !== JSON.stringify(names)
          listed = names
          commands = new Set([...BUILTIN_COMMANDS, ...names])
          if (changed) writeFileSync(commandsFile, JSON.stringify(names), { mode: 0o600 })
          // The app offers them in the input bar's / menu. Not gated: it is
          // no answer to an approval.
          if (changed || !reportedCommands) {
            reportedCommands = true
            o.hub.request({ type: 'commands', names }).catch((e) => log(`commands report failed: ${e}`))
          }
        } else if (m.type === 'rate_limit_event') {
          // The plan's usage, for the meter in the app (docs/SPEC.md,
          // "Usage"). Claude Code tells us; we never ask Anthropic ourselves.
          const frame = rateLimitFrame(m.rate_limit_info)
          if (frame) hub.request(frame).catch((e) => log(`usage report failed: ${e}`))
        } else if (m.type === 'result') {
          if (resuming && (gone || (m.subtype !== 'success' && GONE.test(m.errors?.join(' ') ?? '')))) {
            startOver(m.subtype === 'success' ? '' : (m.errors?.join('; ') ?? ''))
            break
          }
          // /clear starts a new conversation: resume that one after a restart.
          if (m.session_id) {
            noteSession(m.session_id)
          }
          // The end of a turn Claude Code started itself, run while one of
          // ours was already on its way: that one isn't over.
          if (m.origin?.kind === 'task-notification' && current && !current.selfStarted) {
            log('a turn of its own for background work ended inside ours')
            continue
          }
          // A Claude Code started before the owner signed in, or while another
          // one renewed the login, can hold the old login: a fresh one reads
          // it again. Once, and only for a turn that had done nothing yet.
          if (signedOut && current && !current.worked && !current.retried && !current.steered && !current.selfStarted && !current.compaction) {
            log(`turn ${current.msgId}: Claude Code says it isn't signed in; asking a fresh one`)
            current.retried = true
            signedOut = false
            runAgain()
            break
          }
          reportUsage(m.usage, m.total_cost_usd)
          if (signedOut && current) await hub.request({ type: 'signed_out', msg_id: current.msgId }).catch((e) => log(`couldn't report the sign-in: ${e}`))
          signedOut = false
          const answered = m.user_message_uuids ?? (m.user_message_uuid ? [m.user_message_uuid] : undefined)
          if (m.subtype === 'success') await onResult(m.is_error ? null : m.result, m.is_error ? m.result : null, answered)
          else await onResult(null, m.errors?.join('; ') || m.subtype.replace(/_/g, ' '), answered)
        }
      }
    } catch (e) {
      const message = (e as Error).message
      if (!closed && resuming && (gone || GONE.test(message))) startOver(message)
      else if (!closed) {
        log(`query ended: ${message}`)
        await finishTurn(null, message)
      }
    } finally {
      running = null
      activeQuery = null
      interruptible = null
      stoppable = null
      tunable = null
      // A turn of Claude Code's own ends with it; so do its shells. An
      // ending no turn took up goes to the next session as a message.
      if (current?.selfStarted) await finishTurn(null, null)
      shells.clear()
      bashCalls.clear()
      bg.drop()
      inbox.unshift(
        ...[...unheard].map(([msgId, content]): Turn => ({
          msgId,
          content,
          meta: { mate_id: mateId, msg_id: msgId, kind: 'system', sender: 'ttyld' },
          replied: false,
          events: [msgId],
        })),
      )
      unheard.clear()
      release()
      // A turn queued while the query was failing starts a fresh one.
      if (!closed && inbox.length > 0) start()
    }
  }

  /**
   * Tells ttyld, once, about a session id this worker holds, so an import
   * never takes it for one of the owner's.
   * Not gated: it answers no approval.
   */
  function reportId(id: string) {
    if (reportedIds.has(id)) return
    reportedIds.add(id)
    o.hub.request({ type: 'native_id', agent: 'claude', id }).catch((e) => log(`session id report failed: ${e}`))
  }

  /**
   * The saved session is gone (its folder moved, or Claude Code pruned it):
   * forget it and run the turn again in a new session, so the mate never
   * stays broken. The query ends; `run` starts the next one.
   */
  function startOver(why: string) {
    log(`couldn't resume, starting fresh: ${why}`)
    rmSync(sessionFile, { force: true })
    rmSync(costFile, { force: true })
    currentSessionId = ''
    lastTotalCost = 0
    resuming = false
    runAgain()
  }

  /** Puts the running turn back first in line, for the query that `run` starts once this one ends. */
  function runAgain() {
    generation++
    if (current) {
      activity.end()
      if (!current.selfStarted) inbox.unshift(current)
      current = null
      const done = turnDone
      turnDone = null
      done?.()
    }
  }

  function start(warming = false) {
    if (running || closed) return
    if (readProfileConfig(o.profileDir).mode === 'subscription') {
      running = run({ kind: 'plan' })
      return
    }
    const k = lookupKey()
    // Warming without a key waits for a message, which then says what is missing.
    if (!k.ok && warming) return
    if (!k.ok) {
      // Never fall back to a plan login (rule 3): say what is missing.
      const turns = inbox.splice(0)
      telling = (async () => {
        await hub.request({ type: 'set_status', state: 'blocked', note: 'needs a console api key' }).catch(() => {})
        for (const t of turns) {
          await hub
            .request({
              type: 'reply',
              msg_id: t.msgId,
              text: `This profile runs in API-key mode and has no key yet: ${k.why}. Then send this again.`,
            })
            .catch((e) => log(`${e}`))
        }
      })().finally(() => {
        telling = null
        settle()
      })
      return
    }
    running = run({ kind: 'key', key: k.key })
  }

  return {
    warm() {
      start(true)
    },
    deliver(content, meta, attachments) {
      if (closed || !TRUSTED_SENDERS.has(meta.sender)) return
      mateId = meta.mate_id
      // One of its own endings, sent again after a reconnect (src/background.ts).
      if (bg.mine(meta.msg_id)) return bg.redelivered(meta.msg_id)
      inbox.push({ msgId: meta.msg_id, content, meta, replied: false, deliveredAt: Date.now(), ...(attachments?.length ? { attachments } : {}) })
      // Behind a running turn it waits, and the app shows it queued.
      if (current || unheard.size) reportQueue()
      wake?.()
      start()
    },
    control(frame) {
      if (closed) return
      if (frame.type === 'settings') {
        // ttyld sends them on each welcome: after a reconnect it forgot the list.
        bg.resend()
        return applySettings(frame.effort ?? null, frame.permission_mode)
      }
      if (frame.type === 'stop') return stop(!!frame.keep_background)
      if (frame.type === 'compact') return compact()
      if (frame.type === 'stop_subagent') {
        const q = activeQuery
        if (q && typeof q.stopTask === 'function') {
          q.stopTask(frame.task_id).catch((e) => log(`stopping subagent failed: ${(e as Error).message}`))
        }
        return
      }
      const i = inbox.findIndex((t) => t.msgId === frame.msg_id)
      if (frame.type === 'unqueue') {
        if (i >= 0) inbox.splice(i, 1)
        reportQueue(i >= 0 ? [frame.msg_id] : [])
        settle()
        return
      }
      if (frame.type === 'steer') {
        // Only into a running turn of ours; otherwise it simply runs next in line.
        if (i >= 0 && current && !current.stopped && !current.selfStarted) {
          steers.push(...inbox.splice(i, 1))
          reportQueue()
          poke?.()
        } else if (i >= 0 && current?.selfStarted) {
          // ttyld showed it taken: show it waiting again.
          reportedQueue = ''
          reportQueue()
        }
        return
      }
      // send_now: to the front, then end the running turn.
      if (i > 0) inbox.unshift(...inbox.splice(i, 1))
      reportQueue()
      stop(true)
    },
    verdict(id, behavior) {
      const resolve = approvals.get(id)
      if (!resolve) return
      approvals.delete(id)
      if (approvals.size === 0) {
        openGate?.()
        openGate = null
      }
      resolve(behavior)
    },
    idle() {
      if (!current && inbox.length === 0 && !telling) return Promise.resolve()
      return new Promise((r) => idleWaiters.push(r))
    },
    close() {
      closed = true
      for (const [, resolve] of approvals) resolve('deny')
      approvals.clear()
      openGate?.()
      // Archived or asleep: what it left running goes too.
      stopShells()
      abort?.abort()
      wake?.()
      turnDone?.()
      poke?.()
    },
  }
}

/** The worker's `rate_limit` frame for a `rate_limit_event`, or null. */
export function rateLimitFrame(info: unknown): Extract<Request, { type: 'rate_limit' }> | null {
  if (!info || typeof info !== 'object') return null
  const i = info as Record<string, unknown>
  if (typeof i.status !== 'string') return null
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)
  const frame: Extract<Request, { type: 'rate_limit' }> = { type: 'rate_limit', status: i.status }
  if (typeof i.rateLimitType === 'string') frame.kind = i.rateLimitType
  const u = num(i.utilization)
  if (u !== undefined) frame.utilization = u
  const r = num(i.resetsAt)
  if (r !== undefined) frame.resets_at = r
  return frame
}

/** Tokens a request's prompt and answer hold: what the next request reads again. Null without usage. */
export function contextOf(usage: unknown): number | null {
  if (!usage || typeof usage !== 'object') return null
  const u = usage as Record<string, unknown>
  const n = (k: string) => (typeof u[k] === 'number' && Number.isFinite(u[k]) ? (u[k] as number) : 0)
  if (typeof u.input_tokens !== 'number') return null
  return n('input_tokens') + n('cache_read_input_tokens') + n('cache_creation_input_tokens') + n('output_tokens')
}

/**
 * The worker's `turn_usage` frame for a result's `usage` (the main
 * session's requests that turn), or null without one. The cache's life is
 * what this turn's writes were given: an hour on a Claude plan, 5 minutes on
 * an API key, unless set otherwise.
 */
export function turnUsageFrame(
  usage: unknown,
  context: number | null,
  compaction?: 'done' | 'failed',
  costUsd?: number,
): Extract<Request, { type: 'turn_usage' }> | null {
  // A compaction's end is news with no usage too: ttyld waits for it.
  if ((!usage || typeof usage !== 'object') && !compaction && !costUsd) return null
  const u = (usage ?? {}) as Record<string, unknown>
  const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.round(v) : 0)
  const writes = (u.cache_creation ?? {}) as Record<string, unknown>
  const ttl = n(writes.ephemeral_1h_input_tokens) ? 3_600_000 : n(writes.ephemeral_5m_input_tokens) ? 300_000 : undefined
  return {
    type: 'turn_usage',
    input: n(u.input_tokens),
    cache_read: n(u.cache_read_input_tokens),
    cache_write: n(u.cache_creation_input_tokens),
    output: n(u.output_tokens),
    ...(context !== null ? { context } : {}),
    ...(ttl ? { cache_ttl_ms: ttl } : {}),
    ...(compaction ? { compaction } : {}),
    ...(costUsd && costUsd > 0 ? { cost_usd: costUsd } : {}),
  }
}

/**
 * What one turn cost, from the SDK's running total: the difference from the
 * last total, or the whole of it when the total went back (a `/clear`, a new
 * query). Nothing when the SDK didn't say.
 */
export function readSavedCost(file: string, sessionId: string): number {
  if (!sessionId) return 0
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as { session_id?: unknown; total?: unknown }
    if (
      parsed &&
      typeof parsed === 'object' &&
      parsed.session_id === sessionId &&
      typeof parsed.total === 'number' &&
      Number.isFinite(parsed.total) &&
      parsed.total > 0
    ) {
      return parsed.total
    }
    return 0
  } catch {
    return 0
  }
}

export function writeSavedCost(file: string, sessionId: string, total: number): void {
  if (!sessionId || !Number.isFinite(total) || total < 0) return
  try {
    writeFileSync(file, JSON.stringify({ session_id: sessionId, total }), { mode: 0o600 })
  } catch {
    // Without it the next wake counts its first total whole, which can only overcount.
  }
}

export function costOfTurn(last: number, total: number | undefined): number | undefined {
  if (typeof total !== 'number' || !Number.isFinite(total) || total < 0) return undefined
  const d = total >= last ? total - last : total
  return d > 0 ? d : undefined
}

/**
 * Is the Agent SDK's native CLI package installed beside it? The release
 * app ships a bundled channel without it (it is hundreds of MB and would
 * need its own signature), so there the owner's `claude` runs instead.
 */
export function hasBundledCli(): boolean {
  try {
    createRequire(import.meta.url).resolve(
      `@anthropic-ai/claude-agent-sdk-${process.platform}-${process.arch}/package.json`,
    )
    return true
  } catch {
    return false
  }
}
