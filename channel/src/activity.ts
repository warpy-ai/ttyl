// What the mate is doing during a turn, live, for its box in the app: the
// text it writes as it streams, its thinking, each tool it runs, and the
// plan its agent keeps.
//
// `liveTurn` is the part every agent shares: finished steps go out as
// `activity` entries at once; the text still being written goes out as a
// `draft`, at most every THROTTLE_MS, and is cleared when it lands as a step
// or the turn ends. ttyld keeps the turn's steps, so the box can open
// halfway through and still show them.
//
// `activityTracker` feeds it from Claude Code (the Agent SDK with
// `includePartialMessages`). A Claude mate answers through ttyl's `reply`
// tool, so the reply is written as that tool's input: its `text` is read
// out of the streamed JSON and shown as the draft, word by word, until the
// tool has run and the reply is ttyld's message. Codex and
// ACP agents feed `liveTurn` from their own events (src/codex.ts,
// src/acp.ts). Only the mate's own thread: subagents have their
// transcripts already (src/subagents.ts).

import type { ActivityDraft, PlanItem, PlanState, Request, StepEdit, StepUpdate, SubagentEntry } from './protocol.ts'
import type { SearchRequest } from './search.ts'
import { AGENT_TOOLS, toolLine, toolInput } from './subagents.ts'
import { BUSY_EVERY_MS, workSampler } from './busy.ts'
import { frameKind, latencyLine, latencyMeter, queuedAt } from './latency.ts'
import { editOf } from './edit-diff.ts'
import { inputStreamer, STREAMED, type StepInputRequest } from './step-input.ts'

type ActivityRequest = Extract<Request, { type: 'activity' }>
type BusyRequest = Extract<Request, { type: 'busy' }>
/** What the live turn sends ttyld. */
type LiveRequest = ActivityRequest | BusyRequest | StepInputRequest

/** Characters kept per entry. The draft goes whole: the app only ever appends to it. */
const MAX_TEXT = 4000
/** Characters of a command line sent, from its start, and of its output, from its end: what ttyld keeps. */
const MAX_INPUT = 2000
const MAX_OUTPUT = 4000
export const THROTTLE_MS = 120

/** ttyl's own tools: the reply lands as a message, the rest are bookkeeping. */
const QUIET_TOOLS = /^mcp__ttyl__(reply|pass|set_status|suggest_name)$/
/** ttyl tools whose text is the answer, streamed as the draft. */
const REPLY_TOOLS = /^mcp__ttyl__reply$/

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s)
/** The first `n` UTF-16 units, `…` after them when cut; a cut never splits a surrogate pair, which ttyld can't parse. */
const head = (s: string, n: number) => (s.length > n ? `${s.slice(0, /[\uD800-\uDBFF]/.test(s[n - 1]) ? n - 1 : n)}…` : s)
/** The last `n` UTF-16 units, `…` before them when cut, never splitting a surrogate pair. */
const tail = (s: string, n: number) => (s.length > n ? `…${s.slice(/[\uDC00-\uDFFF]/.test(s[s.length - n]) ? 1 - n : -n)}` : s)

function blocks(message: Record<string, unknown>): Record<string, unknown>[] {
  const content = isRecord(message.message) ? message.message.content : undefined
  return Array.isArray(content) ? content.filter(isRecord) : []
}

/** Claude Code looking up ttyl's own tools: bookkeeping, not a step. */
function quietTool(name: string, input: unknown): boolean {
  if (QUIET_TOOLS.test(name)) return true
  if (name !== 'ToolSearch' || !isRecord(input) || typeof input.query !== 'string') return false
  const picked = input.query.replace(/^select:/, '').split(',').map((s) => s.trim()).filter(Boolean)
  return picked.length > 0 && picked.every((t) => t.startsWith('mcp__ttyl__'))
}

/** Each agent's word for where a plan item stands: Claude's and ACP's, then Codex's. */
const PLAN_STATES: Record<string, PlanState> = { pending: 'todo', in_progress: 'running', inProgress: 'running', completed: 'done' }

/**
 * An agent's plan as ttyl's items: `list` is Claude's todos, Codex's plan
 * steps or ACP's plan entries, each naming its text under `textKey` and its
 * state under `status`. A state ttyl doesn't know reads as not started.
 */
