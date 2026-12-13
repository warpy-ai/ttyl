// The side panel's Crew tab (#588): how the team is working, as a segmented
// control over views of what ttyld keeps: Graph (the crew map with its live
// stages and queues, #580), Lanes (each mate's work over time), Stream
// (the event log, #559). The map file, read and edited (#581), lives in
// Settings › Workspaces › Crew map (C8); a link here opens it.
// Chat comes first: the workspace's router chat (#578).
// Feed joins them once evals scores are in ttyld.
// The tab only shows where Crew is on.

import { useEffect, useState } from 'react'
import type { Bridge } from '../lib/bridge.ts'
import { RouterChat } from './RouterChat.tsx'
import {
  END,
  LANE_WINDOWS,
  buildLanes,
  lanesCoverFrom,
  kindWord,
  kindsIn,
  layoutGraph,
  matesIn,
  newestFirst,
  stageRuns,
  useCrewBoard,
  useCrewEvents,
  type CrewBoard,
  type CrewEvent,
  type LaneSeg,
} from '../lib/crew.ts'
import { label, type DaemonState } from '../lib/store.ts'
import { t, tn } from '../lib/i18n/index.ts'

const two = (n: number) => String(n).padStart(2, '0')

/** HH:MM today, else the date and HH:MM. */
function when(ms: number, now = Date.now()): string {
  const d = new Date(ms)
  const hm = `${two(d.getHours())}:${two(d.getMinutes())}`
  return d.toDateString() === new Date(now).toDateString() ? hm : `${d.toLocaleDateString()} ${hm}`
}

/** The views built so far, in the order the control lists them. */
const VIEWS = [
  { id: 'chat', name: () => t('Chat') },
  { id: 'graph', name: () => t('Graph') },
  { id: 'lanes', name: () => t('Lanes') },
  { id: 'stream', name: () => t('Stream') },
] as const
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

/** The word for a stretch's state, for its tooltip and the legend. */
function segWord(s: LaneSeg['state']): string {
  switch (s) {
    case 'running':
      return t('running')
    case 'done':
      return t('done')
    case 'waiting':
      return t('waiting')
    case 'failed':
      return t('claim lost')
    case 'parked':
      return t('parked, no worker')
  }
}

/** What a stretch says on its bar: a claim's run and epoch (`LIN-42 · e2`), else its status words. */
function segText(s: LaneSeg): string {
  if (!s.run || s.label !== s.run) return s.label
  return s.epoch === null ? s.run : `${s.run} · e${s.epoch}`
}

/** The tick kinds the legend explains, as C3 colours them. */
const TICKS = [
  { cls: 'handoff', name: () => t('handoff') },
  { cls: 'ask', name: () => t('ask or sent back') },
  { cls: 'merge', name: () => t('merge or CI green') },
  { cls: 'failed', name: () => t('CI red') },
] as const

const mins = (ms: number) => Math.max(1, Math.round(ms / 60_000))

/**
 * One lane per mate, time left to right over the chosen window: a stretch
 * per turn or claim, coloured by how it ended, ticks for handoffs, merges,
 * asks and CI. Hover a stretch for its run and length.
 */
function Lanes({ events, mates, idle, who }: { events: CrewEvent[]; mates: string[]; idle: Map<string, number>; who: (id: string) => string }) {
  const [win, setWin] = useState<number>(120)
  const [now, setNow] = useState(() => Date.now())
  // Open stretches grow with the clock, not only when an event lands.
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(id)
  }, [])
  const span = win * 60_000
  const since = now - span
  const lanes = buildLanes(events, mates, since, now, idle)
  // The tab holds the newest events only: say where they start when the
  // window reaches back further, and shade what isn't loaded.
  const cover = lanesCoverFrom(events, since)
  const pct = (at: number) => `${(((at - since) / span) * 100).toFixed(2)}%`
  const wide = (a: number, b: number) => `${(((b - a) / span) * 100).toFixed(2)}%`
  return (
    <div className="crew-lanes">
      <div className="crew-filters">
        <select value={win} onChange={(e) => setWin(Number(e.target.value))} aria-label={t('Time window')}>
          {LANE_WINDOWS.map((m) => (
            <option key={m} value={m}>
              {m < 60 ? t('Last {n} min', { n: m }) : t('Last {n} h', { n: m / 60 })}
            </option>
          ))}
        </select>
        {cover !== null && <span className="dim">{t('Loaded from {time}', { time: new Date(cover).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) })}</span>}
      </div>
      {lanes.length === 0 ? (
        <p className="dim crew-empty">{t('Nothing yet.')}</p>
      ) : (
        <ul className="crew-lane-list">
          {lanes.map((l) => (
            <li key={l.mate} className="crew-lane">
              <b title={who(l.mate)}>{who(l.mate)}</b>
              <div className="crew-track">
                {cover !== null && <span className="crew-unloaded" style={{ width: wide(since, cover) }} />}
                {l.segs.map((s, i) => (
                  <div
                    key={i}
                    className={`crew-seg-bar ${s.state}`}
                    style={{ left: pct(s.from), width: wide(s.from, s.to) }}
                    title={`${s.label || segWord(s.state)}${s.run && s.run !== s.label ? ` · ${s.run}` : ''}${s.epoch !== null ? ` · e${s.epoch}` : ''} · ${segWord(s.state)} · ${t('{n} min', { n: mins(s.to - s.from) })}`}
                  >
                    {s.state === 'parked' ? t('parked, waiting') : segText(s)}
                  </div>
                ))}
                {l.marks.map((m, i) => (
                  <i key={i} className={`crew-mark ${m.kind}${m.failed ? ' failed' : m.kind === 'ci' ? ' green' : ''}`} style={{ left: pct(m.at) }} title={`${when(m.at)} ${kindWord(m.kind)}: ${m.detail}`} />
                ))}
              </div>
            </li>
          ))}
        </ul>
      )}
      <p className="crew-legend dim">
        {(['running', 'done', 'waiting', 'parked', 'failed'] as const).map((s) => (
          <span key={s} className={s}>
            {segWord(s)}
          </span>
        ))}
      </p>
      <p className="crew-legend crew-ticks dim">
        {TICKS.map((k) => (
          <span key={k.cls} className={k.cls}>
            {k.name()}
          </span>
        ))}
      </p>
    </div>
  )
}

