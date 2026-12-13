// The side panel's Crew tab (#588): how the team is working, as a segmented
// control over views of what ttyld keeps: Graph (the crew map with its live
// stages and queues, #580), Stream (the event log, #559) and Map (the map
// file, read and edited, #581). Lanes and Feed join them as they are built. The tab only shows where Crew is on.

import { useState } from 'react'
import type { Bridge } from '../lib/bridge.ts'
import { CrewMap } from './CrewMap.tsx'
import {
  END,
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
  { id: 'graph', name: () => t('Graph') },
  { id: 'stream', name: () => t('Stream') },
  { id: 'map', name: () => t('Map') },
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
          <path key={`${e.from}>${e.to}`} d={e.d} className={`crew-edge${e.guard ? ' guard' : ''}${e.back ? ' back' : ''}`} markerEnd="url(#crew-ar)">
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
  const [view, setView] = useState<ViewId>('graph')
  const { board, error: boardError } = useCrewBoard(bridge, workspace, view === 'graph')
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
          {view !== 'map' && (view === 'graph' ? boardError : error) && <p className="dim crew-empty">{t("Can't reach ttyld.")}</p>}
          {view === 'graph' && (board?.crew ? <Graph board={board} who={who} /> : null)}
          {view === 'stream' && <Stream events={events} who={who} />}
          {view === 'map' && <CrewMap bridge={bridge} workspace={workspace} />}
        </>
      )}
    </div>
  )
}
