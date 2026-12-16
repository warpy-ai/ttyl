// Live code and inline diffs (#840). An edit step's change as rows a card
// can draw, from the old and new strings of the call: while the model
// streams them (`step_input` events, kept per call here) and once the step
// carries its capped `edit`. Strings come from the session and are
// untrusted: rows are text.

import { createContext, useContext } from 'react'
import type { EditPair, StepEdit, StreamEvent } from './types.ts'

type InputEvent = Extract<StreamEvent, { type: 'step_input' }>

/** What streamed so far of one edit call. */
export interface LiveEdit {
  path?: string
  old: string
  new: string
}

/** Characters kept of one side, as ttyld caps what it sends. */
const MAX_SIDE = 16 * 1024
/** Calls whose streamed text is kept. */
const MAX_CALLS = 24

/** `live` after `ev`: the call's strings grown by what came. */
export function applyStepInput(live: Record<string, LiveEdit>, ev: InputEvent): Record<string, LiveEdit> {
  const side = ev.field === 'old_string' ? 'old' : ev.field === 'new_string' || ev.field === 'content' ? 'new' : null
  const prev = live[ev.id]
  if (!side) return prev || !ev.path ? live : { ...live, [ev.id]: { path: ev.path, old: '', new: '' } }
  const next: LiveEdit = { path: prev?.path ?? ev.path, old: prev?.old ?? '', new: prev?.new ?? '' }
  next[side] = (next[side] + ev.append).slice(0, MAX_SIDE)
  const out = { ...live, [ev.id]: next }
  // A turn can write many files: the oldest calls' text is the first to go.
  const keys = Object.keys(out)
  for (const k of keys.slice(0, Math.max(0, keys.length - MAX_CALLS))) delete out[k]
  return out
}

export type EditRow = { t: 'add' | 'del' | 'ctx'; text: string }

/** Lines of a string, none for the empty string. */
const lines = (s: string) => (s === '' ? [] : s.replace(/\n$/, '').split('\n'))

/**
 * One edit as rows: the lines both sides share at the start and end stay
 * as context (at most `keep` of each), the lines between are removed, then
 * added. A string written whole is all added.
 */
export function editRows(pair: EditPair, keep = 2): EditRow[] {
  const a = lines(pair.old)
  const b = lines(pair.new)
  let head = 0
  while (head < a.length && head < b.length && a[head] === b[head]) head++
  let tail = 0
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++
  const ctx = (xs: string[]): EditRow[] => xs.map((text) => ({ t: 'ctx', text }))
  return [
    ...ctx(a.slice(Math.max(0, head - keep), head)),
    ...a.slice(head, a.length - tail).map((text): EditRow => ({ t: 'del', text })),
    ...b.slice(head, b.length - tail).map((text): EditRow => ({ t: 'add', text })),
    ...ctx(a.slice(a.length - tail, a.length - tail + Math.min(tail, keep))),
  ]
}

/** `+n −m` of one edit. */
export function editStat(rows: EditRow[]): { add: number; del: number } {
  return { add: rows.filter((r) => r.t === 'add').length, del: rows.filter((r) => r.t === 'del').length }
}

/** The change a step shows: its own once whole, else what streamed so far. */
export function editOf(edit: StepEdit | undefined, live: LiveEdit | undefined): StepEdit | undefined {
  if (edit) return edit
  if (!live || (!live.old && !live.new)) return undefined
  return { write: !live.old, edits: [{ old: live.old, new: live.new }], cut: live.new.length >= MAX_SIDE || live.old.length >= MAX_SIDE }
}

/** What a turn changed, as the box was told when it ended. */
export interface ChangeTotals {
  files: number
  additions: number
  deletions: number
}

export interface StepEditsValue {
  /** Streaming edits by call id. */
  live: Record<string, LiveEdit>
  /** Totals by turn id. */
  changes: Record<string, ChangeTotals>
  /** Opens the Changes tab of a turn in the side panel. */
  openChanges: (turn: string) => void
}

export const StepEditsContext = createContext<StepEditsValue>({ live: {}, changes: {}, openChanges: () => {} })
export const useStepEdits = () => useContext(StepEditsContext)
