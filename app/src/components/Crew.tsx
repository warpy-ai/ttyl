// The side panel's Crew tab (#588): how the team is working, as a segmented
// control over views of the one event log in ttyld (#559). Stream is the
// first view; Graph, Lanes and Feed join it as they are built. The tab only
// shows where Crew is on.

import { useState } from 'react'
import type { Bridge } from '../lib/bridge.ts'
import { kindWord, kindsIn, matesIn, newestFirst, useCrewEvents, type CrewEvent } from '../lib/crew.ts'
import { label, type DaemonState } from '../lib/store.ts'
import { t } from '../lib/i18n/index.ts'

const two = (n: number) => String(n).padStart(2, '0')

/** HH:MM today, else the date and HH:MM. */
function when(ms: number, now = Date.now()): string {
  const d = new Date(ms)
  const hm = `${two(d.getHours())}:${two(d.getMinutes())}`
  return d.toDateString() === new Date(now).toDateString() ? hm : `${d.toLocaleDateString()} ${hm}`
}

/** The views built so far, in the order the control lists them. */
const VIEWS = [{ id: 'stream', name: () => t('Stream') }] as const
type ViewId = (typeof VIEWS)[number]['id']

function Stream({ events, who }: { events: CrewEvent[]; who: (id: string) => string }) {
  const [mate, setMate] = useState('')
  const [kind, setKind] = useState('')
  const rows = newestFirst(events, { mate: mate || null, kind: kind || null })
  return (
    <>
      <div className="crew-filters">
        <select value={mate} onChange={(e) => setMate(e.target.value)} aria-label={t('Filter by mate')}>
          <option value="">{t('All mates')}</option>
          {matesIn(events).map((id) => (
            <option key={id} value={id}>
              {who(id)}
            </option>
          ))}
        </select>
        <select value={kind} onChange={(e) => setKind(e.target.value)} aria-label={t('Filter by kind')}>
          <option value="">{t('All kinds')}</option>
          {kindsIn(events).map((k) => (
            <option key={k} value={k}>
              {kindWord(k)}
            </option>
          ))}
        </select>
      </div>
      {rows.length === 0 ? (
        <p className="dim crew-empty">{t('Nothing yet.')}</p>
      ) : (
        <ol className="crew-events">
          {rows.map((e) => (
            <li key={e.seq} className="crew-ev">
              <span className="dim mono" title={new Date(e.at).toLocaleString()}>
                {when(e.at)}
              </span>
              <span className={`crew-tag ${e.kind}`}>{kindWord(e.kind)}</span>
              <span className="crew-text">
                {e.mate_id && <b>{who(e.mate_id)}</b>} {e.detail}
                {e.run && <span className="dim mono"> {e.run}</span>}
              </span>
            </li>
          ))}
        </ol>
      )}
    </>
  )
}

export function CrewTab({ bridge, state, workspace }: { bridge: Bridge; state: DaemonState; workspace: number }) {
  const { events, crew, error } = useCrewEvents(bridge, workspace)
  const [view, setView] = useState<ViewId>('stream')
  const mates = new Map([...state.mates, ...state.helpers].map((m) => [m.id, m]))
  const who = (id: string) => {
    const m = mates.get(id)
    return m ? label(m) : id
  }
  return (
    <div className="side-crew">
      {VIEWS.length > 1 && (
        <div className="crew-seg" role="tablist" aria-label={t('Crew views')}>
          {VIEWS.map((v) => (
            <button key={v.id} role="tab" aria-selected={v.id === view} className={v.id === view ? 'on' : ''} onClick={() => setView(v.id)}>
              {v.name()}
            </button>
          ))}
        </div>
      )}
      {crew === false ? (
        <p className="dim crew-empty">{t('Crew is off for this project.')}</p>
      ) : crew === null ? (
        <p className="dim crew-empty">{error ? t("Can't reach ttyld.") : ''}</p>
      ) : (
        <>
          {error && <p className="dim crew-empty">{t("Can't reach ttyld.")}</p>}
          {view === 'stream' && <Stream events={events} who={who} />}
        </>
      )}
    </div>
  )
}
