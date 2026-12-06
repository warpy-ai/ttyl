import { useLayoutEffect, useRef, useState } from 'react'
import type { Urgent } from '../lib/urgency.ts'

/** How far outside its host the outline runs, in px (docs/DESIGN.md, "Status"). */
const GAP = 2.5

/**
 * A `w` × `h` rounded rectangle with corner radius `r`, inset 1 px so the
 * stroke stays inside, as a path that starts at the top centre and runs
 * clockwise.
 */
export function outlinePath(w: number, h: number, r: number): string {
  const [x0, y0, x1, y1] = [1, 1, w - 1, h - 1]
  const c = Math.max(0, Math.min(r, (x1 - x0) / 2, (y1 - y0) / 2))
  return `M${w / 2} ${y0}H${x1 - c}A${c} ${c} 0 0 1 ${x1} ${y0 + c}V${y1 - c}A${c} ${c} 0 0 1 ${x1 - c} ${y1}H${x0 + c}A${c} ${c} 0 0 1 ${x0} ${y1 - c}V${y0 + c}A${c} ${c} 0 0 1 ${x0 + c} ${y0}Z`
}

/** An element's size grown by `gap` on each side, and its corner radius grown with it. */
function shapeOf(host: HTMLElement, gap: number): { w: number; h: number; r: number } {
  const radius = getComputedStyle(host).borderTopLeftRadius
  const r = radius.endsWith('%') ? (parseFloat(radius) / 100) * host.offsetWidth : parseFloat(radius) || 0
  return { w: host.offsetWidth + 2 * gap, h: host.offsetHeight + 2 * gap, r: r + gap }
}

/**
 * A status outline around its parent, following the parent's rounded
 * border 2.5 px outside it. The shape carries the meaning as well as the
 * colour, so it reads in greyscale: ask breathes amber, error is red and
 * stalled is dashed (docs/DESIGN.md, "Status"). Running has no outline: its
 * tile shimmers (WorkingShimmer). `inside` draws it over the parent's own
 * edge instead, for a seamless pane with no room around it.
 * The parent must be positioned.
 */
export function StatusOutline({ status, inside = false }: { status: Urgent | null; inside?: boolean }) {
  const ref = useRef<SVGSVGElement>(null)
  const [shape, setShape] = useState<{ w: number; h: number; r: number } | null>(null)
  useLayoutEffect(() => {
    const host = ref.current?.parentElement
    if (!host) return
    const measure = () => {
      const next = shapeOf(host, inside ? 0 : GAP)
      setShape((s) => (s && s.w === next.w && s.h === next.h && s.r === next.r ? s : next))
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(measure)
    ro.observe(host)
    return () => ro.disconnect()
  }, [status, inside])
  if (!status) return null
  const d = shape ? outlinePath(shape.w, shape.h, shape.r) : ''
  const path =
    status === 'ask' ? (
      <path d={d} className="ring-ask" stroke="var(--ask)" />
    ) : status === 'error' ? (
      <path d={d} stroke="var(--error)" />
    ) : (
      <path d={d} stroke="var(--text-dim)" strokeDasharray="3 3" />
    )
  return (
    <svg ref={ref} className={`status-outline${inside ? ' inside' : ''}`} data-status={status} width={shape?.w ?? 0} height={shape?.h ?? 0} aria-hidden="true">
      {shape && path}
    </svg>
  )
}