export function planItems(list: unknown, textKey: string): PlanItem[] {
  if (!Array.isArray(list)) return []
  return list.filter(isRecord).flatMap((i) => {
    const t = i[textKey]
    const text = typeof t === 'string' ? t.trim() : ''
    return text ? [{ text, state: PLAN_STATES[String(i.status)] ?? 'todo' }] : []
  })
}

import { partialJsonString } from './partial-json.ts'
export { partialJsonString }

/** How long the steps pause after a ttyld that never took one fails one. */
export const STEPS_RETRY_MS = 5_000

/**
 * Sends activity frames to ttyld, never awaited. ttyld's acks are also how
 * its watchdog hears the agent is alive, so a failure never turns the steps
 * off for good:
 *
 * - Once ttyld has acked a step, it knows the frame: a later failure is a
 *   slow or restarting ttyld (an ack past the hub's 15 s), and the steps
 *   keep going.
 * - Before that, a failure may be a ttyld older than this worker, which
 *   never answers a frame it doesn't know. The steps pause for
 *   STEPS_RETRY_MS, rather than piling up a request every 120 ms, then try
 *   again. The app replaces a ttyld that doesn't match it
 *   (app/src-tauri/src/daemon.rs).
 *
 * Each outage is logged once, and again when the steps come back.
 */
export function activitySender(hub: { request(r: LiveRequest): Promise<unknown> }, log: (m: string) => void, now: () => number = Date.now) {
  let known = false
  let failing = false
  let pausedUntil = 0
  const meter = latencyMeter()
  return (f: LiveRequest) => {
    // A ttyld from before `busy` refuses it; that's no reason to stop
    // showing the turn's steps.
    if (f.type === 'busy') return void hub.request(f).catch(() => {})
    // The same for the text of a file being written: a ttyld that doesn't know it is no reason to stop the steps,
    // and a frame dropped while paused would leave a hole in the text.
    if (f.type === 'step_input') return void hub.request(f).catch(() => {})
    if (now() < pausedUntil) return
    const sentAt = now()
    hub.request(f).then(
      () => {
        known = true
        // From the change reaching the worker to ttyld taking the frame.
        if (f.type === 'activity' && (f.draft !== undefined || f.entries || f.updates)) meter.add(now() - (queuedAt.get(f) ?? sentAt), frameKind(f))
        if (f.type === 'activity' && f.done) {
          const s = meter.take()
          if (s.n) log(latencyLine(s))
        }
        if (!failing) return
        failing = false
        log('live turn steps are back')
      },
      (e) => {
        if (!known) pausedUntil = Math.max(pausedUntil, now() + STEPS_RETRY_MS)
        if (failing) return
        failing = true
        const why = (e as Error).message
        log(
          known
            ? `live turn steps failed (${why}); still sending them`
            : `live turn steps paused for ${STEPS_RETRY_MS / 1000} s: ttyld didn't take them (${why}); if it's older than this worker, restart the ttyl app`,
        )
      },
    )
  }
}

/**
 * A draft read only when it goes out: the agent's buffer as it stands at
 * the flush, rather than parsed again on every token. Null keeps what the
 * app last saw (the text hasn't started yet).
 */
export type LazyDraft = () => ActivityDraft | null

/**
 * A step as a worker hands it over; `liveTurn` stamps its time. A tool
 * step carries its call's `id` (it goes out running) and, for a command,
 * the whole command line as `input`.
 */
export type LiveStep = Pick<SubagentEntry, 'kind' | 'text' | 'tool_kind' | 'id' | 'input' | 'edit'>

/** How a tool call ended, as its agent says: `output` only for a command. */
export interface ToolEnd {
  failed: boolean
  exit_code?: number
  output?: string
}

/** What an agent's worker reports while a turn runs. */
export interface LiveSink {
  /** Finished steps. */
  step(...entries: LiveStep[]): void
  /** The text being written now, or null when it landed or went away. */
  draft(d: ActivityDraft | null | LazyDraft): void
  /** The agent's whole plan, each time it changes. */
  plan?(items: PlanItem[]): void
  /** A tool call started (`line` says what it runs), for ttyld's watchdog. */
  toolStart?(id: string, line: string): void
  /** That tool call ended; `end` closes its step, when the turn sent one with that id. */
  toolEnd?(id: string, end?: ToolEnd): void
  toolOutput?(id: string, delta: string): void
  artifactInput?(id: string, args: unknown): void
  /** A web search started or ended (src/search.ts). */
  search?(frame: SearchRequest): void
}

