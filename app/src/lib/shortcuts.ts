import { useEffect, useState } from 'react'
import type { Bridge } from './bridge.ts'
import { keyIndex, matches, modAlone, modDown } from './keys.ts'

/** How long Mod alone is held before the workspace row shows each mate's key. */
export const HOLD_MS = 400

/** The window's shortcuts (docs/DESIGN.md, "Shortcuts"). */
export function useWindowShortcuts(bridge: Bridge) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // The input bar handles its own keys first.
      if (e.defaultPrevented) return
      const mate = keyIndex(e, 'mate')
      const project = keyIndex(e, 'project')
      if (matches(e, 'arrange')) {
        e.preventDefault()
        bridge.arrangeBoxes()
      } else if (matches(e, 'minimize-all')) {
        e.preventDefault()
        bridge.minimizeAll()
      } else if (matches(e, 'voice-mode') && bridge.demo) {
        // In the app Alt+Mod+V is a global shortcut owned by the shell.
        e.preventDefault()
        bridge.voiceState().then((s) => bridge.voiceSetMode(s.mode === 'open_mic' ? 'push_to_talk' : 'open_mic'))
      } else if (matches(e, 'cycle')) {
        e.preventDefault()
        bridge.cycleBoxes()
      } else if (matches(e, 'inbox')) {
        e.preventDefault()
        bridge.inbox()
      } else if (mate >= 0 || project >= 0) {
        // Mod+1–Mod+9 a mate in the current project, Alt+Mod+1–Alt+Mod+9 a project: the input
        // bar knows the roster, so it takes the keyboard and acts.
        e.preventDefault()
        void bridge.focusBar()
        bridge.numberKey(mate >= 0 ? 'mate' : 'project', (mate >= 0 ? mate : project) + 1)
      } else if (matches(e, 'palette')) {
        // Mod+K: the command palette, in the input bar.
        e.preventDefault()
        bridge.palette()
      } else if (matches(e, 'project-view')) {
        // Mod+P: the current project's view, as a sheet.
        e.preventDefault()
        void bridge.showProject()
      } else if (matches(e, 'focus-bar')) {
        // Mod+L: back to the input bar from a box, the dock or the huddle.
        e.preventDefault()
        void bridge.focusBar()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [bridge])
}

/**
 * Whether Mod alone has been held for `HOLD_MS`, like a tab bar's key hints.
 * Any other key on the way (an ordinary Mod shortcut) cancels it, and so does
 * letting go or leaving the window.
 */
export function useModHold(ms = HOLD_MS): boolean {
  const [held, setHeld] = useState(false)
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const stop = () => {
      clearTimeout(timer)
      timer = undefined
      setHeld(false)
    }
    const down = (e: KeyboardEvent) => {
      if (!modAlone(e)) return stop()
      timer ??= setTimeout(() => setHeld(true), ms)
    }
    const up = (e: KeyboardEvent) => !modDown(e) && stop()
    window.addEventListener('keydown', down, true)
    window.addEventListener('keyup', up, true)
    window.addEventListener('blur', stop)
    return () => {
      clearTimeout(timer)
      window.removeEventListener('keydown', down, true)
      window.removeEventListener('keyup', up, true)
      window.removeEventListener('blur', stop)
    }
  }, [ms])
  return held
}
