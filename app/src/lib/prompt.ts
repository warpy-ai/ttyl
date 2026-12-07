// One prompt at a time over the input bar (docs/PROJECTS-PHASE-6.md, "The
// data shape"). Opening one replaces the one open; Mod+K and Esc close it the
// same way, for good, so nothing comes back when the palette closes.

import type { RouteView, SessionView } from './types.ts'

export type Prompt =
  /** Mod+R: the roster a route's message goes to instead. */
  | { kind: 'reassign'; route: RouteView }
  /** Mod+K "Answer the proposal…": which proposal goes on the card. */
  | { kind: 'answer' }
  /** A session's new mate. */
  | { kind: 'move'; session: SessionView }
  /** Mod+K "Pick up from the backlog…": the list, then the picked session's roster. */
  | { kind: 'pickup'; session: SessionView | null }
  /** Mod+0: the stack. */
  | { kind: 'inbox' }
  /** `/hosts`: the fleet, grouped by machine (docs/HOSTS.md, "Hosts panel"). */
  | { kind: 'hosts' }
  /** The @ or / menu over what is typed in the field. */
  | { kind: 'options'; text: string }

/**
 * The prompt open over the bar, and the field text whose @ or / menu was
 * closed. The rosters type in their own field and the stack reads the
 * bar's, so none takes the field's text: closing gives it back as it was.
 * Closing the menu keeps the text and keeps the menu shut until it changes.
 */
export type Slot = { prompt: Prompt | null; shut: string | null }

export const EMPTY: Slot = { prompt: null, shut: null }

/** Closes the open prompt, as Esc does and as Mod+K does before the palette opens. */
export function close(slot: Slot): Slot {
  return { prompt: null, shut: slot.prompt?.kind === 'options' ? slot.prompt.text : slot.shut }
}

/** Opens `next` in place of the open prompt, which closes as it would on Esc. */
export function open(slot: Slot, next: Prompt): Slot {
  return { ...close(slot), prompt: next }
}

/**
 * The @ or / menu for the field: it opens over the field's text when there
 * are options and Esc didn't shut it for this text, and closes when there
 * are none. Any other change leaves the slot as it is.
 */
export function syncOptions(slot: Slot, text: string, hasOptions: boolean): Slot {
  const menu = slot.prompt?.kind === 'options' ? slot.prompt : null
  if (!hasOptions) return menu || slot.shut !== null ? { prompt: menu ? null : slot.prompt, shut: null } : slot
  if (text === slot.shut || menu?.text === text) return slot
  if (menu) return { prompt: { kind: 'options', text }, shut: null }
  return open({ ...slot, shut: null }, { kind: 'options', text })
}