export interface BusyOptions {
  /** How often a beat goes out while a tool call is open. */
  everyMs?: number
  /** Whether the tools did work since the last call (src/busy.ts). */
  work?: () => boolean
}

/**
 * One mate's turns, one at a time: `begin` (the turn's id is the owner
 * message it answers), steps and drafts, `end`. Frames go to `send`, never
 * awaited by the caller. Steps and drafts outside a turn are dropped.
 */
export function liveTurn(send: (f: LiveRequest) => void, now: () => number = Date.now, throttleMs = THROTTLE_MS, busy: BusyOptions = {}) {
  let turn: string | null = null
  /** Open tool calls, oldest first, and their beat (src/busy.ts). */
  const tools = new Map<string, { line: string; since: number }>()
  let beat: ReturnType<typeof setInterval> | null = null
  let beaten = false
  let work = busy.work

  function beatNow() {
    const [oldest] = tools.values()
    if (!oldest) return
    beaten = true
    send({ type: 'busy', tool: oldest.line, since: oldest.since, working: work!() })
  }

  function toolsDone() {
    if (beat) clearInterval(beat)
    beat = null
    tools.clear()
    if (beaten) send({ type: 'busy', tool: null, since: null, working: false })
    beaten = false
  }
  let draft: ActivityDraft | null | LazyDraft = null
  /** The draft the app last saw ('' for none). */
  let sentDraft = ''
  /** The plan the app last saw, as JSON ('' for none yet). */
  let sentPlan = ''
  let timer: ReturnType<typeof setTimeout> | null = null
  /** When the draft last went out, and when it changed with no frame sent since. */
  let lastDraftAt = -Infinity
  let changedAt: number | null = null
  /** The turn's tool steps still running, by call id. */
  const running = new Set<string>()
  const outputs = new Map<string, string>()
  const pendingOutput = new Set<string>()
  const artifacts = inputStreamer(send, now, throttleMs)

  const draftKey = (d: ActivityDraft | null) => (d && d.text.trim() ? `${d.kind}:${d.text}` : '')

  function flush(entries: SubagentEntry[] = [], updates: StepUpdate[] = []) {
    if (timer) clearTimeout(timer)
    timer = null
    if (!turn) return
    for (const id of pendingOutput) updates.push({ id, output: outputs.get(id) })
    pendingOutput.clear()
    lastDraftAt = now()
    const d = typeof draft === 'function' ? draft() : draft
    // A lazy draft with nothing yet leaves the one shown.
    const key = typeof draft === 'function' && !d ? sentDraft : draftKey(d)
    const changed = key !== sentDraft
    if (!entries.length && !updates.length && !changed) {
      // Nothing went out, so nothing is waiting: a draft that changed but
      // shows nothing (a thinking block that has only opened) must not hand
      // its time to the first words that do, which would read as the
      // model's wait for them being the frame's latency (#549).
      changedAt = null
      return
    }
    const frame: ActivityRequest = { type: 'activity', turn }
    if (entries.length) frame.entries = entries
    if (updates.length) frame.updates = updates
    if (changed) frame.draft = key ? { kind: d!.kind, text: d!.text } : null
    const queued = changed && changedAt !== null ? changedAt : now()
    queuedAt.set(frame, queued)
    frame.queued_at = queued
    changedAt = null
    sentDraft = key
    send(frame)
  }

  /** Steps as ttyld takes them, stamped `at`; a tool step with an id goes out running. */
  function entries(steps: LiveStep[], at: number): SubagentEntry[] {
    const out: SubagentEntry[] = []
    for (const e of steps) {
      const text = clip(e.text.trim(), MAX_TEXT)
      if (!text) continue
      const input = e.input?.trim()
      out.push({
        kind: e.kind,
        text,
        at,
        ...(e.id ? { id: e.id, status: 'running' as const } : {}),
        ...(e.tool_kind ? { tool_kind: e.tool_kind } : {}),
        ...(input ? { input: head(input, MAX_INPUT) } : {}),
        ...(e.edit ? { edit: e.edit } : {}),
      })
      if (e.id) running.add(e.id)
    }
    return out
  }

  return {
    get turn() {
      return turn
    },
    begin(id: string) {
      if (turn) this.end()
      turn = id
      draft = null
      sentDraft = ''
      sentPlan = ''
      running.clear()
      lastDraftAt = -Infinity
      changedAt = null
      send({ type: 'activity', turn: id })
    },
    end() {
      if (!turn) return
      if (timer) clearTimeout(timer)
      timer = null
      toolsDone()
      artifacts.abort()
      outputs.clear()
      pendingOutput.clear()
      // A stop before a call's result: its step must not stay running.
      if (running.size) {
        const at = now()
        flush([], [...running].map((id): StepUpdate => ({ id, status: 'failed', ended_at: at })))
      }
      send({ type: 'activity', turn, done: true })
      turn = null
      running.clear()
      draft = null
      sentDraft = ''
    },
    /** Steps land at once, with the draft as it stands. */
    step(...steps: LiveStep[]) {
      if (!turn) return
      const kept = entries(steps, now())
      if (kept.length) flush(kept)
    },
    /** The plan goes out whole, at once, when it changed. */
    plan(items: PlanItem[]) {
      const key = JSON.stringify(items)
      if (!turn || key === sentPlan) return
      sentPlan = key
      send({ type: 'activity', turn, plan: items })
    },
    /**
     * The draft goes out within `throttleMs`; clearing it goes out at once.
     * A lazy one is read only then, however many tokens came since.
     */
    draft(d: ActivityDraft | null | LazyDraft) {
      if (!turn) return
      draft = d
      if (!d) return flush()
      if (timer) return
      const t = now()
      changedAt ??= t
      // The first words go out at once; after that, at most every throttleMs.
      const wait = Math.max(0, lastDraftAt + throttleMs - t)
      if (wait === 0) return flush()
      timer = setTimeout(() => flush(), wait)
    },
    artifactInput(id: string, args: unknown) {
      if (turn && running.has(id)) artifacts.land(id, 'mcp__ttyl__artifact', args)
    },
    toolOutput(id: string, delta: string) {
      if (!turn || !running.has(id) || !delta) return
      outputs.set(id, tail((outputs.get(id) ?? '') + delta, MAX_OUTPUT))
      pendingOutput.add(id)
      if (!timer) timer = setTimeout(() => flush(), throttleMs)
    },
    toolStart(id: string, line: string) {
      if (!turn) return
      const clipped = clip(line.trim() || 'a tool', 200)
      const existing = tools.get(id)
      if (existing) {
        existing.line = clipped
        return
      }
      if (!tools.size) {
        work ??= workSampler()
        // The baseline the first beat measures from.
        work()
        beat = setInterval(beatNow, busy.everyMs ?? BUSY_EVERY_MS)
        ;(beat as { unref?: () => void }).unref?.()
      }
      tools.set(id, { line: clipped, since: now() })
    },
    /**
     * With `end`, the call's step goes out done or failed (a command that
     * exited non-zero failed, whatever its agent calls it), once.
     */
    toolEnd(id: string, end?: ToolEnd) {
      if (end && turn && running.delete(id)) {
        artifacts.end(id, end.failed)
        const output = (end.output || outputs.get(id))?.trimEnd()
        pendingOutput.delete(id)
        outputs.delete(id)
        const exited = end.exit_code !== undefined
        // ttyld reads it as an i32: one out of range would cost the whole frame.
        const code = exited && (end.exit_code! | 0) === end.exit_code ? end.exit_code : undefined
        const update: StepUpdate = {
          id,
          status: end.failed || (exited && end.exit_code !== 0) ? 'failed' : 'done',
          ...(code !== undefined ? { exit_code: code } : {}),
          ended_at: now(),
          ...(output ? { output: tail(output, MAX_OUTPUT) } : {}),
        }
        flush([], [update])
      }
      if (!tools.delete(id) || tools.size) return
      toolsDone()
    },
    /**
     * A step that went out running, as only its tool's name, gets its line
     * and command once the call's whole input has streamed.
     */
    retext(id: string, text: string, input?: string, edit?: StepEdit) {
      if (!turn || !running.has(id)) return
      const line = clip(text.trim(), MAX_TEXT)
      const command = input?.trim()
      if (!line) return
      flush([], [{ id, text: line, ...(command ? { input: head(command, MAX_INPUT) } : {}), ...(edit ? { edit } : {}) }])
    },
    /** Steps and a cleared draft in one frame, as a whole message lands; with `keep`, the draft as it stands instead. */
    land(steps: LiveStep[], keep = false) {
      if (!turn) return
      if (!keep) draft = null
      flush(entries(steps, now()))
    },
    /**
     * Whether the draft shows `text`, the reply about to be stored in its
     * place (#453): then it goes out now, whole, and stays up until `end`.
     */
    handOver(text: string) {
      const d = typeof draft === 'function' ? draft() : draft
      if (!turn || d?.kind !== 'text' || d.text.trim() !== text.trim()) return false
      flush()
      return true
    },
  }
}

