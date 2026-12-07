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
    <span className={`panel-status ${s.tone}`} title={mate.status_note ?? undefined} role="status">
      {s.tone === 'working' ? (
        <>
          <svg aria-hidden width="14" height="14" viewBox="0 0 24 24" fill="currentColor">
            <path d="M11 5Q12 12 19 13Q12 14 11 21Q10 14 3 13Q10 12 11 5Z" />
          </svg>
          <span className="doing">{s.text}</span>
          <span className="time">· {s.time}</span>
          {s.detail && <span className="time">· {s.detail}</span>}
        </>
      ) : (
        s.text
      )}
    </span>
  )
}
