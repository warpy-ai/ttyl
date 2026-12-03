import { useEffect } from 'react'
import type { Bridge } from './bridge.ts'
import { keyIndex, matches } from './keys.ts'
import type { MateView } from './types.ts'

/** The window's shortcuts (docs/DESIGN.md, "Shortcuts"). */
export function useWindowShortcuts(bridge: Bridge) {
  useEffect(() => {
    /** ⌘1–9 switches the input to mate N and shows its box; ⌘0 opens the inbox. */
    async function switchTo(n: number) {
      if (n === 0) return bridge.inbox()
      // The input bar takes the keyboard at once; the box follows.
      void bridge.focusBar()
      const open = await bridge.api<MateView[]>('GET', '/v1/mates').catch(() => [] as MateView[])
      {
        const c = open.find((x) => x.number === n)
        if (!c) return
        bridge.setTarget([{ kind: 'mate', id: c.id }])
        await bridge.openBox(c.id, { focus: false })
      }
    }

    const onKey = (e: KeyboardEvent) => {
      // The input bar handles its own keys first (⌘1–9 there too).
      if (e.defaultPrevented) return
      const n = keyIndex(e, 'mate')
      if (matches(e, 'arrange')) {
        e.preventDefault()
        bridge.arrangeBoxes()
      } else if (matches(e, 'minimize-all')) {
        e.preventDefault()
        bridge.minimizeAll()
      } else if (matches(e, 'voice-mode') && bridge.demo) {
        // In the app ⌥⌘V is a global shortcut owned by the shell.
        e.preventDefault()
        bridge.voiceState().then((s) => bridge.voiceSetMode(s.mode === 'open_mic' ? 'push_to_talk' : 'open_mic'))
      } else if (matches(e, 'cycle')) {
        e.preventDefault()
        bridge.cycleBoxes()
      } else if (matches(e, 'inbox') || n >= 0) {
        e.preventDefault()
        void switchTo(n + 1)
      } else if (matches(e, 'palette')) {
        // ⌘K: the command palette, in the input bar.
        e.preventDefault()
        bridge.palette()
      } else if (matches(e, 'focus-bar')) {
        // ⌘L: back to the input bar from a box, the dock or the huddle.
        e.preventDefault()
        void bridge.focusBar()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [bridge])
}
