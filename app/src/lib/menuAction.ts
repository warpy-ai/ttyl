// A menu bar item that has a shortcut sends its accelerator here
// (src-tauri/src/menus.rs). The window runs what it means on the current
// box or the window itself, by id: no key press is replayed through the
// focus, because since the inline input (#683) the focus is usually not in
// a box, and a box's own listener never heard it (#849).

import type { Bridge } from './bridge.ts'
import { replayAccelerator } from './menuKey.ts'

/** What an action needs from the window. */
export interface MenuDeps {
  bridge: Bridge
  /** The box a box action acts on: the focused one, else the newest open. */
  current(): string | null
  /** Mod+0: the router panel, or the stand-up where Crew is off. */
  router(): void
}

/** Accelerator → the action it runs. `null` ids are replayed (see `menuAction`). */
const ACTIONS: Record<string, (d: MenuDeps, id: string | null) => void> = {
  'CmdOrCtrl+K': (d) => d.bridge.palette(),
  'CmdOrCtrl+0': (d) => d.router(),
  'CmdOrCtrl+B': (d) => void d.bridge.toggleInboxColumn(),
  'CmdOrCtrl+Shift+S': (d, id) => id && void d.bridge.askSessions(id),
  'CmdOrCtrl+Shift+E': (d, id) => id && void d.bridge.toggleExpand(id),
  'CmdOrCtrl+Shift+F': (d, id) => id && void d.bridge.toggleFocus(id),
  'Alt+CmdOrCtrl+M': (d) => void d.bridge.minimizeAll(),
  'Alt+CmdOrCtrl+A': (d) => void d.bridge.arrangeBoxes(),
  'CmdOrCtrl+`': (d) => void d.bridge.cycleBoxes(),
  'CmdOrCtrl+W': (d, id) => id && void d.bridge.hideBox(id),
  'CmdOrCtrl+T': (d, id) => id && void d.bridge.askView(id, 'new-terminal'),
}

/** Runs the menu item's accelerator; true if it did something. */
export function menuAction(accel: string, d: MenuDeps): boolean {
  const run = ACTIONS[accel]
  // Mod+Shift+W closes a terminal tab or archives, by the tab the box shows: only the box knows.
  if (!run) return replayAccelerator(accel)
  run(d, d.current())
  return true
}

/** The accelerators that run by id, for the tests. */
export const MENU_ACCELERATORS = Object.keys(ACTIONS)
