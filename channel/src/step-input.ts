// A tool call's input as the model writes it (#839, the live canvas).
//
// Claude streams every tool call's input as `input_json_delta`. For the
// tools that write a file (`Write`, `Edit`, `MultiEdit`) and ttyl's
// `artifact`, the path comes first and then the text, and ttyld shows it as
// it grows. This reads the partial JSON and sends `step_input` frames: the
// path once known, then what each text field gained, at most every
// THROTTLE_MS; `end` when the call's result came, or the turn stopped
// before it. Generic on purpose: a tool is a row of STREAMED, any of its
// string fields can stream (#840 draws code diffs from the same frames).

import type { Request } from './protocol.ts'
import { partialJsonString } from './partial-json.ts'

export type StepInputRequest = Extract<Request, { type: 'step_input' }>

/** The tools whose input streams: the field naming their file, and the text fields. */
export const STREAMED: Record<string, { path: string; fields: string[] }> = {
  Write: { path: 'file_path', fields: ['content'] },
  Edit: { path: 'file_path', fields: ['old_string', 'new_string'] },
  // Its edits are a list of objects: the path is all that shows early.
  MultiEdit: { path: 'file_path', fields: [] },
  mcp__ttyl__artifact: { path: 'path', fields: ['content', 'patch'] },
}

/** Characters of one field sent as it streams; the rest arrives with the file. */
const MAX_FIELD = 1 << 20
/** Characters in one frame, so a whole-file first frame stays small for the socket. */
const MAX_FRAME = 64 * 1024

interface Call {
  tool: string
  json: string
  path: string | null
  pathSent: boolean
  /** Characters of each field already sent. */
  sent: Record<string, number>
}

/** `s` without a high surrogate cut off at its end, which can't be sent alone. */
const whole = (s: string) => (s && /[\uD800-\uDBFF]/.test(s[s.length - 1]) ? s.slice(0, -1) : s)

export function inputStreamer(send: (f: StepInputRequest) => void, now: () => number, throttleMs: number) {
  /** The call whose input is streaming now. */
  let current: { id: string; call: Call } | null = null
  /** Calls whose input is complete, awaiting their result. */
  const open = new Map<string, Call>()
  let timer: ReturnType<typeof setTimeout> | null = null
  let last = -Infinity

  const emit = (id: string, call: Call, field: string, append: string) => {
    for (let i = 0; i < append.length; ) {
      let end = Math.min(append.length, i + MAX_FRAME)
      if (end < append.length && /[\uD800-\uDBFF]/.test(append[end - 1])) end--
      send({ type: 'step_input', id, tool: call.tool, ...(call.path ? { path: call.path } : {}), field, append: append.slice(i, end) })
      i = end
    }
  }

  /** What the call's JSON says so far, sent as what is new. */
  const flushCall = (id: string, call: Call, input?: Record<string, unknown>) => {
    const spec = STREAMED[call.tool]
    if (!spec) return
    const read = (key: string) => {
      const v = input ? input[key] : undefined
      return typeof v === 'string' ? v : partialJsonString(call.json, key)
    }
    const path = read(spec.path)
    if (path && !call.path) call.path = path
    if (call.path && !call.pathSent) {
      call.pathSent = true
      emit(id, call, 'path', call.path)
    }
    for (const field of spec.fields) {
      const text = read(field)
      const from = call.sent[field] ?? 0
      if (text === null || from >= MAX_FIELD) continue
      // A cut that ends on half a character waits for the rest, unless the input is complete.
      const upto = whole(input ? text : text.slice(0, MAX_FIELD))
      if (upto.length <= from) continue
      call.sent[field] = upto.length
      emit(id, call, field, upto.slice(from, MAX_FIELD))
    }
  }

  const flush = () => {
    if (timer) clearTimeout(timer)
    timer = null
    last = now()
    if (current) flushCall(current.id, current.call)
  }

  return {
    /** A tool call began streaming its input. Only the tools in STREAMED do anything. */
    start(id: string, tool: string) {
      if (!STREAMED[tool]) return
      // A call still streaming is parked: its message lands after this one began.
      if (current) {
        if (timer) clearTimeout(timer)
        timer = null
        flushCall(current.id, current.call)
        open.set(current.id, current.call)
      }
      current = { id, call: { tool, json: '', path: null, pathSent: false, sent: {} } }
    },
    /** More of its JSON, sent within `throttleMs`. */
    delta(partial: string) {
      if (!current) return
      current.call.json += partial
      if (timer) return
      const wait = Math.max(0, last + throttleMs - now())
      if (wait === 0) return flush()
      timer = setTimeout(flush, wait)
      ;(timer as { unref?: () => void }).unref?.()
    },
    /**
     * The message holding the call landed, its whole input in hand: what the
     * stream didn't get out goes now (all of it, if the agent didn't stream).
     */
    land(id: string, tool: string, input: unknown) {
      if (!STREAMED[tool] || typeof input !== 'object' || input === null) return
      const same = current?.id === id
      const call = same ? current!.call : (open.get(id) ?? { tool, json: '', path: null, pathSent: false, sent: {} })
      if (same) {
        if (timer) clearTimeout(timer)
        timer = null
        current = null
      }
      flushCall(id, call, input as Record<string, unknown>)
      open.set(id, call)
    },
    /** The call's result came. */
    end(id: string, failed: boolean) {
      const call = open.get(id)
      if (!call) return
      open.delete(id)
      send({ type: 'step_input', id, tool: call.tool, ...(call.path ? { path: call.path } : {}), field: '', append: '', end: failed ? 'failed' : 'done' })
    },
    /** The turn ended: calls still open never got their result. */
    abort() {
      if (timer) clearTimeout(timer)
      timer = null
      const calls = [...open]
      if (current) calls.push([current.id, current.call])
      current = null
      open.clear()
      for (const [id, call] of calls) {
        if (!call.pathSent) continue
        send({ type: 'step_input', id, tool: call.tool, ...(call.path ? { path: call.path } : {}), field: '', append: '', end: 'failed' })
      }
    },
  }
}
