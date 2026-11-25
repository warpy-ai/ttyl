import type { Status } from '../lib/types.ts'

const reducedMotion = () =>
  typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches

/** The status ring around a 40 px dock icon. Shape carries the meaning, not
 * only colour, so it reads in greyscale (docs/DESIGN.md, "Status"). */
export function StatusRing({ status }: { status: Status }) {
  const r = 21.5
  const c = 2 * Math.PI * r
  const common = { cx: 23, cy: 23, r, fill: 'none', strokeWidth: 2 } as const
  let ring = null
  if (status === 'running') {
    const len = reducedMotion() ? c * 0.75 : c / 4
    ring = (
      <circle
        {...common}
        className="ring-running"
        stroke="var(--ring)"
        strokeDasharray={`${len} ${c}`}
        strokeLinecap="round"
      />
    )
  } else if (status === 'ask') {
    ring = <circle {...common} className="ring-ask" stroke="var(--ask)" />
  } else if (status === 'stalled') {
    ring = <circle {...common} stroke="var(--text-dim)" strokeDasharray="4 4" />
  }
  if (!ring) return null
  return (
    <svg className="ring" width="46" height="46" viewBox="0 0 46 46" aria-hidden="true">
      {ring}
    </svg>
  )
}
