// ↑ and ↓ in an empty input bar walk back through what you said before,
// like a shell (docs/DESIGN.md, "Input bar").

import type { MessageView } from './types.ts'

/** The most prompts ↑ reaches back through. */
export const HISTORY_MAX = 50

/**
 * Your own earlier prompts to one mate, newest first: typed or spoken
 * messages, not routines or work another mate handed over. A prompt sent
 * twice in a row shows once.
 */
export function promptHistory(messages: MessageView[]): string[] {
  const out: string[] = []
  for (let i = messages.length - 1; i >= 0 && out.length < HISTORY_MAX; i--) {
    const m = messages[i]!
    if (m.role !== 'user' || m.from || m.routine || m.wrap_up || m.memory_pass || !m.text.trim()) continue
    if (out[out.length - 1] !== m.text) out.push(m.text)
  }
  return out
}

/** Adds a sent prompt to a newest-first list kept by the bar itself. */
export function remember(list: string[], text: string): string[] {
  const t = text.trim()
  if (!t || list[0] === t) return list
  return [t, ...list].slice(0, HISTORY_MAX)
}

/** Where you are in the history: -1 is your own (empty) draft. */
export interface Recall {
  index: number
  text: string
}

/**
 * One step through `history` (newest first). `up` goes back in time. Null
 * means nothing to recall; `{ index: -1, text: '' }` is back at an empty field.
 */
export function step(history: string[], at: Recall | null, up: boolean): Recall | null {
  const i = (at?.index ?? -1) + (up ? 1 : -1)
  if (i >= history.length) return null
  if (i < 0) return at ? { index: -1, text: '' } : null
  return { index: i, text: history[i]! }
}