export type LiveTurn = ReturnType<typeof liveTurn>

/**
 * Collects streamed text into a draft per kind; a change of kind, or a
 * tool, turns the text so far into a step. For agents that stream plain
 * chunks (ACP, Codex). Chunks that arrive together (one read of the
 * agent's stdout) go out as one draft, once they've all been added:
 * `flush` sends it sooner, before a step or a question that must follow it.
 */
export function chunkedDraft(live: LiveSink) {
  let cur: ActivityDraft | null = null
  /** Whether a draft waits for the end of this tick. */
  let queued = false
  const flush = () => {
    if (!queued) return
    queued = false
    if (cur) live.draft({ ...cur })
  }
  const settle = () => {
    const done = cur
    cur = null
    queued = false
    live.draft(null)
    if (done?.text.trim()) live.step({ kind: done.kind, text: done.text })
  }
  return {
    add(kind: ActivityDraft['kind'], text: string) {
      if (!text) return
      if (cur && cur.kind !== kind) settle()
      cur ??= { kind, text: '' }
      cur.text += text
      if (queued) return
      queued = true
      queueMicrotask(flush)
    },
    /** The text so far goes out now, rather than at the end of the tick. */
    flush,
    /** The text so far becomes a step. */
    settle,
    /**
     * Hands the text so far to the reply that may take its place as the
     * turn ends (src/turns.ts): it stays up as the draft, sent now.
     */
    keep() {
      if (cur?.kind !== 'text') return
      flush()
      cur = null
    },
    /** Drops the text so far without a step (it landed some other way). */
    drop() {
      if (!cur) return
      cur = null
      queued = false
      live.draft(null)
    },
  }
}

