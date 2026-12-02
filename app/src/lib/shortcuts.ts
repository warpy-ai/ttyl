import { useEffect } from 'react'
import type { Bridge } from './bridge.ts'
import type { MateView } from './types.ts'

/** The box shortcuts, which the input bar applies to the addressed mate's box. */
export type BoxShortcut = 'keyboard' | 'minimize' | 'expand' | 'focus' | 'close'

/** A box shortcut pressed in the input bar, if this key is one. */
export function boxShortcut(e: Pick<KeyboardEvent, 'metaKey' | 'altKey' | 'shiftKey' | 'code'>): BoxShortcut | null {
  if (!e.metaKey || e.altKey) return null
  if (!e.shiftKey) {
    if (e.code === 'KeyJ') return 'keyboard'
    if (e.code === 'KeyM' || e.code === 'KeyW') return 'minimize'
    return null
  }
  if (e.code === 'KeyE') return 'expand'
  if (e.code === 'KeyF') return 'focus'
  if (e.code === 'KeyW') return 'close'
  return null
}

/**
 * ⌘Z undoes the bar's last route and ⌘R reassigns it
 * (docs/PROJECTS-PHASE-4.md, 4.5). The bar applies them only with its
 * field empty, so ⌘Z still undoes typing.
 */
export function routeShortcut(e: Pick<KeyboardEvent, 'metaKey' | 'altKey' | 'shiftKey' | 'ctrlKey' | 'code'>): 'undo' | 'reassign' | null {
  if (!e.metaKey || e.altKey || e.shiftKey || e.ctrlKey) return null
  if (e.code === 'KeyZ') return 'undo'
  if (e.code === 'KeyR') return 'reassign'
  return null
}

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
      if (!e.metaKey || e.defaultPrevented) return
      if (e.altKey && e.code === 'KeyA') {
        e.preventDefault()
        bridge.arrangeBoxes()
      } else if (e.altKey && e.code === 'KeyM') {
        e.preventDefault()
        bridge.minimizeAll()
      } else if (e.altKey && e.code === 'KeyV' && bridge.demo) {
        // In the app ⌥⌘V is a global shortcut owned by the shell.
        e.preventDefault()
        bridge.voiceState().then((s) => bridge.voiceSetMode(s.mode === 'open_mic' ? 'push_to_talk' : 'open_mic'))
      } else if (e.code === 'Backquote') {
        e.preventDefault()
        bridge.cycleBoxes()
      } else if (!e.altKey && !e.shiftKey && /^Digit[0-9]$/.test(e.code)) {
        e.preventDefault()
        void switchTo(Number(e.code.slice(5)))
      } else if (!e.altKey && !e.shiftKey && e.code === 'KeyK') {
        // ⌘K: the command palette, in the input bar.
        e.preventDefault()
        bridge.palette()
      } else if (!e.altKey && !e.shiftKey && e.code === 'KeyL') {
        // ⌘L: back to the input bar from a box, the dock or the huddle.
        e.preventDefault()
        void bridge.focusBar()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [bridge])
}
