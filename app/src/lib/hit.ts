import { useEffect, useLayoutEffect, type RefObject } from 'react'
import type { Bridge } from './bridge.ts'

/**
 * Reports the clickable parts of a click-through window to the shell: after
 * every render, and whenever anything inside changes (child components such
 * as the workspaces re-render on their own).
 */
export function useHitRegions(bridge: Bridge, root: RefObject<HTMLElement | null>, selector: string) {
  const report = () => {
    const el = root.current
    if (!el) return
    const rects = [...el.querySelectorAll(selector)].map((n) => {
      const r = n.getBoundingClientRect()
      return { x: r.x, y: r.y, width: r.width, height: r.height }
    })
    bridge.setHitRegions(rects)
  }
  useLayoutEffect(report)
  useEffect(() => {
    const el = root.current
    if (!el || typeof MutationObserver === 'undefined') return
    let frame = 0
    const later = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(report)
    }
    const obs = new MutationObserver(later)
    obs.observe(el, { subtree: true, childList: true, attributes: true, characterData: true })
    window.addEventListener('resize', later)
    return () => {
      obs.disconnect()
      cancelAnimationFrame(frame)
      window.removeEventListener('resize', later)
    }
    // `report` reads the latest selector through the closure each frame.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bridge, root, selector])
}
