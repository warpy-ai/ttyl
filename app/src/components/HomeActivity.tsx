// The Project home's Activity tab (frames H1, H2, H6). All (H1): the year on
// a Monday-first map, counting runs shipped (runs that reached a merge) or
// every handoff and merge, its busiest day, and the mates ranked by the runs
// they shipped this week, month or year, each in its role's words. By mate
// (H2): each mate's year in its own colour. A row opens that mate's box; the
// Captain's opens the Captain panel. The sums are lib/team-activity.ts.

import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { MAP_WEEKS, MEASURES, PERIODS, WEEKS, level, mapStart, mateCounts, periodStart, seriesOf, summary, ymd, type Measure, type Period } from '../lib/team-activity.ts'
import { EFFORTS } from '../lib/commands-builtin.ts'
import { modelLabel, runningLabel } from '../lib/agents.ts'
import { tintVar } from '../lib/glyphs.tsx'
import type { Bridge } from '../lib/bridge.ts'
import { label, type DaemonState } from '../lib/store.ts'
import type { ActivityView, MateView } from '../lib/types.ts'
import { locale, num, t, tn, tx } from '../lib/i18n/index.ts'
import { RouterMark } from './TalkIcon.tsx'
import { Tile } from './Tile.tsx'

type Days = ActivityView['days']

/** `Tue 9 Dec`: the weekday, day and month, in that order in every language. */
function dayName(date: string): string {
  const parts = new Intl.DateTimeFormat(locale, { weekday: 'short', day: 'numeric', month: 'short' }).formatToParts(new Date(`${date}T00:00:00`))
  const part = (type: string) => parts.find((p) => p.type === type)?.value.replace('.', '') ?? ''
  return `${part('weekday')} ${part('day')} ${part('month')}`
}

const measureName = (m: Measure, n: number) => (m === 'shipped' ? tn(n, 'run shipped', 'runs shipped') : tn(n, 'handoff or merge', 'handoffs and merges'))
const measureCount = (m: Measure, n: number) => (m === 'shipped' ? tn(n, '{n} run', '{n} runs') : tn(n, '{n} handoff or merge', '{n} handoffs and merges'))
const periodName = (p: Period) => (p === 'week' ? t('This week') : p === 'month' ? t('This month') : t('This year'))
const periodEmpty = (p: Period) => (p === 'week' ? t('Nothing shipped this week.') : p === 'month' ? t('Nothing shipped this month.') : t('Nothing shipped this year.'))

/** What a mate did in a run that reached a merge, by its role in the crew: its row's words (H1) and its year's noun (H2). */
const ROLE_WORDS: Record<string, { did: (n: number) => string; noun: (n: number) => string }> = {
  router: { did: (n) => tn(n, 'run started', 'runs started'), noun: (n) => tn(n, 'run', 'runs') },
  pm: { did: (n) => tn(n, 'spec handed off', 'specs handed off'), noun: (n) => tn(n, 'spec', 'specs') },
  review: { did: (n) => tn(n, 'review passed', 'reviews passed'), noun: (n) => tn(n, 'review', 'reviews') },
  qa: { did: (n) => tn(n, 'check run', 'checks run'), noun: (n) => tn(n, 'check', 'checks') },
}
const SHIPPED = { did: (n: number) => tn(n, 'run shipped', 'runs shipped'), noun: (n: number) => tn(n, 'run', 'runs') }
const wordsOf = (role: string) => ROLE_WORDS[role] ?? SHIPPED

