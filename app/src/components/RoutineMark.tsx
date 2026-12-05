import { useEffect, useState } from 'react'
import type { Bridge } from '../lib/bridge.ts'
import { t } from '../lib/i18n/index.ts'
import { nextRunLines, routinesOf, useRoutines } from '../lib/routines.ts'
import type { MateView } from '../lib/types.ts'

/**
 * A small clock on a mate with enabled routines (docs/ROUTINES.md, "Mate
 * marker"). Hovering it lists each routine's next run; clicking it opens
 * the routines in its workspace's settings. Nothing shows without one.
 */
export function RoutineMark({ bridge, mate, mates }: { bridge: Bridge; mate: MateView; mates: readonly MateView[] }) {
  const mine = routinesOf(useRoutines(bridge) ?? [], mate, mates)
  // Re-reads "next in 5 min" when the pointer comes back.
  const [now, setNow] = useState(Date.now())
  useEffect(() => setNow(Date.now()), [mine.length])
  if (!mine.length) return null
  const lines = nextRunLines(mine, now)
  return (
    <button
      type="button"
      className="routine-mark"
      aria-label={t('Routines: {list}', { list: lines.replace(/\n/g, '; ') })}
      title={lines}
      onMouseEnter={() => setNow(Date.now())}
      onClick={() => void bridge.showManage('workspaces', mate.workspace ?? 1)}
    >
      <svg viewBox="0 0 12 12" width="11" height="11" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" aria-hidden>
        <circle cx="6" cy="6" r="4.8" />
        <path d="M6 3.4V6l1.8 1.2" />
      </svg>
    </button>
  )
}
