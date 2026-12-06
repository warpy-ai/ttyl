import { useEffect, useState } from 'react'
import { panelStatus } from '../lib/panel-status.ts'
import type { ApprovalView, MateView, TurnView } from '../lib/types.ts'

/** The header's status phrase (lib/panel-status.ts), ticking while the mate works. */
export function PanelStatus({ mate, approval, turn }: { mate: MateView; approval?: ApprovalView; turn?: TurnView }) {
  const ticking = mate.status === 'running' || mate.status === 'stalled'
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    setNow(Date.now())
    if (!ticking) return
    const tick = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(tick)
  }, [ticking, mate.status_since])
  const s = panelStatus(mate, approval, turn, now)
  return (
    <span className={`panel-status ${s.tone}`} title={mate.status_note ?? undefined}>
      {s.text}
    </span>
  )
}
