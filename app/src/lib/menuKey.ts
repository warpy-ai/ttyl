// A menu bar item that has a shortcut the window already handles (Mod+W,
// Mod+K, Mod+Shift+E…) sends its accelerator here (src-tauri/src/menus.rs). The
// window first runs the item on the current box (runMenuAction), and replays
// it as that key press only where it has no direct action, so the same
// handlers decide what it means, exactly as if it had been typed.

import type { Bridge } from './bridge.ts'
import { matches, pressOf, type KeyPress } from './keys.ts'

/** An accelerator's modifiers in the key table's words (lib/keys.ts). */
const MODIFIERS: Record<string, string> = { CmdOrCtrl: 'Mod', Cmd: 'Mod', Super: 'Mod', Alt: 'Alt', Option: 'Alt', Shift: 'Shift', Ctrl: 'Ctrl', Control: 'Ctrl' }

/** "Alt+CmdOrCtrl+A" → Alt+Mod+A as a key press; null if it isn't one we know. */
export function parseAccelerator(accel: string): KeyPress | null {
  const parts = accel.split('+')
  const last = parts.pop()
  if (!last || !/^[A-Za-z0-9`,./]$/.test(last)) return null
  const mods = parts.map((m) => MODIFIERS[m])
  if (mods.some((m) => m === undefined)) return null
  return pressOf([...mods, last.toUpperCase()].join('+'))
}

/** Plays the accelerator as a keydown where the keyboard is now. */
export function replayAccelerator(accel: string, doc: Document = document): boolean {
  const press = parseAccelerator(accel)
  if (!press) return false
  const target = doc.activeElement ?? doc.body
  const Event = (doc.defaultView as (typeof globalThis & Window) | null)?.KeyboardEvent ?? KeyboardEvent
  target.dispatchEvent(new Event('keydown', { ...press, bubbles: true, cancelable: true }))
  return true
}

/** What the window hears when a menu bar item is picked, before any key is replayed. */
export const MENU_KEY_EVENT = 'ttyl:menu-key'

/** What a menu item may act on: the bridge, and the box the window means (the addressed one, else the focused one). */
export interface MenuTarget {
  bridge: Pick<Bridge, 'toggleExpand' | 'toggleFocus' | 'hideBox' | 'askSessions' | 'askArchive' | 'arrangeBoxes' | 'minimizeAll' | 'cycleBoxes' | 'palette'>
  box: string | null
  /** The keyboard is inside that box: its own handlers decide, so the key is replayed (terminal Mod+Shift+W closes the terminal, Mod+Shift+S toggles the switcher). */
  inBox?: boolean
  /** The keyboard is in a side panel, a mate's or the Captain's: Mod+W closes its tab, so the key is replayed for the panel to answer. */
  inPanel?: boolean
  /** Toggles the Router panel (or Stand-up when Crew is off) directly from View › Router. */
  toggleRouter?: () => unknown
  /** The keyboard is in the router panel: View › Expand acts on it (#915). */
  inRouter?: boolean
  toggleRouterExpand?: () => unknown
  /** The Project home shows: Mod+K is its key (`home-captain`), so the key is replayed for the home to answer. */
  inHome?: boolean
  /** The keyboard is in a panel's own line (Captain or a mate): Mod+K is its re-aim, so the key is replayed for the line to answer. */
  inLine?: boolean
}

/**
 * Runs a menu item's action straight on the current box, with no key press
 * in between: a key press only reaches a box that holds the focus, and the
 * keyboard is mostly in the box's input line or the bar. False when the
 * item has no direct action (the window's own handlers take its key).
 */
export function runMenuAction(accel: string, { bridge, box, inBox, inPanel, toggleRouter, inRouter, toggleRouterExpand, inHome, inLine }: MenuTarget): boolean {
  const press = parseAccelerator(accel)
  if (!press) return false
  const run = (act: () => unknown) => (void act(), true)
  // With the keyboard in the box, a replayed key reaches it: let its handlers (and their shadows) answer.
  const onBox = (act: (id: string) => unknown) => (inBox && box ? false : run(() => box && act(box)))
  if (inPanel && (matches(press, 'box-hide') || matches(press, 'box-archive'))) return false
  if (matches(press, 'box-expand') && inRouter && toggleRouterExpand) return run(toggleRouterExpand)
  if (matches(press, 'box-expand')) return onBox((id) => bridge.toggleExpand(id))
  if (matches(press, 'box-focus')) return onBox((id) => bridge.toggleFocus(id))
  if (matches(press, 'box-sessions')) return onBox((id) => bridge.askSessions(id))
  if (matches(press, 'box-hide')) return onBox((id) => bridge.hideBox(id))
  if (matches(press, 'box-archive')) return onBox((id) => bridge.askArchive(id))
  if (matches(press, 'arrange')) return run(() => bridge.arrangeBoxes())
  if (matches(press, 'minimize-all')) return run(() => bridge.minimizeAll())
  if (matches(press, 'cycle')) return run(() => bridge.cycleBoxes())
  if (matches(press, 'palette')) return inHome || inLine ? false : run(() => bridge.palette(true))
  if (matches(press, 'router')) return toggleRouter ? run(toggleRouter) : false
  return false
}

/** Whether the keyboard sits inside the box `id` (the box root carries data-box). */
export function keyboardIn(id: string | null, doc: Document = document): boolean {
  return !!id && doc.activeElement?.closest('[data-box]')?.getAttribute('data-box') === id
}

/** A menu bar item arrived: the window acts on it, else its key is replayed (a settings window, Router, Inbox). */
export function runMenuKey(accel: string, win: Window = window): boolean {
  const Event = (win as unknown as typeof globalThis).CustomEvent ?? CustomEvent
  const heard = new Event(MENU_KEY_EVENT, { detail: accel, cancelable: true }) as CustomEvent<string>
  if (!win.dispatchEvent(heard)) return true
  return replayAccelerator(accel, win.document)
}
