import { useEffect, useState } from 'react'
import { t } from '../lib/i18n/index.ts'
import { shortLabel } from '../lib/talks.ts'
import type { LiveTalk } from '../lib/types.ts'
import { TalkIcon } from './TalkIcon.tsx'
import { AiStatus } from './rare/ai-status.tsx'

export function CaptainWorking({ started, consult, onStop }: { started: number; consult?: LiveTalk; onStop(): void }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(id)
  }, [])

  return (
    <div className="captain-working">
      <AiStatus
        className="mate-status live-status"
        state={consult ? 'consulting' : 'thinking'}
        label={consult && t('Asking {mate}', { mate: shortLabel(consult.to_label) })}
        detail={consult?.summary}
        icon={consult && <TalkIcon kind="consult" state="live" size={14} />}
        elapsed={(now - started) / 1000}
      />
      {consult && <button type="button" className="working-stop" onClick={onStop}>{t('Stop')} <span className="dim">· esc</span></button>}
    </div>
  )
}