type StreamBlock = { kind: 'text' | 'thinking'; text: string } | { kind: 'reply'; id: string | null; json: string } | { kind: 'input' }

/** Reads a streamed block as a draft; the reply tool's text is parsed out of its JSON only then. */
function readDraft(b: StreamBlock): LazyDraft {
  if (b.kind === 'input') return () => null
  if (b.kind !== 'reply') return () => ({ kind: b.kind, text: b.text })
  return () => {
    const text = partialJsonString(b.json, 'text')
    return text ? { kind: 'text', text } : null
  }
}

/** A tool result's text: a string, or its text blocks joined by `sep`. */
function resultText(c: unknown, sep: string): string {
  if (typeof c === 'string') return c
  return Array.isArray(c) ? c.map((x) => (isRecord(x) && typeof x.text === 'string' ? x.text : '')).join(sep) : ''
}

/**
 * How a Claude Code call ended. A Bash command that exits non-zero is an
 * error whose text starts `Exit code N`: that line is its exit code, the
 * rest what it printed.
 */
function claudeEnd(failed: boolean, printed: string | undefined): ToolEnd {
  const exit = failed && printed !== undefined ? /^Exit code (-?\d+)(?:\n|$)/.exec(printed) : null
  return exit ? { failed, exit_code: Number(exit[1]), output: printed?.slice(exit[0].length) } : { failed, output: printed }
}

/**
 * Follows the mate's Claude Code stream for one turn at a time. `begin`
 * starts a turn, `feed` takes every SDK message, `end` closes the turn.
 */
