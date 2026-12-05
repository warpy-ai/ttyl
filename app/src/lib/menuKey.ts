// A menu bar item that has a shortcut the window already handles (⌘W,
// ⌘K, ⌘⇧E…) sends its accelerator here (src-tauri/src/menus.rs). The
// window replays it as that key press, so the same handlers decide what it
// means, exactly as if it had been typed.

export type MenuKeyPress = Pick<KeyboardEventInit, 'key' | 'code' | 'metaKey' | 'altKey' | 'shiftKey' | 'ctrlKey'>

const NAMED: Record<string, [code: string, key: string]> = {
  '`': ['Backquote', '`'],
  ',': ['Comma', ','],
  '.': ['Period', '.'],
  '/': ['Slash', '/'],
}

/** "Alt+CmdOrCtrl+A" → ⌥⌘A as a key press; null if it isn't one we know. */
export function parseAccelerator(accel: string): MenuKeyPress | null {
  const parts = accel.split('+')
  const last = parts.pop()
  if (!last) return null
  const press: MenuKeyPress = { metaKey: false, altKey: false, shiftKey: false, ctrlKey: false }
  for (const m of parts) {
    if (m === 'CmdOrCtrl' || m === 'Cmd' || m === 'Super') press.metaKey = true
    else if (m === 'Alt' || m === 'Option') press.altKey = true
    else if (m === 'Shift') press.shiftKey = true
    else if (m === 'Ctrl' || m === 'Control') press.ctrlKey = true
    else return null
  }
  if (/^[A-Za-z]$/.test(last)) {
    press.code = `Key${last.toUpperCase()}`
    press.key = press.shiftKey ? last.toUpperCase() : last.toLowerCase()
  } else if (/^[0-9]$/.test(last)) {
    press.code = `Digit${last}`
    press.key = last
  } else if (NAMED[last]) {
    ;[press.code, press.key] = NAMED[last]
  } else return null
  return press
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
