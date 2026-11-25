// A mate's live activity: Rare UI's AI status line, fed by the mate's status
// and note. The timer counts from when the mate entered this status, so it is
// right even when the box opens halfway through a run.

import { useEffect, useState } from 'react'
import { AiStatus } from './rare/ai-status.tsx'
import { activity } from '../lib/activity.ts'
import type { MateView } from '../lib/types.ts'

const STATES = {
  stalled: { label: (t: string | undefined) => (t ? `Stalled for ${t}` : 'Stalled'), active: false },
}

export function MateStatus({ mate, className }: { mate: MateView; className?: string }) {
  const state = activity(mate.status, mate.status_note)
  const ticking = state !== null && state !== 'error'
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (!ticking) return
    setNow(Date.now())
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [ticking, mate.status_since])
  if (!state) return null
  return (
    <AiStatus
      state={state}
      states={STATES}
      detail={state === 'error' ? undefined : (mate.status_note ?? undefined)}
      elapsed={Math.max(0, (now - mate.status_since) / 1000)}
      className={className}
    />
  )
}