export function HomeActivity({ bridge, state, workspace }: { bridge: Bridge; state: DaemonState; workspace: number }) {
  const [activity, setActivity] = useState<ActivityView | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [view, setView] = useState<'all' | 'mate'>('all')
  const [measure, setMeasure] = useState<Measure>('shipped')
  const [period, setPeriod] = useState<Period>('week')
  useEffect(() => {
    let live = true
    setActivity(null)
    setError(null)
    bridge
      .api<ActivityView>('GET', `/v1/factory/activity?days=${MAP_WEEKS * 7}&workspace=${workspace}`)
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
  const byId = new Map(state.mates.map((m) => [m.id, m]))
  // Who an id is, or null for a mate no longer on the roster.
  const who = (id: string): Who | null => {
    if (id === 'router') return { name: t('Captain'), face: <RouterMark size={18} />, tint: 'var(--text)', model: null, open: () => bridge.showRouter() }
    const m = byId.get(id)
    if (!m) return null
    return { name: m.name || label(m), face: <Tile mate={m} n={workspace} emoji={false} />, tint: tintVar(m.slot), model: settings(m), open: () => void openMate(m.id) }
  }

  if (!activity.days.length && !activity.shipped?.length) {
    return (
      <div className="home-activity">
        {failed}
        <p className="dim home-activity-empty">{t('No handoffs or merges yet. They show up here as the crew works.')}</p>
      </div>
    )
  }

  if (view === 'mate') {
    const from = ymd(mapStart(today, WEEKS))
    const week = periodStart('week', today)
    const years = (activity.mate_runs ?? []).flatMap((m) => {
      const w = m.mate_id === 'router' ? null : who(m.mate_id)
      const total = summary(m.days, from).total
      return w && total ? [{ ...m, ...w, total, week: summary(m.days, week).total }] : []
    })
    years.sort((a, b) => b.total - a.total || a.mate_id.localeCompare(b.mate_id))
    return (
      <div className="home-activity">
        {failed}
        <div className="home-activity-head by-mate">
          <p className="home-activity-span">{t('Last 52 weeks')}</p>
          <p className="dim home-activity-note">· {t('each mate in its own colour, the crew in one ink on All')}</p>
          <div className="crew-seg home-activity-seg" role="tablist" aria-label={t('Activity view')}>
            <button type="button" role="tab" aria-selected={false} onClick={() => setView('all')}>
              {t('All')}
            </button>
            <button type="button" role="tab" aria-selected className="on">
              {t('By mate')}
            </button>
          </div>
        </div>
        {years.length ? (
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
                  <Heat days={y.days} today={today} weeks={WEEKS} tint={y.tint} />
                  <span className="home-activity-sum">
                    <span>
                      <span className="home-activity-count">{num(y.total)}</span> {wordsOf(y.role).noun(y.total)}
                    </span>
                    <span>{t('{n} this week', { n: num(y.week) })}</span>
                  </span>
                </button>
              </li>
            ))}
          </ol>
        ) : (
          <p className="dim home-activity-empty">{t('Nothing by mate yet. Each mate gets its own year here as the crew works.')}</p>
        )}
      </div>
    )
  }

  const days = seriesOf(activity, measure)
  const { total, busiest } = summary(days, ymd(mapStart(today, MAP_WEEKS)))
  const rows = mateCounts(activity, periodStart(period, today)).flatMap((r) => {
    const w = who(r.mate_id)
    return w ? [{ ...r, ...w }] : []
  })
  // Each bar is its count over the top row's.
  const top = rows[0]?.count ?? 1
  return (
    <div className="home-activity">
      {failed}
      <div className="home-activity-head">
        <p className="home-activity-total">
          <b>{num(total)}</b>
          <Pick label={t('What to count')} options={MEASURES.map((m) => [m, measureName(m, 2)] as const)} value={measure} onPick={setMeasure}>
            {measureName(measure, total)}
          </Pick>
          <span className="dim"> · {t('in the last year')}</span>
        </p>
        {busiest && <p className="dim home-activity-busiest">{t('Busiest {day} · {n}', { day: dayName(busiest.date), n: measureCount(measure, busiest.count) })}</p>}
      </div>
      <Heat days={days} today={today} weeks={MAP_WEEKS} labelled />
      <p className="home-activity-key" aria-hidden>
        {t('Less')}
        {([0, 1, 2, 3, 4] as const).map((l) => (
          <i key={l} className={`l${l}`} />
        ))}
        {t('More')}
      </p>
      <section className="home-activity-mates" aria-label={t('By mate')}>
        <div className="home-activity-listhead">
          <Pick label={t('When')} options={PERIODS.map((p) => [p, periodName(p)] as const)} value={period} onPick={setPeriod}>
            {periodName(period)}
          </Pick>
          <span className="dim home-activity-what">
            {tx('{byMate} · runs that reached a merge', {
              byMate: (
                <button type="button" className="home-activity-link" onClick={() => setView('mate')}>
                  {t('by mate')}
                </button>
              ),
            })}
          </span>
        </div>
        {rows.length ? (
          <ol>
            {rows.map((r, i) => (
              <li key={r.mate_id}>
                <button type="button" className="home-activity-row" data-row onClick={r.open}>
                  <span className="home-activity-n dim">{i + 1}</span>
                  {r.face}
                  <span className="home-activity-who">
                    <span className="home-activity-line">
                      <span className="home-activity-name">{r.name}</span>
                      <span className="dim home-activity-did">{wordsOf(r.role).did(r.count)}</span>
                    </span>
                    <span className="home-activity-bar" style={{ '--share': r.count / top } as CSSProperties} />
                  </span>
                  <span className="home-activity-count">{num(r.count)}</span>
                </button>
              </li>
            ))}
          </ol>
        ) : (
          <p className="dim">{periodEmpty(period)}</p>
        )}
      </section>
    </div>
  )
}

