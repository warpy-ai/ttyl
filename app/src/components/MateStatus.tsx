// A mate's live activity: Rare UI's AI status line, fed by the mate's status,
// its note and its newest turn. The timer counts from when the mate entered
// this status, so it is right even when the box opens halfway through a run.
// Once the turn ends and the mate waits, the same line says how long it took.

import { useEffect, useState, type ReactNode } from 'react'
import { AiStatus } from './rare/ai-status.tsx'
import { activity } from '../lib/activity.ts'
import type { MateView, TurnView } from '../lib/types.ts'
import { t } from '../lib/i18n/index.ts'

const STATES = {
  stalled: { label: (time: string | undefined) => (time ? t('Stalled for {time}', { time }) : t('Stalled')), active: false },
}

export function MateStatus({
  mate,
  turn,
  className,
  fallback = null,
}: {
  mate: MateView
  /** The mate's newest turn: its last step names the activity while it runs, and its length shows once it ended. */
  turn?: TurnView
  className?: string
  /** Shown when the mate is neither working nor just done. */
  fallback?: ReactNode
}) {
  const ended = turn?.ended_at ? turn.ended_at - turn.started_at : null
  const state = activity(mate.status, mate.status_note, ended === null ? turn : undefined)
  const ticking = state !== null
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (!ticking) return
    setNow(Date.now())
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [ticking, mate.status_since])
  const worked = !state && ended !== null && mate.status === 'waiting' && !mate.asleep ? ended / 1000 : null
  if (!state && worked === null) return <>{fallback}</>
  return (
    <AiStatus
      state={state ?? 'done'}
      states={STATES}
      detail={state ? (mate.status_note ?? undefined) : undefined}
      elapsed={worked ?? Math.max(0, (now - mate.status_since) / 1000)}
      className={className}
    />
  )
}
