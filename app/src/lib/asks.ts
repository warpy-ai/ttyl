// What a mate is waiting on you for, and the keys that answer it, so you can
// work with mates from the keyboard alone (docs/DESIGN.md, "Answering from
// the keyboard"). Pure, so the rules are easy to test.

import { matches, type KeyPress } from './keys.ts'
import { openPass } from './memory-pass.ts'
import type { ApprovalView, MemoryPassView, MergeView, MessageView } from './types.ts'

export type Ask =
  | { kind: 'approval'; approval: ApprovalView }
  | { kind: 'merge'; merge: MergeView }
  | { kind: 'memory_pass'; pass: MemoryPassView }
  | { kind: 'options'; options: string[] }

/** At most nine options get a number key. */
export const MAX_KEYED = 9

/** The suggested answers under the latest message, while it is still the mate's question. */
export function latestOptions(messages: MessageView[]): string[] {
  const last = messages[messages.length - 1]
  if (!last || last.role !== 'mate' || !last.options?.length) return []
  return last.options
}

/**
 * The one thing a mate is waiting on, most urgent first: an approval (the
 * mate is blocked on it), then a merge, then a memory pass it proposed,
 * then a question with options.
 */
export function pendingAsk(
  mateId: string,
  approvals: ApprovalView[],
  merges: MergeView[],
  messages: MessageView[],
): Ask | null {
  const approval = approvals.find((a) => a.mate_id === mateId)
  if (approval) return { kind: 'approval', approval }
  const merge = merges.find((m) => m.mate_id === mateId && m.state === 'open')
  if (merge) return { kind: 'merge', merge }
  const pass = openPass(messages)
  if (pass) return { kind: 'memory_pass', pass }
  const options = latestOptions(messages)
  return options.length ? { kind: 'options', options } : null
}

/** `Digit3` → 2 (the third option), or null for anything else. */
export function optionIndex(code: string, count: number): number | null {
  const m = /^(?:Digit|Numpad)([1-9])$/.exec(code)
  if (!m) return null
  const i = Number(m[1]) - 1
  return i < Math.min(count, MAX_KEYED) ? i : null
}

/** True when a key press is going into a text field and must be left alone. */
export function typingIn(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null
  if (!el || !el.tagName) return false
  return el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable
}

/**
 * What a card's window-wide keys mean: Mod+Enter yes, Mod+Backspace no. A key going into a
 * text field is the field's: there Mod+Backspace deletes the line, and the input bar
 * answers the card itself on an empty field. A held key answers nothing: the bar's
 * Mod+Enter opens an approval's card, and its repeats must not allow it unseen.
 */
export function cardKey(e: KeyPress & Pick<KeyboardEvent, 'defaultPrevented' | 'target' | 'repeat'>): 'yes' | 'no' | null {
  if (e.defaultPrevented || e.repeat || typingIn(e.target)) return null
  return matches(e, 'card-yes') ? 'yes' : matches(e, 'card-no') ? 'no' : null
}
