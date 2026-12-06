// A menu bar item that has a shortcut the window already handles (Mod+W,
// Mod+K, Mod+Shift+E…) sends its accelerator here (src-tauri/src/menus.rs). The
// window replays it as that key press, so the same handlers decide what it
// means, exactly as if it had been typed.

import { pressOf, type KeyPress } from './keys.ts'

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