export function activityTracker(send: (f: LiveRequest) => void, now: () => number = Date.now, throttleMs = THROTTLE_MS, busy: BusyOptions = {}) {
  const live = liveTurn(send, now, throttleMs, busy)
  /** The text of files being written, sent as it streams (src/step-input.ts). */
  const inputs = inputStreamer(send, now, throttleMs)
  /** Tool calls in the message landing now, started once it has. */
  const pending: [string, string][] = []
  /** The block being streamed: text, thinking, or the reply tool's input. */
  let block: StreamBlock | null = null
  /** The block's draft, read at the flush rather than on every token. */
  let lazy: LazyDraft | null = null
  /** Tool steps already shown, from their first streamed event, awaiting their line. */
  const early = new Set<string>()
  /** Finished text/thinking blocks of the streaming message, not yet landed. */
  let finished: LiveStep[] = []
  /** How many of them went out ahead of an early tool step. */
  let sentEarly = 0
  /** Calls to ttyl's own tools, whose refusals the mate handles itself. */
  const quietIds = new Set<string>()
  /** Bash calls, whose results are what their command printed. */
  const commands = new Set<string>()
  /** The reply tool's call whose words the draft still shows, until it has run. */
  let replying: string | null = null
  /** The text a landed message ended on, still the draft: the answer, unless more follows. */
  let last: string | null = null
  /** That text was no answer: it is a step after all. */
  const settleLast = () => {
    if (last !== null) live.land([{ kind: 'text', text: last }])
    last = null
  }

  return {
    begin(id: string) {
      inputs.abort()
      block = null
      early.clear()
      finished = []
      sentEarly = 0
      replying = null
      last = null
      quietIds.clear()
      commands.clear()
      live.begin(id)
    },

    end() {
      inputs.abort()
      block = null
      early.clear()
      finished = []
      sentEarly = 0
      replying = null
      commands.clear()
      settleLast()
      live.end()
    },

    /** {@link LiveTurn.handOver}: the turn's last text is the answer, stored as the reply. */
    handOver(text: string) {
      if (!live.handOver(text)) return false
      last = null
      return true
    },

    feed(message: unknown) {
      if (!live.turn || !isRecord(message) || message.parent_tool_use_id != null) return

      if (message.type === 'stream_event' && isRecord(message.event)) {
        const ev = message.event
        if (ev.type === 'content_block_start') {
          settleLast()
          const b = isRecord(ev.content_block) ? ev.content_block : {}
          const wasThinking = block?.kind === 'thinking'
          if ((block?.kind === 'text' || block?.kind === 'thinking') && block.text.trim()) finished.push({ kind: block.kind, text: block.text })
          block =
            b.type === 'text'
              ? { kind: 'text', text: '' }
              : b.type === 'thinking'
                ? { kind: 'thinking', text: '' }
                : b.type === 'tool_use' && typeof b.name === 'string' && REPLY_TOOLS.test(b.name)
                  ? { kind: 'reply', id: typeof b.id === 'string' ? b.id : null, json: '' }
                  : b.type === 'tool_use' && typeof b.id === 'string' && typeof b.name === 'string' && STREAMED[b.name]
                    ? { kind: 'input' }
                    : null
          lazy = block && readDraft(block)
          if (block?.kind === 'input') inputs.start(b.id as string, b.name as string)
          // A tool's input streams on its own; it is no text to show.
          const tool = !block || block.kind === 'input'
          if (tool && wasThinking) live.draft(null)
          if (
            tool &&
            b.type === 'tool_use' &&
            typeof b.id === 'string' &&
            typeof b.name === 'string' &&
            !QUIET_TOOLS.test(b.name) &&
            b.name !== 'TodoWrite' &&
            b.name !== 'ToolSearch'
          ) {
            // The step shows now, as its tool's name; its input is still
            // streaming, and the landed message gives it its line.
            const label = AGENT_TOOLS.has(b.name) ? 'Subagent' : b.name
            // What came before it in this message lands first: the
            // store only appends.
            if (finished.length) {
              sentEarly += finished.length
              live.land(finished.splice(0))
            }
            live.step({ kind: 'tool', text: label, id: b.id })
            early.add(b.id)
            live.toolStart(b.id, label)
          }
        } else if (ev.type === 'content_block_delta' && isRecord(ev.delta) && block) {
          const d = ev.delta
          if (block.kind === 'input') {
            if (d.type === 'input_json_delta' && typeof d.partial_json === 'string') inputs.delta(d.partial_json)
            return
          }
          if (block.kind === 'reply') {
            if (d.type !== 'input_json_delta' || typeof d.partial_json !== 'string') return
            block.json += d.partial_json
            live.draft(lazy!)
            return
          }
          if (d.type === 'text_delta' && typeof d.text === 'string' && block.kind === 'text') block.text += d.text
          else if (d.type === 'thinking_delta' && typeof d.thinking === 'string' && block.kind === 'thinking') block.text += d.thinking
          else return
          live.draft(lazy!)
        }
        return
      }

      if (message.type === 'assistant') {
        // The whole message landed: its blocks become steps, the draft
        // goes. A reply lands as the mate's message once the tool has run,
        // so it is no step, and its words stay up until then: the box
        // never goes blank before the reply takes their place.
        settleLast()
        const entries: LiveStep[] = []
        let skip = sentEarly
        finished = []
        sentEarly = 0
        for (const b of blocks(message)) {
          if (b.type === 'tool_use' && typeof b.id === 'string' && typeof b.name === 'string') inputs.land(b.id, b.name, b.input)
          const isText = b.type === 'text' && typeof b.text === 'string' && b.text.trim()
          const isThinking = b.type === 'thinking' && typeof b.thinking === 'string' && b.thinking.trim()
          if ((isText || isThinking) && skip > 0) {
            skip--
          } else if (isText) {
            entries.push({ kind: 'text', text: b.text as string })
          } else if (isThinking) {
            entries.push({ kind: 'thinking', text: b.thinking as string })
          } else if (b.type === 'tool_use' && typeof b.name === 'string' && quietTool(b.name, b.input)) {
            if (typeof b.id === 'string') quietIds.add(b.id)
          } else if (b.type === 'tool_use' && b.name === 'TodoWrite') {
            // Each call holds the whole list: the turn's plan, not a step.
            if (typeof b.id === 'string') quietIds.add(b.id)
            live.plan(planItems(isRecord(b.input) ? b.input.todos : undefined, 'content'))
          } else if (b.type === 'tool_use' && typeof b.name === 'string') {
            // A subagent shows as its own chip; here it is one line.
            const line = toolLine(b.name, b.input)
            const id = typeof b.id === 'string' ? b.id : undefined
            const command = b.name === 'Bash' && isRecord(b.input) && typeof b.input.command === 'string' ? b.input.command : undefined
            if (id) pending.push([id, line])
            if (id && command) commands.add(id)
            const text = AGENT_TOOLS.has(b.name) ? line.replace(/^(Agent|Task)\b/, 'Subagent') : line
            const edit = editOf(b.name, b.input)
            if (id && early.delete(id)) live.retext(id, text, command ?? toolInput(b.name, b.input), edit)
            else entries.push({ kind: 'tool', text, id, input: command ?? toolInput(b.name, b.input), ...(edit ? { edit } : {}) })
          }
        }
        // The text it ends on may be the answer, sent as the reply when the
        // turn ends without the tool: it stays up too, until more follows.
        last = block?.kind === 'text' && entries.at(-1)?.kind === 'text' ? entries.pop()!.text : null
        replying = block?.kind === 'reply' && lazy?.() ? block.id : null
        block = null
        live.land(entries, replying !== null || last !== null)
        for (const [id, line] of pending.splice(0)) live.toolStart(id, line)
        return
      }

      if (message.type === 'user') {
        const entries: LiveStep[] = []
        for (const b of blocks(message)) {
          if (b.type !== 'tool_result') continue
          const id = typeof b.tool_use_id === 'string' ? b.tool_use_id : undefined
          const failed = b.is_error === true
          if (id) inputs.end(id, failed)
          if (id) live.toolEnd(id, claudeEnd(failed, commands.has(id) ? resultText(b.content, '\n') : undefined))
          if (id && replying !== null && id === replying) {
            replying = null
            live.draft(null)
          }
          if (!failed || (id && quietIds.has(id))) continue
          entries.push({ kind: 'error', text: clip(resultText(b.content, ' ').trim() || 'Tool failed', 300) })
        }
        if (entries.length) live.step(...entries)
      }
    },
  }
}
