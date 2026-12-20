// The Project home's Activity tab (H1; frames H1, H2, H5): the crew's year of
// handoffs and merged pull requests on Rare UI's graph, its busiest day, and
// the last 7 days by mate. By mate (H2) gives each mate its own year in its
// own colour. A row opens that mate's box; the Captain's opens the Captain
// panel. The sums are lib/team-activity.ts.

import { useEffect, useState, type ReactNode } from 'react'
import { WEEKS, activitySummary, mateYears } from '../lib/team-activity.ts'
import { modelLabel, runningLabel } from '../lib/agents.ts'
import { tintVar } from '../lib/glyphs.tsx'
import type { Bridge } from '../lib/bridge.ts'
import { label, type DaemonState } from '../lib/store.ts'
import type { ActivityView } from '../lib/types.ts'
import { locale, num, t, tn } from '../lib/i18n/index.ts'
import { GitHubActivity } from './rare/github-activity.tsx'
import { RouterMark } from './TalkIcon.tsx'
import { toContributions } from './TeamActivity.tsx'
import { Tile } from './Tile.tsx'

const dayName = (date: string) =>
  new Date(`${date}T00:00:00`).toLocaleDateString(locale, { weekday: 'short', day: 'numeric', month: 'short' })

export function HomeActivity({ bridge, state, workspace }: { bridge: Bridge; state: DaemonState; workspace: number }) {
  const [activity, setActivity] = useState<ActivityView | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [view, setView] = useState<'all' | 'mate'>('all')
  useEffect(() => {
    let live = true
    setActivity(null)
    setError(null)
    bridge
      .api<ActivityView>('GET', `/v1/factory/activity?days=${WEEKS * 7}&workspace=${workspace}`)
      .then((a) => live && setActivity(a))
      .catch((e: Error) => live && setError(String(e?.message ?? e)))
    return () => {
      live = false
    }
  }, [bridge, workspace])

  const openMate = async (id: string) => {
    try {
      await bridge.hideCrew()
      bridge.setTarget([{ kind: 'mate', id }])
      await bridge.openBox(id, { focus: true })
    } catch (e) {
      setError(String((e as Error).message ?? e))
    }
  }

  const failed = error && (
    <p className="home-activity-error" role="alert">
      {error}
    </p>
  )
  if (!activity) return <div className="home-activity">{failed}</div>

  const today = new Date()
  const { total, busiest, mates } = activitySummary(activity, today)
  const byId = new Map(state.mates.map((m) => [m.id, m]))
  // Who an id is, or null for a mate no longer on the roster.
  const who = (id: string): Who | null => {
    if (id === 'router') return { name: t('Captain'), face: <RouterMark size={22} />, tint: 'var(--text)', model: null, open: () => bridge.showRouter() }
    const m = byId.get(id)
    if (!m) return null
    const model = m.model ? modelLabel(m.model) : m.model_running ? runningLabel(m.model_running) : null
    return { name: label(m), face: <Tile mate={m} n={workspace} emoji={false} />, tint: tintVar(m.slot), model, open: () => void openMate(m.id) }
  }
  const rows = mates.flatMap((r) => {
    const w = who(r.mate_id)
    return w ? [{ ...r, ...w }] : []
  })
  const years = mateYears(activity, today).flatMap((y) => {
    const w = who(y.mate_id)
    return w ? [{ ...y, ...w }] : []
  })

  if (!total && !rows.length) {
    return (
      <div className="home-activity">
        {failed}
        <p className="dim home-activity-empty">{t('No handoffs or merges yet. They show up here as the crew works.')}</p>
      </div>
    )
  }
  return (
    <div className="home-activity">
      {failed}
      <div className="home-activity-head">
        <p className="home-activity-total">
          <b>{num(total)}</b> {tn(total, 'handoff or merge', 'handoffs and merges')}
          <span className="dim"> · {t('in the last year')}</span>
        </p>
        {busiest && <p className="dim home-activity-busiest">{t('Busiest {day} · {n}', { day: dayName(busiest.date), n: busiest.count })}</p>}
        <div className="crew-seg home-activity-seg" role="tablist" aria-label={t('Activity view')}>
          <button type="button" role="tab" aria-selected={view === 'all'} className={view === 'all' ? 'on' : ''} onClick={() => setView('all')}>
            {t('All')}
          </button>
          <button type="button" role="tab" aria-selected={view === 'mate'} className={view === 'mate' ? 'on' : ''} onClick={() => setView('mate')}>
            {t('By mate')}
          </button>
        </div>
      </div>
      {view === 'mate' ? <ByMate years={years} today={today} /> : <GitHubActivity className="home-activity-grid" contributions={toContributions(activity.days, today)} accent="var(--text)" cellSize={13} months={12} showMonths />}
      {view === 'all' && <section className="home-activity-mates" aria-label={t('Last 7 days · by mate')}>
        <h3 className="home-activity-sub">{t('Last 7 days · by mate')}</h3>
        {rows.length ? (
          <ol>
            {rows.map((r, i) => (
              <li key={r.mate_id}>
                <button type="button" className="home-activity-row" data-row onClick={r.open}>
                  <span className="home-activity-n dim">{i + 1}</span>
                  {r.face}
                  <span className="home-activity-who">
                    <span className="home-activity-name">{r.name}</span>
                    <span className="home-activity-bar" style={{ width: `${r.share * 100}%` }} />
                  </span>
                  <span className="home-activity-count">{num(r.count)}</span>
                </button>
              </li>
            ))}
          </ol>
        ) : (
          <p className="dim">{t('Nothing in the last 7 days.')}</p>
        )}
      </section>}
    </div>
  )
}

interface Who {
  name: string
  face: ReactNode
  /** Its graph's colour: the mate's tint, the Captain's ink. */
  tint: string
  model: string | null
  open: () => void
}

/** H2: each mate's year in its own colour, busiest first. A row opens the mate. */
function ByMate({ years, today }: { years: (Who & { mate_id: string; total: number; days: ActivityView['days'] })[]; today: Date }) {
  if (!years.length) return <p className="dim home-activity-empty">{t('Nothing by mate yet. Each mate gets its own year here as the crew works.')}</p>
  return (
    <ol className="home-activity-years">
      {years.map((y) => (
        <li key={y.mate_id}>
          <button type="button" className="home-activity-year" data-row onClick={y.open}>
            <span className="home-activity-whois">
              {y.face}
              <span className="home-activity-who">
                <span className="home-activity-name">{y.name}</span>
                {y.model && <span className="dim home-activity-model">{y.model}</span>}
              </span>
            </span>
            <GitHubActivity className="home-activity-grid" contributions={toContributions(y.days, today)} accent={y.tint} cellSize={8} months={12} />
            <span className="home-activity-count">
              {num(y.total)}
              <span className="dim home-activity-noun">{tn(y.total, 'handoff or merge', 'handoffs and merges')}</span>
            </span>
          </button>
        </li>
      ))}
    </ol>
  )
}
