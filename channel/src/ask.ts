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
// The working directory is ttyld's quick folder. TTYL_ASK_WARM makes it a
// warm worker (issue #494): it holds {system, model}, and the agent starts
// on those before the question comes; a question on other terms starts
// its own. With TTYL_ASK_STREAM=1 (a prototype, crates/ttyld
// core/prototypes.rs) it also prints the answer as it is written, one JSON
// line each: {append} for more of it, {reset} when the agent starts its
// message over. The last line is {text} all the same.

import type { Options, SDKMessage } from '@anthropic-ai/claude-agent-sdk'
import { startAcp } from './acp.ts'
import { agentEnv, findCommand, VERSION } from './agent-env.ts'
import { ModelAccessDenied, parseModel, type AgentSpec } from './agents.ts'
import { startCodex } from './codex.ts'
import { Rpc, processTransport } from './rpc.ts'
import { hasBundledCli, readApiKey, readProfileConfig, sdkEnv, type Auth, type KeyLookup } from './sdk.ts'

/** One question, as each agent's asker takes it. */
export interface QuickAsk {
  prompt: string
  /** Who the agent is and how it answers. */
  system: string
  /** The model on the agent; its own default when absent. */
  model?: string
  /** Hears the answer while it is written. Claude may think first then. */
  live?: AnswerSink
}

/** The answer as the agent writes it; what `ask` returns is still the whole of it. */
export interface AnswerSink {
  append(text: string): void
  /** The agent began another message: what came before isn't the answer. */
  reset(): void
}

/** Milliseconds between two streamed pieces. */
const STREAM_MS = 120

/** An {@link AnswerSink} that prints at most one piece each `ms`. `flush` sends what waits. */
export function streamedAnswer(print: (line: string) => void, ms = STREAM_MS): AnswerSink & { flush(): void } {
  let waiting = ''
  let started = false
  let timer: ReturnType<typeof setTimeout> | null = null
  const flush = () => {
    if (timer) clearTimeout(timer)
    timer = null
    if (waiting) print(JSON.stringify({ append: waiting }))
    waiting = ''
  }
  return {
    append(text) {
      if (!text) return
      started = true
      waiting += text
      timer ??= setTimeout(flush, ms)
    },
    reset() {
      if (!started) return
      started = false
      waiting = ''
      if (timer) clearTimeout(timer)
      timer = null
      print(JSON.stringify({ reset: true }))
    },
    flush,
  }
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
  /** Starts Claude Code before the prompt is known, for a warm call. */
  startup?(params: { options: Options }): Promise<{ query(prompt: string): AsyncIterable<SDKMessage>; close(): void }>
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
  return answerOf(sdk.query({ prompt: q.prompt, options: claudeOptions(q, o) }), o.log, q.live)
}

/** {@link askClaude}'s Claude Code, started before the prompt is known. */
export async function startClaude(sdk: ClaudeQuery, q: Omit<QuickAsk, 'prompt'>, o: ClaudeAskOptions): Promise<Started> {
  if (!sdk.startup) throw new Error("this Agent SDK can't start Claude Code ahead")
  const profile = () => JSON.stringify(readProfileConfig(o.profileDir))
  const was = profile()
  const warm = await sdk.startup({ options: claudeOptions(q, o) })
  let asked = false
  return {
    ask: (prompt) => {
      asked = true
      return answerOf(warm.query(prompt), o.log)
    },
    // Its login and model were the profile's when it started.
    stale: () => (profile() === was ? null : 'the profile changed'),
    // Asked, it ends with its query.
    close: async () => {
      if (!asked) warm.close()
    },
  }
}

/** What Claude may write in one streamed answer, thinking included: a whole page is long. */
const MAX_PAGE_TOKENS = '64000'