const DOT = 14

/** What a stage says under its name: who is busy and what waits. */
function stageLine(busy: number, queued: number, rework: number): string {
  const parts = [busy > 0 ? tn(busy, '{n} mate busy', '{n} mates busy') : t('idle'), t('{n} queued', { n: queued })]
  if (rework > 0) parts.push(t('{n} rework', { n: rework }))
  return parts.join(' · ')
}

/**
 * The crew map as a graph: stages top to bottom, `to` rules as edges
 * (dashed when guarded), each live run a dot on its stage that slides to
 * the next one on handoff; hollow dots wait in the queue, rework in red.
 * A stage opens its mates and queue below.
 */
function Graph({ board, who }: { board: CrewBoard; who: (id: string) => string }) {
  const [open, setOpen] = useState<string | null>(null)
  const g = layoutGraph(board.stages)
  const at = new Map(g.nodes.map((n) => [n.id, n]))
  const dots: { run: string; x: number; y: number; queued: boolean; rework: boolean }[] = []
  const more = new Map<string, number>()
  const placed = new Set<string>()
  for (const s of board.stages) {
    const n = at.get(s.stage)
    if (!n) continue
    const fit = Math.max(1, Math.floor((n.w - 20) / DOT))
    const runs = stageRuns(s, board.queue).filter((d) => !placed.has(d.run))
    runs.slice(0, fit).forEach((d, i) => {
      placed.add(d.run)
      dots.push({ ...d, x: n.x + 12 + i * DOT, y: n.y + n.h - 11 })
    })
    if (runs.length > fit) more.set(s.stage, runs.length - fit)
  }
  const sel = board.stages.find((s) => s.stage === open)
  const waiting = sel ? board.queue.filter((q) => q.stage === sel.stage) : []
  return (
    <div className="crew-graph">
      {board.warnings.length > 0 && <p className="dim crew-empty">{t('The crew map has problems: {list}', { list: board.warnings.join('; ') })}</p>}
      <svg viewBox={`0 0 ${g.width} ${g.height}`} width="100%" role="img" aria-label={t('Crew graph')}>
        <defs>
          <marker id="crew-ar" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto">
            <path d="M0,0 L8,4 L0,8z" className="crew-ar" />
          </marker>
        </defs>
        {g.edges.map((e) => (
          <path key={e.key} d={e.d} className={`crew-edge${e.guard ? ' guard' : ''}${e.back ? ' back' : ''}`} markerEnd="url(#crew-ar)">
            <title>{e.when ? `${e.from} → ${e.to}: ${e.when}` : `${e.from} → ${e.to}`}</title>
          </path>
        ))}
        {g.nodes.map((n) => {
          const s = board.stages.find((x) => x.stage === n.id)
          if (!s)
            return (
              <g key={n.id} className="crew-node end">
                <rect x={n.x} y={n.y} width={n.w} height={n.h} rx={n.h / 2} />
                <text x={n.x + n.w / 2} y={n.y + n.h / 2 + 4} textAnchor="middle">
                  {n.id === END ? t('Done') : n.id}
                </text>
              </g>
            )
          const busy = s.mates.filter((m) => m.busy).length
          const rework = board.queue.filter((q) => q.stage === s.stage && q.kind === 'rework').length
          const extra = more.get(s.stage)
          return (
            <g
              key={n.id}
              className={`crew-node${busy > 0 ? ' busy' : ''}${open === n.id ? ' on' : ''}`}
              role="button"
              tabIndex={0}
              aria-label={`${s.stage}: ${stageLine(busy, s.queued, rework)}`}
              onClick={() => setOpen(open === n.id ? null : n.id)}
              onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), setOpen(open === n.id ? null : n.id))}
            >
              <rect x={n.x} y={n.y} width={n.w} height={n.h} rx={9} />
              <text x={n.x + 10} y={n.y + 17} className="name">
                {s.stage}
                <tspan className="dim"> {s.role}</tspan>
              </text>
              <text x={n.x + 10} y={n.y + 32} className="dim small">
                {stageLine(busy, s.queued, rework)}
              </text>
              {extra != null && (
                <text x={n.x + n.w - 8} y={n.y + n.h - 7} textAnchor="end" className="dim small">
                  +{extra}
                </text>
              )}
            </g>
          )
        })}
        {dots.map((d) => (
          <circle key={d.run} r={5} className={`crew-run${d.queued ? ' queued' : ''}${d.rework ? ' rework' : ''}`} style={{ transform: `translate(${d.x}px, ${d.y}px)` }}>
            <title>{d.queued ? (d.rework ? t('{run}, waiting: rework', { run: d.run }) : t('{run}, waiting', { run: d.run })) : d.run}</title>
          </circle>
        ))}
      </svg>
      {sel ? (
        <div className="crew-stage">
          <b>{sel.stage}</b> <span className="dim">{sel.role}</span>
          <ul>
            {sel.mates.length === 0 && <li className="dim">{t('No mate works this stage.')}</li>}
            {sel.mates.map((m) => (
              <li key={m.mate_id}>
                {who(m.mate_id) === m.mate_id ? m.label : who(m.mate_id)} <span className="dim">{m.busy ? t('busy') : t('idle')}</span>
                {m.run && m.busy && <span className="dim mono"> {m.run}</span>}
              </li>
            ))}
          </ul>
          {waiting.length > 0 && (
            <ol className="crew-queue">
              {waiting.map((q) => (
                <li key={`${q.run}:${q.enqueued_at}`}>
                  <span className={`crew-tag ${q.kind}`}>{q.kind === 'rework' ? t('Rework') : q.kind === 'needs' ? t('Needs') : t('New')}</span> {q.task}
                  <span className="dim mono"> {q.run}</span> <span className="dim">{t('from {who}', { who: q.from })}</span>
                </li>
              ))}
            </ol>
          )}
        </div>
      ) : (
        <p className="dim crew-empty">{t('Click a stage for its mates and queue.')}</p>
      )}
    </div>
  )
}

