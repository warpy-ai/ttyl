// The worker for mates that run on another coding agent (Codex, or any
// Agent Client Protocol agent). It keeps the same promises to ttyld as the
// Claude worker in sdk.ts: one turn at a time, a visible queue, stop,
// steer, approvals through the app's card, and a reply for every message.
// The agent's own last message of a turn is the reply.

import { activitySender, liveTurn, type LiveSink } from './activity.ts'
import { backgroundSet, type BackgroundSink } from './background.ts'
import type { Attachment, Behavior, Control, EventMeta, PermissionMode, TurnTokens } from './protocol.ts'
import { ModelAccessDenied, SignedOut } from './agents.ts'
import { TRUSTED_SENDERS } from './protocol.ts'
import { serveTools } from './relay.ts'
import { channelTag, describeTool, preview, type Worker } from './sdk.ts'
import { callTool, isGitPush, type Hub } from './tools.ts'
import { isShellToolCommand } from './shell-tools.ts'

/** What the agent wants to do, for the app's approval card. */
export interface Ask {
  tool: string
  description: string
  input: Record<string, unknown>
  /** The workspace directory the call would run in, for the ask's rule key (issue #608). */
  folder?: string
  /** The path, resolved, when the call reaches past `folder`. */
  reaches?: string
}

export interface TurnInput {
  text: string
  /** Attached images, by path. */
  images: string[]
}

export interface TurnResult {
  text: string | null
  error: string | null
  /** What the turn's requests read and wrote, when the agent said. */
  usage?: TurnUsage
  modelAccessDenied?: boolean
  /** It failed because the agent isn't signed in. */
  signedOut?: boolean
}

/** A turn's tokens, and the conversation's size after it when the agent said. */
export type TurnUsage = TurnTokens & { context?: number }

/** One agent session; turns are run one at a time. */
export interface Backend {
  /** Runs one turn to its end. */
  turn(input: TurnInput): Promise<TurnResult>
  /** Ends the running turn early. */
  interrupt(): Promise<void>
  /** Hands more input to the running turn; false when the agent can't take it. */
  steer?(input: TurnInput): Promise<boolean>
  /** Effort and permission mode, from the next turn on. */
  settings(effort: string | null, mode: PermissionMode): void
  /** Starts the agent's session ahead of the first turn. */
  warm(): void
  /** Compacts the conversation, as a turn of its own; absent when the agent can't. */
  compact?(): Promise<TurnResult>
  close(): void
}

export interface TurnWorkerOptions {
  hub: Hub
  /**
   * Starts the agent session; `ask` puts a tool call in front of the owner,
   * `live` shows the running turn in the mate's box (src/activity.ts),
   * `background` hears of commands that outlive their turn
   * (src/background.ts), from an agent that tells, and `gone` is called
   * when the agent goes away after its session was up (a shared agent
   * that crashed, src/pool.ts).
   */
  backend(ask: (a: Ask) => Promise<Behavior>, live: LiveSink, background: BackgroundSink, gone: () => void): Backend
  /**
   * Where to serve the mate tools to the agent's ttyl MCP server
   * (src/relay.ts), and the workspace their paths are in.
   */
  tools?: { socket: string; workspace: string }
  /** The tools socket the agent's shell commands name, when its shell doesn't have it (agentInstructions). */
  shellSocket?: string
  log?(msg: string): void
  /** How often the draft may go out; for tests. */
  throttleMs?: number
  /**
   * How long a stopped turn gets to end before its agent is killed and
   * the queue moves on with a fresh one. 10s; for tests.
   */
  stopGraceMs?: number
}

/** How long a stopped turn gets to wind down before its agent is killed. */
export const STOP_GRACE_MS = 10_000

/**
 * An agent that goes away again this soon after being started again is
 * left for the next message to start, so a crash loop doesn't spin.
 */
const RESTART_GAP_MS = 30_000

interface Turn {
  msgId: string
  content: string
  meta: EventMeta
  attachments?: Attachment[]
  stopped?: boolean
  /** It answered already (the reply or pass tool, or its last message before its end), so its last message isn't sent after it. */
  replied?: boolean
  steered?: Turn[]
  /** Gives up on the running turn once its agent was killed. */
  abandon?: () => void
  /** The force-kill after a stop that didn't take. */
  grace?: ReturnType<typeof setTimeout>
  /** When the message arrived, for turn latency tracing (#476 / #474). */
  deliveredAt?: number
  /** ttyld asked to compact the conversation: no message, no reply. */
  compaction?: boolean
}

const ID_LETTERS = 'abcdefghijkmnopqrstuvwxyz'
function requestId(): string {
  let id = ''
  for (let i = 0; i < 5; i++) id += ID_LETTERS[Math.floor(Math.random() * ID_LETTERS.length)]
  return id
}