function claudeOptions(q: Omit<QuickAsk, 'prompt'>, o: ClaudeAskOptions): Options {
  const auth = profileAuth(o)
  const model = q.model ?? readProfileConfig(o.profileDir).model
  return {
    cwd: o.cwd,
    systemPrompt: q.system,
    tools: [],
    mcpServers: {},
    strictMcpConfig: true,
    settingSources: [],
    persistSession: false,
    maxTurns: 1,
    permissionMode: 'dontAsk',
    // A page is worth thinking about; a one-line answer isn't.
    ...(q.live ? { includePartialMessages: true } : { thinking: { type: 'disabled' as const } }),
    // No CLAUDE.md, skills, plugins, hooks or agents either.
    extraArgs: { 'safe-mode': null },
    env: { ...sdkEnv(o.baseEnv, auth, o.home), ...(q.live ? { CLAUDE_CODE_MAX_OUTPUT_TOKENS: MAX_PAGE_TOKENS } : {}) },
    ...(o.claudePath && (auth.kind === 'plan' || !hasBundledCli()) ? { pathToClaudeCodeExecutable: o.claudePath } : {}),
    ...(model ? { model } : {}),
    stderr: (d) => o.log(d.trimEnd()),
  }
}

async function answerOf(messages: AsyncIterable<SDKMessage>, log: (m: string) => void, live?: AnswerSink): Promise<string> {
  for await (const m of messages) {
    if (live && m.type === 'stream_event') {
      const e = m.event
      if (e.type === 'message_start') live.reset()
      else if (e.type === 'content_block_delta' && e.delta.type === 'text_delta') live.append(e.delta.text)
    }
    if (m.type === 'assistant') {
      for (const b of m.message.content) if (b.type === 'tool_use') log(`tool call: ${b.name}`)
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

type AgentAskOptions = { cwd: string; env: Record<string, string | undefined>; log(m: string): void }

/** Starts Codex or an ACP agent, asks it, and stops it. */
export async function askAgent(agent: AgentSpec, q: QuickAsk, o: AgentAskOptions): Promise<string> {
  const started = await startAgent(agent, q, o)
  try {
    return await started.ask(q.prompt)
  } finally {
    await started.close()
  }
}

/** {@link askAgent}'s agent, started before the prompt is known. */
export async function startAgent(agent: AgentSpec, q: Omit<QuickAsk, 'prompt'>, o: AgentAskOptions): Promise<Started> {
  const command = findCommand(agent.command, o.env)
  if (!command) throw new Error(`${agent.label} isn't installed: ttyl couldn't find \`${agent.command}\`.`)
  const transport = processTransport(command, agent.args, { cwd: o.cwd, env: agentEnv(o.env), log: o.log })
  const rpc = new Rpc(transport, { jsonrpc: agent.protocol === 'acp', log: o.log })
  const common = { ...q, cwd: o.cwd, version: VERSION, log: o.log }
  const stale = () => (rpc.closed ? `${agent.label} has exited` : null)
  try {
    if (agent.protocol === 'codex') return { ask: await startCodex(rpc, common), stale, close: async () => rpc.close() }
    const session = await startAcp(rpc, { ...common, agent })
    const close = async () => {
      await session.close()
      rpc.close()
    }
    return { ask: session.ask, stale, close }
  } catch (e) {
    rpc.close()
    throw e
  }
}

/** An agent started before its question comes (a warm call): asked once, or dropped. */
export interface Started {
  ask(prompt: string): Promise<string>
  /** Why it can no longer take the question; null when it can. */
  stale(): string | null
  close(): Promise<void>
}

/**
 * What a warm worker starts its agent for (TTYL_ASK_WARM, issue #494): the
 * question's rules and model, as in {@link AskRequest}. Only the prompt is
 * still to come.
 */
export function parseWarm(text: string): Omit<AskRequest, 'prompt'> {
  const v = JSON.parse(text)
  return {
    system: typeof v?.system === 'string' ? v.system : '',
    model: typeof v?.model === 'string' && v.model ? v.model : null,
  }
}

function need(env: Record<string, string | undefined>, name: string): string {
  const v = env[name]
  if (!v) throw new Error(`${name} is not set`)
  return v
}

const pause = (ms: number) => new Promise<null>((resolve) => setTimeout(resolve, ms, null))

/**
 * Reads the question, asks the agent its model runs on, and prints the
 * answer. Returns the exit code. A warm worker (TTYL_ASK_WARM) starts the
 * agent first and then waits for the question; one that gets no question
 * (ttyld dropped it) stops the agent and exits 0.
 */
export async function runAsk(
  read: () => Promise<string>,
  env: Record<string, string | undefined>,
  sdk: ClaudeQuery,
  claudePath?: string,
): Promise<number> {
  const began = performance.now()
  const log = (m: string) => console.error(`ttyl-sdk ask +${Math.round(performance.now() - began)}ms: ${m}`)
  const cwd = process.cwd()
  const live = env.TTYL_ASK_STREAM === '1' ? streamedAnswer((line) => void process.stdout.write(`${line}\n`)) : undefined
  const claudeOptions = (): ClaudeAskOptions => ({
    cwd,
    profileDir: need(env, 'TTYL_PROFILE_DIR'),
    home: need(env, 'TTYL_SDK_HOME'),
    ...(claudePath ? { claudePath } : {}),
    baseEnv: env,
    log,
  })
  const terms = (r: Omit<AskRequest, 'prompt'>) => {
    const picked = parseModel(r.model)
    return { agent: picked.agent, q: { system: r.system, ...(picked.model ? { model: picked.model } : {}), ...(live ? { live } : {}) } }
  }
  let warm: { spec: Omit<AskRequest, 'prompt'>; started: Promise<Started | null> } | null = null
  try {
    if (env.TTYL_ASK_WARM) {
      const spec = parseWarm(env.TTYL_ASK_WARM)
      const { agent, q } = terms(spec)
      const started = Promise.resolve()
        .then(() => (agent.protocol === 'claude' ? startClaude(sdk, q, claudeOptions()) : startAgent(agent, q, { cwd, env, log })))
        .then(
          (s) => {
            log(`${agent.id} started ahead`)
            return s
          },
          (e) => {
            log(`couldn't start ${agent.id} ahead: ${(e as Error).message}`)
            return null
          },
        )
      warm = { spec, started }
    }
  } catch (e) {
    log(`no warm start: ${(e as Error).message}`)
  }
  /** Stops the warm agent, giving an ACP session a moment to close. */
  const drop = async () => {
    const s = warm && (await Promise.race([warm.started, pause(1_000)]))
    warm = null
    if (s) await Promise.race([s.close(), pause(1_000)])
  }
  try {
    const input = await read()
    if (warm && !input.trim()) {
      await drop()
      return 0
    }
    const req = parseAsk(input)
    const { agent, q } = terms(req)
    const started = warm && warm.spec.system === req.system && warm.spec.model === req.model ? await warm.started : null
    const why = started?.stale()
    if (why) log(`starting ${agent.id} again: ${why}`)
    const ready = why ? null : started
    if (!ready) await drop()
    const text = ready
      ? await ready.ask(req.prompt).finally(() => ready.close())
      : agent.protocol === 'claude'
        ? await askClaude(sdk, { ...q, prompt: req.prompt }, claudeOptions())
        : await askAgent(agent, { ...q, prompt: req.prompt }, { cwd, env, log })
    log(`${agent.id} answered`)
    live?.flush()
    const line = `${JSON.stringify({ text })}\n`
    await new Promise<void>((resolve, reject) => process.stdout.write(line, (e) => (e ? reject(e) : resolve())))
    return 0
  } catch (e) {
    if (e instanceof ModelAccessDenied) {
      await new Promise<void>((resolve, reject) => {
        process.stdout.write('{"model_access_denied":true}\n', (error) => error ? reject(error) : resolve())
      })
      return 0
    }
    console.error(`ttyl-sdk ask: ${(e as Error).message}`)
    return 1
  }
}
