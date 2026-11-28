import type { Status } from '../lib/types.ts'

const reducedMotion = () =>
  typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches

/** The icon's own rounded square, 3 px outside its edge, as a path that starts
 * at the top centre and runs clockwise. The 40 px tile has a 12 px radius
 * (0.3 of its side), so the outline keeps the same corner, grown by 2. The
 * view box scales with the icon, so it fits the 36 px and 26 px sizes too. */
export const OUTLINE =
  'M23 1H31A14 14 0 0 1 45 15V31A14 14 0 0 1 31 45H15A14 14 0 0 1 1 31V15A14 14 0 0 1 15 1Z'

/** The status outline around a dock icon. It follows the icon's rounded
 * square, so it reads as the tile's own border. Shape carries the meaning,
 * not only colour, so it reads in greyscale (docs/DESIGN.md, "Status"). */
export function StatusRing({ status }: { status: Status }) {
  const common = { d: OUTLINE, fill: 'none', strokeWidth: 2 } as const
  let ring = null
  if (status === 'running') {
    // pathLength 100: the border fills from the top centre, clockwise, then
    // empties from where it began, and goes round again (`.ring-running`).
    ring = reducedMotion() ? (
      <path {...common} pathLength={100} stroke="var(--ring)" strokeDasharray="75 25" strokeLinecap="round" />
    ) : (
      <path {...common} pathLength={100} className="ring-running" stroke="var(--ring)" strokeDasharray="100 100" strokeLinecap="round" />
    )
  } else if (status === 'ask') {
    ring = <path {...common} className="ring-ask" stroke="var(--ask)" />
  } else if (status === 'stalled') {
    ring = <path {...common} stroke="var(--text-dim)" strokeDasharray="4 4" />
  }
  if (!ring) return null
  return (
    <svg className="ring" width="46" height="46" viewBox="0 0 46 46" aria-hidden="true">
      {ring}
    </svg>
  )
}