/** The owner's own chat goes as typed; anything else carries where it came from. */
export function promptText(content: string, meta: EventMeta): string {
  return meta.sender === 'owner' && meta.kind === 'chat' ? content : channelTag(content, meta)
}

export function turnInput(t: { content: string; meta: EventMeta; attachments?: Attachment[] }): TurnInput {
  return {
    text: promptText(t.content, t.meta),
    images: (t.attachments ?? []).filter((a) => a.kind === 'image').map((a) => a.path),
  }
}

export function createTurnWorker(o: TurnWorkerOptions): Worker {
  const log = (m: string) => o.log?.(m)
  const grace = o.stopGraceMs ?? STOP_GRACE_MS
  const inbox: Turn[] = []
  const approvals = new Map<string, (b: Behavior) => void>()
  // While an approval is open, mate tool calls wait: ttyld takes any other
  // frame as a sign the prompt was answered elsewhere and closes its card.
  let gate: Promise<void> = Promise.resolve()
  let openGate: (() => void) | null = null
  const answered = (id: string) => {
    approvals.delete(id)
    if (approvals.size) return
    openGate?.()
    openGate = null
  }
  const idleWaiters: (() => void)[] = []
  let current: Turn | null = null
  let backend: Backend | null = null
  let running = false
  let closed = false
  let effort: string | null = null
  let mode: PermissionMode = 'ask'
  let reported = '[]'
  // The running turn, live in the box; never awaited.
  const live = liveTurn(activitySender(o.hub, log), Date.now, o.throttleMs)
  const sink: LiveSink = {
    step: (...e) => {
      live.step(...e)
      // Agents that run commands without asking (full access) can't be
      // refused one: a push after a lost claim ends the turn (#657).
      if (o.hub.claimLost && e.some((s) => s.kind === 'tool' && isGitPush(s.input))) {
        log('its claim is lost and it is pushing: stopping the turn')
        stop(true)
      }
    },
    toolOutput: (id, delta) => live.toolOutput(id, delta),
    artifactInput: (id, args) => live.artifactInput(id, args),
    draft: (d) => live.draft(d),
    plan: (items) => live.plan(items),
    toolStart: (id, line) => live.toolStart(id, line),
    toolEnd: (id, end) => live.toolEnd(id, end),
    // Not gated: ttyld never takes a search note as an answer to an approval.
    search: (f) => void o.hub.request(f).catch((e) => log(`search note failed: ${e}`)),
  }
  const tools = o.tools && serveTools(o.tools.socket, mateTool(o.tools.workspace), log)
  // Commands the agent left running (src/background.ts). Their endings are
  // system events this worker runs as turns of their own, in line.
  const bg = backgroundSet((r) => o.hub.request(r), log)
  /** The mate's id, from the messages it gets. */
  let mateId = ''
  const background: BackgroundSink = {
    outlived: (cmd) => bg.outlived(cmd),
    ended(id, end) {
      const ending = bg.end(id, end)
      if (!ending || closed) return
      const { msgId, text } = ending
      inbox.push({ msgId, content: text, meta: { mate_id: mateId, msg_id: msgId, kind: 'system', sender: 'ttyld' } })
      if (current) reportQueue()
      void loop()
    },
  }

  /** A mate tool call from the agent's ttyl server, made on this worker's hub. */
  function mateTool(workspace: string) {
    return async (name: string, args: unknown) => {
      await gate
      const turn = current
      const text = await callTool(o.hub, workspace, name, args)
      if ((name === 'reply' || name === 'pass') && turn) turn.replied = true
      return text
    }
  }

  const ask = (a: Ask): Promise<Behavior> => {
    if (closed || current?.stopped) return Promise.resolve('deny')
    // Its claim was taken away: no push (#657).
    if (a.tool === 'Bash' && o.hub.claimLost && isGitPush(a.input.command)) return Promise.resolve('deny')
    // ttyl's own tools need no card, as they don't for a Claude mate.
    if (a.tool === 'Bash' && isShellToolCommand(a.input.command, o.shellSocket)) return Promise.resolve('allow')
    const id = requestId()
    const answer = new Promise<Behavior>((resolve) => approvals.set(id, resolve))
    if (approvals.size === 1) gate = new Promise((r) => (openGate = r))
    o.hub.send({
      type: 'permission_request',
      request_id: id,
      tool_name: a.tool,
      description: describeTool(a.tool, a.input, a.description || undefined),
      input_preview: preview(a.input),
      folder: a.folder,
      reaches: a.reaches,
    })
    return answer
  }

  let backendGeneration: number | undefined
  function session(): Backend {
    if (!backend) {
      const b: Backend = o.backend(ask, sink, background, () => gone(b))
      backend = b
      backendGeneration = o.hub.modelGeneration
      b.settings(effort, mode)
    }
    return backend
  }

  /** Ends `b`, and if it is the session, the next turn starts a fresh one. */
  function drop(b: Backend | null) {
    if (backend === b) backend = null
    b?.close()
  }

  /** When an agent that went away was last started again. */
  let restartedAt = -Infinity

  /**
   * The agent went away on its own: start it again now and resume the
   * session, so the next message doesn't find it gone. A turn it was
   * running fails, with why.
   */
  function gone(b: Backend) {
    if (backend !== b) return
    drop(b)
    if (closed || Date.now() - restartedAt < RESTART_GAP_MS) return
    restartedAt = Date.now()
    log('the agent went away; starting it again')
    warm()
  }

  function warm() {
    if (closed || backend) return
    try {
      session().warm()
    } catch (e) {
      // Not installed and the like: the first message says so.
      log(`couldn't start the agent early: ${(e as Error).message}`)
    }
  }

  function reportQueue(dropped: string[] = []) {
    // A compaction ttyld asked for waits too, but it is no message.
    const waiting = inbox.filter((t) => !t.compaction).map((t) => t.msgId)
    const json = JSON.stringify(waiting)
    if (json === reported && !dropped.length) return
    reported = json
    o.hub.request({ type: 'queue', waiting, ...(dropped.length ? { dropped } : {}) }).catch((e) => log(`queue report failed: ${e}`))
  }

  function denyAll() {
    for (const [id, resolve] of approvals) {
      resolve('deny')
      answered(id)
    }
  }

  function settle() {
    if (!current && inbox.length === 0 && !running) for (const w of idleWaiters.splice(0)) w()
  }

  async function loop() {
    if (running || closed) return
    running = true
    try {
      while (!closed && inbox.length) {
        const turn = inbox.shift()!
        if (!turn.compaction && o.hub.modelDispatch) {
          const waiting = inbox.filter((queued) => !queued.compaction).map((queued) => queued.msgId)
          if (!(await o.hub.modelDispatch(turn.msgId, waiting))) {
            for (let i = inbox.length - 1; i >= 0; i--) {
              if (waiting.includes(inbox[i]!.msgId)) inbox.splice(i, 1)
            }
            reportQueue()
            continue
          }
          if (backend && backendGeneration !== o.hub.modelGeneration) drop(backend)
        }
        const startedAt = Date.now()
        current = turn
        reportQueue()
        let result: TurnResult
        if (!turn.compaction) live.begin(turn.msgId)
        let b: Backend | null = null
        try {
          b = session()
          const asked = turn.compaction && b.compact ? b.compact() : b.turn(turnInput(turn))
          // A turn given up on may still fail later; nobody waits for it.
          asked.catch(() => {})
          const abandoned = new Promise<TurnResult>((resolve) => (turn.abandon = () => resolve({ text: null, error: null })))
          result = await Promise.race([asked, abandoned])
        } catch (e) {
          result = { text: null, error: (e as Error).message, modelAccessDenied: e instanceof ModelAccessDenied, signedOut: e instanceof SignedOut }
          // A session that failed starts afresh for the next message.
          drop(b)
        }
        clearTimeout(turn.grace)
        turn.abandon = undefined
        current = null
        reportUsage(result, turn.compaction)
        if (turn.compaction) {
          if (result.error) log(`compaction failed: ${result.error}`)
          continue
        }
        if (turn.deliveredAt) {
          const now = Date.now()
          log(`turn ${turn.msgId}: queue=${Math.max(0, startedAt - turn.deliveredAt)}ms total=${now - turn.deliveredAt}ms`)
        }
        if (result.modelAccessDenied) {
          const retained = inbox.filter((queued) => !queued.compaction).map((queued) => queued.msgId)
          await o.hub.request({ type: 'model_access_denied', msg_id: turn.msgId, waiting: retained }).then(() => {
            for (let i = inbox.length - 1; i >= 0; i--) {
              if (retained.includes(inbox[i]!.msgId)) inbox.splice(i, 1)
            }
            reportQueue()
          }, (error) => log(`couldn't report model access: ${error}`))
        }
        if (result.signedOut) await o.hub.request({ type: 'signed_out', msg_id: turn.msgId }).catch((e) => log(`couldn't report the sign-in: ${e}`))
        // An answer the draft shows stays up until the reply is stored in
        // its place; the turn ends after it (#453).
        const answer = turn.stopped || closed || turn.replied || result.error ? undefined : result.text?.trim()
        if (answer && live.handOver(answer)) {
          turn.replied = true
          await o.hub.request({ type: 'reply', text: answer, msg_id: turn.steered?.at(-1)?.msgId ?? turn.msgId }).catch((e) => log(`${e}`))
        }
        // Otherwise the steps fold away before the reply lands, so its text isn't shown twice.
        live.end()
        denyAll()
        // What it left running, and the ending it took up.
        bg.report(bg.mine(turn.msgId) ? [turn.msgId] : [])
        if (turn.stopped || closed || (turn.replied && !result.error)) continue
        const body = result.error ? `Something went wrong: ${result.error}` : result.text?.trim()
        if (body) {
          const msgId = turn.steered?.at(-1)?.msgId ?? turn.msgId
          await o.hub.request({ type: 'reply', text: body, msg_id: msgId }).catch((e) => log(`${e}`))
        }
      }
    } finally {
      running = false
      settle()
    }
  }

  /** Tells ttyld what the turn read and wrote (ttyld's core/compact.rs). Not gated: it answers no approval. */
  function reportUsage(result: TurnResult, compaction?: boolean) {
    if (!result.usage && !compaction) return
    const { context, ...tokens } = result.usage ?? { input: 0, cache_read: 0, cache_write: 0, output: 0 }
    o.hub
      .request({
        type: 'turn_usage',
        ...tokens,
        ...(context !== undefined ? { context } : {}),
        ...(compaction ? { compaction: result.error ? 'failed' : 'done' } : {}),
      })
      .catch((e) => log(`usage report failed: ${e}`))
  }

  /**
   * Ends the running turn. Unless `keepBackground` (send now, a wrap-up out
   * of time), the worker also stops waiting on what the agent left running,
   * as the agent gives no way to stop it, and its end starts no turn.
   * Endings waiting in line go too, answered.
   */
  function stop(keepBackground: boolean) {
    if (!keepBackground) {
      const endings = inbox.filter((t) => bg.mine(t.msgId)).map((t) => t.msgId)
      for (const id of endings) inbox.splice(inbox.findIndex((t) => t.msgId === id), 1)
      bg.drop(endings)
      reportQueue()
    }
    const turn = current
    if (!turn || turn.stopped) return
    turn.stopped = true
    log('stopped by the owner')
    denyAll()
    backend?.interrupt().catch((e) => log(`interrupt failed: ${(e as Error).message}`))
    // An agent wedged mid-turn never answers the cancel: kill it, so the
    // turn unwinds and the queue goes on with a fresh session.
    turn.grace = setTimeout(() => {
      if (current !== turn) return
      log(`the agent didn't stop within ${grace} ms; restarting it`)
      drop(backend)
      turn.abandon?.()
    }, grace)
  }

  return {
    warm,
    deliver(content, meta, attachments) {
      if (closed || !TRUSTED_SENDERS.has(meta.sender)) return
      mateId = meta.mate_id
      // One of its own endings, sent again after a reconnect.
      if (bg.mine(meta.msg_id)) return bg.redelivered(meta.msg_id)
      inbox.push({ msgId: meta.msg_id, content, meta, deliveredAt: Date.now(), ...(attachments?.length ? { attachments } : {}) })
      if (current) reportQueue()
      void loop()
    },
    control(frame: Control) {
      if (closed) return
      if (frame.type === 'settings') {
        effort = frame.effort ?? null
        mode = frame.permission_mode
        backend?.settings(effort, mode)
        // ttyld sends them on each welcome: after a reconnect it forgot the list.
        bg.resend()
        return
      }
      if (frame.type === 'stop') return stop(!!frame.keep_background)
      // Other agents have no Claude Code subagents to stop.
      if (frame.type === 'stop_subagent') return
      if (frame.type === 'compact') {
        if (!session().compact) return log("this agent can't compact a conversation")
        inbox.push({ msgId: '', content: '', meta: { mate_id: mateId, msg_id: '', kind: 'system', sender: 'ttyld' }, compaction: true })
        void loop()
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
        const turn = current
        const b = backend
        if (i < 0 || !turn || turn.stopped || !b?.steer) return
        const [s] = inbox.splice(i, 1)
        reportQueue()
        b.steer(turnInput(s)).then(
          (ok) => {
            if (ok && current === turn) (turn.steered ??= []).push(s)
            else {
              // The turn ended first, or the agent can't take it: it waits in line.
              inbox.unshift(s)
              reportQueue()
              void loop()
            }
          },
          () => {
            inbox.unshift(s)
            reportQueue()
            void loop()
          },
        )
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
      answered(id)
      resolve(behavior)
    },
    idle() {
      if (!current && inbox.length === 0 && !running) return Promise.resolve()
      return new Promise((r) => idleWaiters.push(r))
    },
    close() {
      closed = true
      denyAll()
      drop(backend)
      tools?.close()
    },
  }
}
