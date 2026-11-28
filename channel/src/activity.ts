// What the mate is doing during a turn, live, for its box in the app: the
// text it writes as it streams, its thinking, and each tool it runs. The
// worker turns on the SDK's `includePartialMessages`, so text arrives as
// deltas (`stream_event`) before each whole `assistant` message lands.
// Only the mate's own thread: subagents have their transcripts already
// (src/subagents.ts).
//
// Finished steps go out as `activity` entries at once; the text still being
// written goes out as a `draft`, at most every THROTTLE_MS, and is cleared
// when its message lands as an entry. ttyld keeps the turn's steps, so the
// box can open halfway through and still show them.

import type { ActivityDraft, Request, SubagentEntry } from './protocol.ts'
import { AGENT_TOOLS, toolLine } from './subagents.ts'

type ActivityRequest = Extract<Request, { type: 'activity' }>

/** Characters kept per entry, and of the draft (its tail). */
const MAX_TEXT = 4000
const MAX_DRAFT = 4000
export const THROTTLE_MS = 120

/** ttyl's own tools: the reply lands as a message, the rest are bookkeeping. */
const QUIET_TOOLS = /^mcp__ttyl__(reply|pass|set_status|suggest_name)$/

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s)
const tail = (s: string, n: number) => (s.length > n ? `…${s.slice(s.length - n + 1)}` : s)

function blocks(message: Record<string, unknown>): Record<string, unknown>[] {
  const content = isRecord(message.message) ? message.message.content : undefined
  return Array.isArray(content) ? content.filter(isRecord) : []
}

/**
 * Follows the mate's stream for one turn at a time. `begin` starts a turn
 * (its id is the owner message it answers), `feed` takes every SDK message,
 * `end` closes the turn. Frames go to `send`, never awaited by the caller.
 */
export function activityTracker(send: (f: ActivityRequest) => void, now: () => number = Date.now, throttleMs = THROTTLE_MS) {
  let turn: string | null = null
  /** The block being streamed, if it is text or thinking. */
  let draft: ActivityDraft | null = null
  /** The draft the app last saw ('' for none). */
  let sentDraft = ''
  let timer: ReturnType<typeof setTimeout> | null = null

  const draftKey = (d: ActivityDraft | null) => (d && d.text.trim() ? `${d.kind}:${d.text}` : '')

  function flush(entries: SubagentEntry[] = []) {
    if (timer) clearTimeout(timer)
    timer = null
    if (!turn) return
    const key = draftKey(draft)
    const changed = key !== sentDraft
    if (!entries.length && !changed) return
    const frame: ActivityRequest = { type: 'activity', turn }
    if (entries.length) frame.entries = entries
    if (changed) frame.draft = key ? { kind: draft!.kind, text: tail(draft!.text, MAX_DRAFT) } : null
    sentDraft = key
    send(frame)
  }

  function later() {
    if (!timer) timer = setTimeout(() => flush(), throttleMs)
  }

  return {
    begin(id: string) {
      if (turn) this.end()
      turn = id
      draft = null
      sentDraft = ''
      send({ type: 'activity', turn: id })
    },

    end() {
      if (!turn) return
      if (timer) clearTimeout(timer)
      timer = null
      send({ type: 'activity', turn, done: true })
      turn = null
      draft = null
      sentDraft = ''
    },

    feed(message: unknown) {
      if (!turn || !isRecord(message) || message.parent_tool_use_id != null) return

      if (message.type === 'stream_event' && isRecord(message.event)) {
        const ev = message.event
        if (ev.type === 'content_block_start') {
          const b = isRecord(ev.content_block) ? ev.content_block : {}
          draft = b.type === 'text' ? { kind: 'text', text: '' } : b.type === 'thinking' ? { kind: 'thinking', text: '' } : null
        } else if (ev.type === 'content_block_delta' && isRecord(ev.delta) && draft) {
          const d = ev.delta
          if (d.type === 'text_delta' && typeof d.text === 'string' && draft.kind === 'text') draft.text += d.text
          else if (d.type === 'thinking_delta' && typeof d.thinking === 'string' && draft.kind === 'thinking') draft.text += d.thinking
          else return
          later()
        }
        return
      }

      if (message.type === 'assistant') {
        // The whole message landed: its blocks become steps, the draft goes.
        const at = now()
        const entries: SubagentEntry[] = []
        for (const b of blocks(message)) {
          if (b.type === 'text' && typeof b.text === 'string' && b.text.trim()) {
            entries.push({ kind: 'text', text: clip(b.text.trim(), MAX_TEXT), at })
          } else if (b.type === 'thinking' && typeof b.thinking === 'string' && b.thinking.trim()) {
            entries.push({ kind: 'thinking', text: clip(b.thinking.trim(), MAX_TEXT), at })
          } else if (b.type === 'tool_use' && typeof b.name === 'string' && !QUIET_TOOLS.test(b.name)) {
            // A subagent shows as its own chip; here it is one line.
            const line = toolLine(b.name, b.input)
            entries.push({ kind: 'tool', text: AGENT_TOOLS.has(b.name) ? line.replace(/^(Agent|Task)\b/, 'Subagent') : line, at })
          }
        }
        draft = null
        flush(entries)
        return
      }

      if (message.type === 'user') {
        const at = now()
        const entries: SubagentEntry[] = []
        for (const b of blocks(message)) {
          if (b.type !== 'tool_result' || b.is_error !== true) continue
          const c = b.content
          const text =
            typeof c === 'string'
              ? c
              : Array.isArray(c)
                ? c.map((x) => (isRecord(x) && typeof x.text === 'string' ? x.text : '')).join(' ')
                : ''
          entries.push({ kind: 'error', text: clip(text.trim() || 'Tool failed', 300), at })
        }
        if (entries.length) flush(entries)
      }
    },
  }
}