interface Who {
  name: string
  face: ReactNode
  /** Its map's colour: the mate's tint, the Captain's ink. */
  tint: string
  model: string | null
  open: () => void
}

/** `GPT-5.5 · High`: the model it runs and its effort, when set. */
function settings(m: MateView): string | null {
  const model = m.model ? modelLabel(m.model) : m.model_running ? runningLabel(m.model_running) : null
  const effort = m.effort ? EFFORTS.find((e) => e.id === m.effort)?.label : null
  return [model, effort].filter(Boolean).join(' · ') || null
}

/** A word that opens a short menu of choices under it: `runs shipped ⌄`, `This week ⌄`. */
function Pick<T extends string>({ label, options, value, onPick, children }: { label: string; options: readonly (readonly [T, string])[]; value: T; onPick: (v: T) => void; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    if (!open) return
    const away = (e: PointerEvent) => !root.current?.contains(e.target as Node) && setOpen(false)
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && (e.stopPropagation(), setOpen(false))
    window.addEventListener('pointerdown', away, true)
    window.addEventListener('keydown', esc, true)
    return () => {
      window.removeEventListener('pointerdown', away, true)
      window.removeEventListener('keydown', esc, true)
    }
  }, [open])
  return (
    <span ref={root} className="home-activity-pick">
      <button type="button" aria-label={label} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
        {children}
        <span className="dim home-activity-caret" aria-hidden>
          ⌄
        </span>
      </button>
      {open && (
        <span className="menu glass" role="menu" aria-label={label}>
          {options.map(([v, name]) => (
            <button
              key={v}
              type="button"
              role="menuitemradio"
              aria-checked={v === value}
              onClick={() => {
                onPick(v)
                setOpen(false)
              }}
            >
              {name}
            </button>
          ))}
        </span>
      )}
    </span>
  )
}

// The maps' geometry (H1, H2): H1's 13 px cells with weekday and month
// labels in a 30 px gutter and a 16 px band, H2's 8 px cells bare.
const LABELLED = { cell: 13, pitch: 16, left: 30, top: 16 }
const BARE = { cell: 8, pitch: 10, left: 0, top: 0 }

const monthName = (d: Date) => d.toLocaleString(locale, { month: 'short' }).replace('.', '')
// 1 January 2024 was a Monday.
const weekdayName = (i: number) => new Date(2024, 0, 1 + i).toLocaleString(locale, { weekday: 'short' }).replace('.', '')

/**
 * A year of days, a column a week, Monday at the top. Labelled, it names
 * Mon, Wed and Fri, and each month over the first week that starts in it
 * (a month needs 3 columns, so a label never runs into the next). With a
 * tint, a mate's colour (H2); without, the crew's ink (H1).
 */
function Heat({ days, today, weeks, labelled = false, tint }: { days: Days; today: Date; weeks: number; labelled?: boolean; tint?: string }) {
  const g = labelled ? LABELLED : BARE
  const counts = new Map(days.map((d) => [d.date, d.count]))
  const start = mapStart(today, weeks)
  const end = ymd(today)
  const cells: ReactNode[] = []
  const months: ReactNode[] = []
  let lastLabel = -3
  for (let w = 0; w < weeks; w++) {
    const monday = new Date(start.getFullYear(), start.getMonth(), start.getDate() + w * 7)
    const prev = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() - 7)
    const turns = w === 0 ? monday.getDate() <= 15 : prev.getMonth() !== monday.getMonth()
    if (labelled && turns && w - lastLabel >= 3) {
      lastLabel = w
      months.push(
        <text key={`m${w}`} x={g.left + w * g.pitch} y={10} className="month">
          {monthName(monday)}
        </text>,
      )
    }
    for (let d = 0; d < 7; d++) {
      const date = ymd(new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + d))
      if (date > end) break
      const count = counts.get(date) ?? 0
      cells.push(
        <rect key={date} x={g.left + w * g.pitch} y={g.top + d * g.pitch} width={g.cell} height={g.cell} rx={2} className={`l${level(count)}`}>
          <title>{`${dayName(date)} · ${num(count)}`}</title>
        </rect>,
      )
    }
  }
  const width = g.left + weeks * g.pitch
  const height = g.top + 7 * g.pitch
  return (
    <svg className={`home-heat${tint ? ' tinted' : ''}`} width={width} height={height} viewBox={`0 0 ${width} ${height}`} style={tint ? ({ '--t': tint } as CSSProperties) : undefined} aria-hidden>
      {labelled &&
        [0, 2, 4].map((d) => (
          <text key={d} x={0} y={g.top + d * g.pitch + 11} className="day">
            {weekdayName(d)}
          </text>
        ))}
      {months}
      {cells}
    </svg>
  )
}
