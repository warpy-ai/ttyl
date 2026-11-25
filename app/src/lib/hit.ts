import { useLayoutEffect, type RefObject } from 'react'
import type { Bridge } from './bridge.ts'

/** Reports the clickable parts of a click-through window to the shell. */
export function useHitRegions(bridge: Bridge, root: RefObject<HTMLElement | null>, selector: string) {
  useLayoutEffect(() => {
    const el = root.current
    if (!el) return
    const rects = [...el.querySelectorAll(selector)].map((n) => {
      const r = n.getBoundingClientRect()
      return { x: r.x, y: r.y, width: r.width, height: r.height }
    })
    bridge.setHitRegions(rects)
  })
}
