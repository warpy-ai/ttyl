import { useEffect } from 'react'
import type { Bridge } from './bridge.ts'

/** Shortcuts that work from any Clippy window (docs/DESIGN.md). */
export function useWindowShortcuts(bridge: Bridge) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.metaKey) return
      if (e.altKey && e.code === 'KeyA') {
        e.preventDefault()
        bridge.arrangeBoxes()
      } else if (e.altKey && e.code === 'KeyM') {
        e.preventDefault()
        bridge.minimizeAll()
      } else if (e.code === 'Backquote') {
        e.preventDefault()
        bridge.cycleBoxes()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [bridge])
}