export function CrewTab({ bridge, state, workspace }: { bridge: Bridge; state: DaemonState; workspace: number }) {
  const { events, crew, error } = useCrewEvents(bridge, workspace)
  const [view, setView] = useState<ViewId>('chat')
  const { board, error: boardError } = useCrewBoard(bridge, workspace, view === 'graph')
  const mates = new Map([...state.mates, ...state.helpers].map((m) => [m.id, m]))
  // This workspace's own mates, so an idle one still gets its (empty) lane.
  const roster = [...state.mates]
    .filter((m) => (m.workspace ?? 1) === workspace)
    .sort((a, b) => a.number - b.number)
    .map((m) => m.id)
  // Mates whose turn is over, since when: a Working with no Done ends there.
  const idle = new Map(
    [...state.mates, ...state.helpers].filter((m) => m.status === 'waiting' || m.status === 'error' || m.status === 'unreachable').map((m) => [m.id, m.status_since]),
  )
  const who = (id: string) => {
    const m = mates.get(id)
    return m ? label(m) : id
  }
  return (
    <div className="side-crew">
      <div className="crew-head">
        <div className="crew-seg" role="tablist" aria-label={t('Crew views')}>
          {VIEWS.map((v) => (
            <button key={v.id} role="tab" aria-selected={v.id === view} className={v.id === view ? 'on' : ''} onClick={() => setView(v.id)}>
              {v.name()}
            </button>
          ))}
        </div>
        <button type="button" className="link crew-map-link" title={t('Settings › Workspaces › Crew map')} onClick={() => void bridge.showManage('workspaces', workspace, undefined, 'crew').catch(() => {})}>
          {t('Crew map')}
        </button>
      </div>
      {crew === false ? (
        <p className="dim crew-empty">{t('Crew is off for this project.')}</p>
      ) : crew === null ? (
        <p className="dim crew-empty">{error ? t("Can't reach ttyld.") : ''}</p>
      ) : (
        <>
          {view !== 'chat' && (view === 'graph' ? boardError : error) && <p className="dim crew-empty">{t("Can't reach ttyld.")}</p>}
          {view === 'chat' && <RouterChat key={workspace} bridge={bridge} workspace={workspace} />}
          {view === 'graph' && (board?.crew ? <Graph board={board} who={who} /> : null)}
          {view === 'lanes' && <Lanes events={events} mates={roster} idle={idle} who={who} />}
          {view === 'stream' && <Stream events={events} who={who} />}
        </>
      )}
    </div>
  )
}
