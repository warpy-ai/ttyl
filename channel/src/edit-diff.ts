// What an edit step carries for the inline diff card (#840): the old and
// new strings of a Claude Code `Edit`, `MultiEdit` or `Write` call, capped
// so a big rewrite never floods the app. The file's path is the step's
// `input`; the card reads the text from here.

import type { StepEdit } from './protocol.ts'

/** Characters kept of one old or new string. */
export const MAX_SIDE = 6000
/** Edits kept of one `MultiEdit`. */
export const MAX_EDITS = 8
/** Characters kept over all of a call's strings. */
export const MAX_TOTAL = 16000

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** The call's change, or undefined when it isn't an edit tool's or holds none. */
export function editOf(tool: string, input: unknown): StepEdit | undefined {
  if (!isRecord(input)) return undefined
  const pairs: [string, string][] = []
  if (tool === 'Write') {
    if (typeof input.content !== 'string') return undefined
    pairs.push(['', input.content])
  } else if (tool === 'Edit') {
    if (typeof input.new_string !== 'string') return undefined
    pairs.push([typeof input.old_string === 'string' ? input.old_string : '', input.new_string])
  } else if (tool === 'MultiEdit' && Array.isArray(input.edits)) {
    for (const e of input.edits) if (isRecord(e) && typeof e.new_string === 'string') pairs.push([typeof e.old_string === 'string' ? e.old_string : '', e.new_string])
  } else return undefined
  if (!pairs.length) return undefined
  let cut = pairs.length > MAX_EDITS
  let room = MAX_TOTAL
  const edits = []
  for (const [o, n] of pairs.slice(0, MAX_EDITS)) {
    if (room <= 0) {
      cut = true
      break
    }
    const old = o.slice(0, Math.min(MAX_SIDE, room))
    room -= old.length
    const neu = n.slice(0, Math.min(MAX_SIDE, Math.max(room, 0)))
    room -= neu.length
    if (old.length < o.length || neu.length < n.length) cut = true
    edits.push({ old, new: neu })
  }
  return { ...(tool === 'Write' ? { write: true } : {}), edits, ...(cut ? { cut: true } : {}) }
}
