// The pieces of the ttyl window the home page draws in several places: mate
// tiles, status outlines, agent marks and the window's small icons
// (docs/designs/tabs.html, on the theme engine's tokens).

import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react'
import { AGENTS } from '@/components/agents.tsx'
import { AGENT_ICONS } from '@/lib/agent-icons.ts'
import { Glyph, tintVar } from '@/lib/glyphs.tsx'
import { t } from '@/i18n.ts'

export type Status = 'running' | 'ask' | 'error' | 'stalled' | 'waiting'

export const STATUS: Record<Status, string> = {
  running: t('running'),
  ask: t('ask'),
  error: t('error'),
  stalled: t('stalled'),
  waiting: t('waiting'),
}

/** How urgent a state is: a project's tab wears its most urgent mate's outline. */
const RANK: Record<Status, number> = { ask: 4, error: 3, running: 2, stalled: 1, waiting: 0 }
export const worst = (states: Status[]): Status => states.reduce<Status>((a, s) => (RANK[s] > RANK[a] ? s : a), 'waiting')

/** The custom property a mate's tint rides on. */
export const tint = (slot: number) => ({ '--t': tintVar(slot) }) as CSSProperties

export type TileMate = { n: number; s: number; st: Status; unread?: boolean; later?: string }

/** A mate's glyph on its tint, with its number and status badges. `bare` leaves off the Later moon. */
export function Tile({ m, num, bare }: { m: TileMate; num?: boolean; bare?: boolean }) {
  return (
    <span className="tile" style={tint(m.s)}>
      <Glyph slot={m.s} className="g" />
      {num && <i className="no">{m.n}</i>}
      {m.st === 'ask' && <i className="bd ask">?</i>}
      {m.st === 'error' && <i className="bd error">!</i>}
      {m.st === 'waiting' && m.unread && <i className="ur" />}
      {m.later && !bare && <i className="mn">{MOON}</i>}
    </span>
  )
}

function roundRect(w: number, h: number, r: number) {
  const x0 = 1, y0 = 1, x1 = w - 1, y1 = h - 1, c = w / 2
  return `M${c} ${y0}H${x1 - r}A${r} ${r} 0 0 1 ${x1} ${y0 + r}V${y1 - r}A${r} ${r} 0 0 1 ${x1 - r} ${y1}H${x0 + r}A${r} ${r} 0 0 1 ${x0} ${y1 - r}V${y0 + r}A${r} ${r} 0 0 1 ${x0 + r} ${y0}Z`
}

/**
 * A status outline around its parent, sized to it: traced for running, amber
 * for ask, red for error, dashed for stalled. Waiting has none.
 */
export function Outline({ st, r }: { st: Status; r: number }) {
  return st === 'waiting' ? null : <Ring st={st} r={r} />
}

function Ring({ st, r }: { st: Status; r: number }) {
  const ref = useRef<SVGSVGElement>(null)
  const [box, setBox] = useState<[number, number] | null>(null)
  useLayoutEffect(() => {
    const parent = ref.current?.parentElement
    if (!parent) return
    const measure = () => parent.offsetWidth && setBox([parent.offsetWidth + 5, parent.offsetHeight + 5])
    const ro = new ResizeObserver(measure)
    ro.observe(parent)
    return () => ro.disconnect()
  }, [])
  const [w, h] = box ?? [0, 0]
  return (
    <svg ref={ref} className="ol" width={w} height={h} viewBox={`0 0 ${w} ${h}`} aria-hidden>
      {box && <path d={roundRect(w, h, Math.min(r + 2.5, h / 2 - 1))} pathLength={100} className={`st-${st}`} />}
    </svg>
  )
}

/** An agent's mark, titled with its name. */
export function Ai({ id }: { id: string }) {
  return <span className="ai" title={AGENTS.find((a) => a.id === id)?.name ?? id} dangerouslySetInnerHTML={{ __html: AGENT_ICONS[id] ?? '' }} />
}

/** True while at least `threshold` of the element is on screen. */
export function useOnScreen(ref: RefObject<Element | null>, threshold = 0.15) {
  const [on, setOn] = useState(false)
  useEffect(() => {
    const io = new IntersectionObserver(([e]) => setOn(!!e?.isIntersecting), { threshold })
    if (ref.current) io.observe(ref.current)
    return () => io.disconnect()
  }, [ref, threshold])
  return on
}

const MOON = (
  <svg viewBox="0 0 24 24" aria-hidden>
    <path d="M15.5 2.5A9.5 9.5 0 1 0 21.5 17 7.5 7.5 0 0 1 15.5 2.5Z" />
  </svg>
)

export const ICONS = {
  moon: MOON,
  tray: (
    <svg className="ico" viewBox="0 0 14 14" aria-hidden>
      <path d="M1.5 8.5 3 3h8l1.5 5.5v3a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1z" />
      <path d="M1.5 8.5h3.2l.8 1.5h3l.8-1.5h3.2" />
    </svg>
  ),
  chev: (
    <svg className="ico" viewBox="0 0 10 10" aria-hidden>
      <path d="M2.5 4 5 6.5 7.5 4" />
    </svg>
  ),
  stream: (
    <svg className="ico" viewBox="0 0 12 12" aria-hidden>
      <path d="M2 3h8M2 6h8M2 9h5" />
    </svg>
  ),
  shell: (
    <svg className="ico" viewBox="0 0 12 12" aria-hidden>
      <path d="M2.5 3.5 5 6 2.5 8.5M6.5 9h3" />
    </svg>
  ),
  run: (
    <svg className="ico" viewBox="0 0 12 12" aria-hidden>
      <path d="M3.5 2.5v7l6-3.5z" />
    </svg>
  ),
  nvim: (
    <svg className="ico" viewBox="0 0 12 12" aria-hidden>
      <path d="M3 9.5v-7l6 7v-7" />
    </svg>
  ),
  doc: (
    <svg className="ico" viewBox="0 0 14 14" strokeWidth="1.4" aria-hidden>
      <path d="M3.5 1.5h4.5l3 3v8h-7.5z" />
      <path d="M8 1.5v3h3M5.5 7.5h4M5.5 10h3" />
    </svg>
  ),
  mic: (
    <svg className="ico" viewBox="0 0 16 16" strokeWidth="1.4" aria-hidden>
      <rect x="5.5" y="1.5" width="5" height="8.5" rx="2.5" />
      <path d="M3 7.5a5 5 0 0 0 10 0M8 12.5v2" />
    </svg>
  ),
  check: (
    <svg className="ico" viewBox="0 0 10 10" strokeWidth="1.8" aria-hidden>
      <path d="M2 5.2 4.2 7.4 8 3" />
    </svg>
  ),
  home: (
    <svg className="ico" viewBox="0 0 20 20" strokeWidth="1.7" aria-hidden>
      <path d="M3.5 9 10 3.5 16.5 9v7a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1z" />
    </svg>
  ),
  grid4: (
    <svg className="ico" viewBox="0 0 20 20" strokeWidth="1.7" aria-hidden>
      <rect x="3.5" y="3.5" width="5" height="5" rx="1.2" />
      <rect x="11.5" y="3.5" width="5" height="5" rx="1.2" />
      <rect x="3.5" y="11.5" width="5" height="5" rx="1.2" />
      <rect x="11.5" y="11.5" width="5" height="5" rx="1.2" />
    </svg>
  ),
  download: (
    <svg className="ico" viewBox="0 0 16 16" strokeWidth="1.6" aria-hidden>
      <path d="M8 2.5v8M4.5 7 8 10.5 11.5 7M3 13.5h10" />
    </svg>
  ),
} satisfies Record<string, ReactNode>
