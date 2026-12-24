// The side panel's Crew tab (#588): how the team is working, as a segmented
// control over views of what ttyld keeps: Graph (the crew map with its live
// stages and queues, #580), Lanes (each mate's work over time), Stream
// (the event log, #559). The map file, read and edited (#581), lives in
// Settings › Workspaces › Crew map (C8); a map problem's card opens it.
// Chat comes first: the workspace's router chat (#578).
// Feed (C5): what one mate is told: urgent now, a digest at its next turn, what was held and why.
// The tab is always there. Its states (C10): Crew off, with the switch; no runs yet, under an idle map; ttyld out of reach, the last board
// greyed with Retry; map problems on top, their stage or edge marked.

import { Fragment, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { Bridge } from '../lib/bridge.ts'
import { railModel } from '../lib/agents.ts'
import { ChipSelect } from './CrewChip.tsx'
import { Tile } from './Tile.tsx'
import {
  CREW_VIEWS,
  CAPTAIN,
  EDGE_KINDS,
  END,
  YOU,
  POLL_SECONDS,
  crewFlows,
  crewLanes,
  crewMates,
  crewMoves,
  graphMode,
  layoutFlow,
  runTag,
  type FlowNode,
  type FlowLayout,
  type FlowLine,
  graphEnds,
  liveLines,
  LANE_WINDOWS,
  LANES_NARROW,
  LANES_WIDE,
  buildLanes,
  layoutLanes,
  laneClashes,
  laneTotals,
  packRows,
  heldLabel,
  heldWord,
  mateRuns,
  scoreText,
  useCrewFeed,
  lanesCoverFrom,
  kindWord,
  kindsIn,
  LOG_KEEP,
  minuteGroups,
  runsIn,
  streamMoves,
  LIVE_MS,
  tagOf,
  layoutGraph,
  mapProblems,
  matesIn,
  newestFirst,
  reasonLine,
  stageMateRuns,
  stageRuns,
  useCrewBoard,
  useCrewEvents,
  useLaneView,
  type CrewBoard,
  type CrewEvent,
  type CrewQueued,
  type CrewStage,
  type CrewView,
  type CrewFlow,
  type EdgeKind,
  type GraphEnds,
  type GraphSize,
  type LaneSeg,
  type MapProblem,
} from '../lib/crew.ts'
import { fitScale } from '../lib/crewPanes.ts'
import { label, type DaemonState } from '../lib/store.ts'
import type { FeedItem, MateView, RouterView } from '../lib/types.ts'
import { tintVar } from '../lib/glyphs.tsx'
import { t, tn } from '../lib/i18n/index.ts'
import { hint, keyIndex, matches } from '../lib/keys.ts'

const two = (n: number) => String(n).padStart(2, '0')

/** HH:MM today, else the date and HH:MM. */
export function when(ms: number, now = Date.now()): string {
  const d = new Date(ms)
  const hm = `${two(d.getHours())}:${two(d.getMinutes())}`
  return d.toDateString() === new Date(now).toDateString() ? hm : `${d.toLocaleDateString()} ${hm}`
}

/** A mate's tile, as the frames show it beside its name; nothing for one the roster no longer has. */
export function mateAvatar(m: MateView | undefined): ReactNode {
  return m ? <Tile mate={m} emoji={false} /> : null
}

/** A view's name on the control. */
function viewName(v: CrewView): string {
  switch (v) {
    case 'graph':
      return t('Graph')
    case 'lanes':
      return t('Lanes')
    case 'stream':
      return t('Stream')
    case 'feed':
      return t('Feed')
  }
}

/** The Stream's mate lines (C4): the first this far in, the next each this far on. */
const LINE_X = 8
const LINE_GAP = 14
/** How far down its row a Stream dot sits: half the first line, under the row's 6px top. */
const DOT_Y = 15

/** A mate's line on the Stream: where it runs, its tint, and whether it flows (the mate is working). */
interface StreamLine {
  id: string
  x: number
  tint: string
  working: boolean
}

/** A row's mark on its mate's line: a dot, a dashed ring on an ask, and on a handoff an arrow to the mate that took it, flowing while recent. */
function StreamDot({ from, to, back, ask, live, width }: { from: number; to?: number; back: boolean; ask: boolean; live: boolean; width: number }) {
  const wire = to === undefined ? '' : `M${from} ${DOT_Y}L${to} ${DOT_Y}`
  const s = to === undefined ? 0 : Math.sign(to - from)
  return (
    <svg className="crew-ev-dot" width={width} height={DOT_Y * 2} aria-hidden="true">
      {to !== undefined && (
        <>
          <path className="halo" d={wire} />
          <path className={back ? 'wire back' : 'wire'} d={wire} />
          {live && <path className={back ? 'flow rev' : 'flow'} d={wire} />}
          <path className="head" d={`M${to - 4 * s} ${DOT_Y - 3}L${to} ${DOT_Y}L${to - 4 * s} ${DOT_Y + 3}`} />
        </>
      )}
      <circle className="glow" cx={from} cy={DOT_Y} r={6} />
      <circle className="dot" cx={from} cy={DOT_Y} r={3.2} />
      {ask && <circle className="ring" cx={from} cy={DOT_Y} r={7.5} />}
    </svg>
  )
}

/**
 * C4, the event log newest first: a line per mate down the left, each event a
 * dot on its mate's line (a handoff an arrow to the mate that took it), rows
 * grouped by the minute they happened (the time once per group), a coloured
 * tag per kind, chip filters for mate, kind and run, and "● Live" while the
 * tab keeps following the log. `roster` orders the lines; `tag` reads a run id
 * as its tag (`#613`).
 */
export function Stream({
  events,
  who,
  live = true,
  roster = [],
  mateOf = () => undefined,
  tag = (r) => r,
}: {
  events: CrewEvent[]
  who: (id: string) => string
  live?: boolean
  roster?: string[]
  mateOf?: (id: string) => MateView | undefined
  tag?: (run: string) => string
}) {
  const [mate, setMate] = useState('')
  const [kind, setKind] = useState('')
  const [run, setRun] = useState('')
  const rows = newestFirst(events, { mate: mate || null, kind: kind || null, run: run || null })
  const moves = streamMoves(events)
  const lines: StreamLine[] = [...roster, ...matesIn(events).filter((id) => !roster.includes(id))].map((id, i) => {
    const m = mateOf(id)
    return { id, x: LINE_X + i * LINE_GAP, tint: m ? tintVar(m.slot) : 'var(--text-dim)', working: m?.status === 'running' || m?.status === 'stalled' }
  })
  const line = new Map(lines.map((l) => [l.id, l]))
  const gutter = lines.length ? lines[lines.length - 1]!.x + LINE_X : 0
  const now = Date.now()
  return (
    <>
      <div className="crew-filters">
        <ChipSelect
          label={t('Filter by mate')}
          value={mate}
          onChange={setMate}
          options={[{ value: '', label: t('All mates'), text: t('All mates') }, ...matesIn(events).map((id) => ({ value: id, label: who(id), text: who(id) }))]}
        />
        <ChipSelect
          label={t('Filter by kind')}
          value={kind}
          onChange={setKind}
          options={[{ value: '', label: t('All kinds'), text: t('All kinds') }, ...kindsIn(events).map((k) => ({ value: k, label: kindWord(k), text: kindWord(k) }))]}
        />
        <ChipSelect
          label={t('Filter by run')}
          value={run}
          onChange={setRun}
          options={[{ value: '', label: t('All runs'), text: t('All runs') }, ...runsIn(events).map((r) => ({ value: r, label: tag(r), text: tag(r) }))]}
        />
        {live && (
          <span className="crew-live dim">
            <i aria-hidden="true" />
            {t('Live')}
          </span>
        )}
      </div>
      {rows.length === 0 ? (
        <p className="dim crew-empty">{t('Nothing yet.')}</p>
      ) : (
        <div className="crew-stream" style={{ '--w': lines.length ? `${gutter + 8}px` : '0px' } as React.CSSProperties}>
          <div className="crew-stream-scroll">
            <div className="crew-events" aria-label={t('Crew stream, newest first; each mate has a line, events sit on their mate’s line.')}>
              {lines.length > 0 && (
                <svg className="crew-stream-lines" width={gutter} aria-hidden="true">
                  {lines.map((l, i) => (
                    <g key={l.id} style={{ '--k': l.tint } as React.CSSProperties}>
                      <line x1={l.x} x2={l.x} y1={0} y2="100%" />
                      {l.working && <line className="flow" x1={l.x} x2={l.x} y1={0} y2="100%" style={{ animationDuration: `${(2 + i * 0.3).toFixed(1)}s` }} />}
                    </g>
                  ))}
                </svg>
              )}
              {minuteGroups(rows).map((g) => (
                <section key={g.minute} className="crew-min">
                  <time dateTime={new Date(g.at).toISOString()} title={new Date(g.at).toLocaleString()}>
                    {when(g.at)}
                  </time>
                  <ol>
                    {g.events.map((e) => {
                      const move = moves.get(e.seq)
                      const kind = tagOf(e, move?.back)
                      const from = e.mate_id ? line.get(e.mate_id) : undefined
                      const to = move?.to && move.to !== e.mate_id ? line.get(move.to) : undefined
                      return (
                        <li key={e.seq} className="crew-ev" data-tone={kind.tone}>
                          {from && <StreamDot from={from.x} to={to?.x} back={!!move?.back} ask={e.kind === 'ask'} live={now - e.at < LIVE_MS} width={gutter} />}
                          <span className="crew-ev-kind" title={kind.word}>
                            {kind.word}
                          </span>
                          <span className="crew-text">
                            {e.mate_id && <b>{who(e.mate_id)}</b>} {e.detail}
                            {e.run && <>{' '}<span className="crew-run-tag">{tag(e.run)}</span></>}
                          </span>
                        </li>
                      )
                    })}
                  </ol>
                </section>
              ))}
            </div>
          </div>
        </div>
      )}
      <p className="crew-foot dim">
        <span>{t('Newest first · {n} kept of {of}', { n: events.length.toLocaleString(), of: LOG_KEEP.toLocaleString() })}</span>
        <span>{t('Hover a time for the date')}</span>
      </p>
    </>
  )
}

/** The word for a stretch's state, for its tooltip. */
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
      return t('parked')
  }
}

/** About how wide a character of an 11px mono run label is. */
const CHAR = 6.6

/**
 * The words over a stretch: its run (`LIN-42 · e2 · slot A`, the slot going
 * first, then the epoch, when the line is short), a lost claim, a parked run,
 * else its status words. A second pass through a stage says `rework` after the
 * run, and a mate working more than one stage (`staged`) names the stage.
 */
function segText(s: LaneSeg, tag: string, px: number, staged: boolean): string {
  if (s.state === 'parked') return t('parked, waits')
  if (!s.run || s.label !== s.run) return s.label
  const word = s.rework ? t('rework') : staged && s.stage ? s.stage : null
  const run = word ? `${tag} ${word}` : tag
  if (s.state === 'failed') return `${run} · ${t('claim lost')}`
  if (s.epoch === null) return run
  const full = `${run} · e${s.epoch}`
  const withSlot = s.slot ? `${full} · ${t('slot {n}', { n: s.slot })}` : full
  const fits = (text: string) => px >= text.length * CHAR
  return fits(withSlot) ? withSlot : fits(full) ? full : fits(run) ? run : tag
}

const mins = (ms: number) => Math.max(1, Math.round(ms / 60_000))

/** A stretch narrower than this has no words over it (its tooltip has them): a letter and an ellipsis say nothing. */
const LABEL_ROOM = 30

/** Under this many px wide, the lanes draw each mate's card over its lanes. */
const THIN = 640

/** A window as the picker and the home's tabs row say it: `Last 2 h`. */
const windowText = (m: number) => (m < 60 ? t('Last {n} min', { n: m }) : t('Last {n} h', { n: m / 60 }))

/** The Project home's tabs row, right of the tabs while Lanes is open: the window and the run the lanes show (C3). */
export function LanesShown() {
  const [{ win, run }] = useLaneView()
  return (
    <span className="home-graph-mode dim">
      {windowText(win)} · <span className="ln-ink">{run || t('all runs')}</span>
    </span>
  )
}

/** C3's legend: the lines, then the dots; waiting joins it while a wait is in view. */
function LanesKey({ waiting }: { waiting: boolean }) {
  const items = [
    ['running', t('running')],
    ['done', t('done')],
    ['parked', t('parked')],
    ...(waiting ? [['waiting', t('waiting')]] : []),
    ['handoff', t('handoff')],
    ['bounce', t('sent back')],
    ['failed', t('claim lost')],
    ['green', t('merge or CI green')],
    ['red', t('CI red')],
  ]
  return (
    <p className="ln-key">
      {items.map(([cls, name]) => (
        <span key={cls}>
          <i className={cls} aria-hidden />
          {name}
        </span>
      ))}
    </p>
  )
}

/**
 * C3: each mate's card on the left (its colour, how many of its lanes run, its
 * model, a run waiting when it is at its limit), a line per lane over the
 * chosen window: a stretch per turn or claim, running ones pulsing, done grey,
 * parked dashed, a lost claim red; a handoff links the lane that handed a run
 * on to the lane that took it, violet, or orange and dashed when it was sent
 * back. Dots mark merges and CI. A file two lanes both touch glows on both,
 * joined by a dotted line, with a banner under the lanes. The head counts the
 * lanes running against MAX_RUNNING. Narrower than THIN (the side panel,
 * which passes `narrow` to start there), each card sits over its lanes.
 * Hover a stretch for its run and length.
 */
export function Lanes({
  events,
  mates,
  idle,
  who,
  mateOf = () => undefined,
  board = null,
  openMates,
  narrow = false,
}: {
  events: CrewEvent[]
  mates: string[]
  idle: Map<string, number>
  who: (id: string) => string
  /** A mate's view, for its colour and model. */
  mateOf?: (id: string) => MateView | undefined
  /** The crew board, for how many lanes each mate has open, the cap, and the map's stage order. */
  board?: CrewBoard | null
  openMates?(ids: string[]): void
  /** Starts at the side panel's width, before the box is measured. */
  narrow?: boolean
}) {
  const [{ win, run }, setView] = useLaneView()
  const [now, setNow] = useState(() => Date.now())
  // How wide the drawing's box is, so the time axis fills it.
  const box = useRef<HTMLDivElement>(null)
  const [boxW, setBoxW] = useState(narrow ? 340 : 1100)
  // Under this, each mate's card goes over its lanes so the time axis keeps the width (the side panel).
  const thin = boxW < THIN
  // Open stretches grow with the clock, not only when an event lands.
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(id)
  }, [])
  const span = win * 60_000
  const since = now - span
  const lanes = buildLanes(events, mates, since, now, idle, board?.leases)
  const drawn = lanes.length > 0
  useEffect(() => {
    const el = box.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(([e]) => e && e.contentRect.width > 0 && setBoxW(e.contentRect.width))
    ro.observe(el)
    return () => ro.disconnect()
  }, [drawn])
  // The tab holds the newest events only: say where they start when the
  // window reaches back further, and shade what isn't loaded.
  const cover = lanesCoverFrom(events, since)
  const hm = (at: number) => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false })
  // One count for the head and this view: staged mates' lanes, running now.
  const totals = laneTotals(events, mates, board, idle, now)
  // A run waiting on a lane, for the mate whose stage holds it.
  const waiting = (mate: string) => {
    const stage = board?.stages.find((s) => s.mates.some((m) => m.mate_id === mate))
    return stage ? board?.queue.find((q) => q.stage === stage.stage) : undefined
  }
  const model = (id: string) => {
    const m = mateOf(id)
    const r = m && railModel(m)
    return r ? (r.family === 'claude' ? `${r.name} · Claude` : r.name) : null
  }
  const blocks = lanes.map((l) => {
    const segs = run ? l.segs.filter((s) => s.run === run) : l.segs
    const rows = packRows(segs)
    const mine = totals.by.get(l.mate) ?? { total: 1, running: 0, staged: true }
    const n = Math.max(mine.total, rows.length)
    const queued = mine.running >= n ? waiting(l.mate) : undefined
    const line = thin ? null : model(l.mate)
    return { mate: l.mate, rows, lanes: n, running: mine.running, marks: run ? l.marks.filter((m) => m.run === run) : l.marks, queued, line, lines: 2 + (line ? 1 : 0) + (queued ? 1 : 0) }
  })
  const cap = board?.max_running
  const atLimit = cap !== undefined && totals.running >= cap
  const clashes = laneClashes(events).slice(0, 2)
  const g = layoutLanes(blocks, { since, now, width: boxW, geo: thin ? LANES_NARROW : LANES_WIDE, order: board?.stages.map((s) => s.stage), clashes })
  const tag = (r: string) => runTag(board, r)
  // A free lane of a staged mate takes its next run from the queue of the stage it serves.
  const freeText = (mate: string) => {
    const mine = board?.stages.find((s) => s.mates.some((m) => m.mate_id === mate))
    return mine && !thin ? t('free · pulls from {stage} when a run is ready for it', { stage: mine.stage }) : t('free')
  }
  // "eng lane 1 (LIN-42)": which lane of a mate holds a clash's stretch, for its banner.
  const party = (mate: string, k: number) => {
    const u = g.runs.find((x) => x.clash === k && x.mate === mate)
    return u?.seg.run ? t('{mate} lane {n} ({run})', { mate: who(mate), n: u.row + 1, run: tag(u.seg.run) }) : who(mate)
  }
  // Which stages each mate's stretches in view took: one that works several names the stage over each run.
  const stagesOf = new Map(lanes.map((l) => [l.mate, new Set(l.segs.flatMap((s) => (s.stage ? [s.stage] : [])))]))
  const free = g.x0 + (g.now - g.x0) / 60
  return (
    <div className={`ln${thin ? ' narrow' : ''}`}>
      <div className="ln-top">
        <ChipSelect label={t('Time window')} value={String(win)} onChange={(v) => setView({ win: Number(v) })} plain options={LANE_WINDOWS.map((m) => ({ value: String(m), label: windowText(m), text: windowText(m) }))} />
        <ChipSelect
          label={t('Filter by run')}
          value={run}
          onChange={(v) => setView({ run: v })}
          options={[{ value: '', label: t('All runs'), text: t('All runs') }, ...runsIn(events).map((r) => ({ value: r, label: r, text: r }))]}
        />
        <span className="ln-count">
          {t('{n} of {of} lanes running on this Mac', { n: totals.running, of: totals.total })}
          {cap !== undefined && ` · MAX_RUNNING ${cap}`}
        </span>
        {atLimit && <span className="ln-limit">{t('At limit')}</span>}
        {cover !== null && <span className="ln-count">{t('Loaded from {time}', { time: hm(cover) })}</span>}
        <LanesKey waiting={g.runs.some((u) => u.seg.state === 'waiting')} />
      </div>
      {lanes.length === 0 ? (
        <p className="dim crew-empty">{t('Nothing yet.')}</p>
      ) : (
        <div className="ln-box" ref={box}>
          <div className="ln-canvas" role="img" aria-label={t('Crew lanes over the window, one line per lane; runs, handoffs and send-backs drawn as lines.')} style={{ height: g.height }}>
            <svg width={g.width} height={g.height} viewBox={`0 0 ${g.width} ${g.height}`} aria-hidden="true">
              {g.ticks.map((k) => (
                <path key={k.at} className="ln-grid" d={`M${k.x} ${g.top}V${g.bottom}`} />
              ))}
              <rect className="ln-ahead" x={g.now} y={g.top} width={Math.max(0, g.width - g.now)} height={g.bottom - g.top} />
              {cover !== null && <rect className="ln-ahead" x={g.x0} y={g.top} width={Math.max(0, g.x(cover) - g.x0)} height={g.bottom - g.top} />}
              {g.cards.flatMap((c) => c.ys.map((y) => <path key={`${c.mate}:${y}`} className="ln-base" d={`M${g.x0} ${y}H${g.now}`} />))}
              {g.runs.map((u, i) => {
                const d = `M${u.x1} ${u.y}H${u.x2}`
                return (
                  <g key={i} className={`ln-run ${u.seg.state}${u.clash >= 0 ? ' clash' : ''}`}>
                    <title>{`${u.seg.label || segWord(u.seg.state)}${u.seg.run && u.seg.run !== u.seg.label ? ` · ${u.seg.run}` : ''}${u.seg.epoch !== null ? ` · e${u.seg.epoch}` : ''}${u.seg.slot ? ` · ${t('slot {n}', { n: u.seg.slot })}` : ''} · ${segWord(u.seg.state)} · ${t('{n} min', { n: mins(u.seg.to - u.seg.from) })}`}</title>
                    {u.clash >= 0 && <path className="glow" d={d} />}
                    {u.seg.state === 'running' ? (
                      <>
                        <path className="halo" d={d} />
                        <path className="wire" d={d} />
                        <path className="ln-dots" d={d} />
                      </>
                    ) : (
                      <path className="line" d={d} />
                    )}
                    <path className="hit" d={d} />
                  </g>
                )
              })}
              {g.links.map((k, i) => (
                <g key={i} className={`ln-link ${k.kind}`}>
                  <path className="halo" d={k.d} />
                  <path className="wire" d={k.d} />
                  <path className="ln-dots" d={k.d} />
                </g>
              ))}
              {g.clashes.map((c) => (
                <path key={c.clash} className="ln-clash-line" d={`M${c.x} ${c.y1}V${c.y2}`} />
              ))}
              {g.dots.map((d, i) => (
                <g key={i} className={`ln-dot ${d.tone}`}>
                  <circle cx={d.x} cy={d.y} r={4.5} />
                  <circle cx={d.x} cy={d.y} r={2.6} />
                </g>
              ))}
              {g.runs
                .filter((u) => u.seg.state !== 'parked')
                .map((u, i) => (
                  <circle key={i} className="ln-start" cx={u.x1} cy={u.y} r={2} />
                ))}
              <path className="ln-now" d={`M${g.now} ${g.top}V${g.bottom}`} />
            </svg>
            {g.ticks
              .filter((k) => k.label)
              .map((k) => (
                <span key={k.at} className="ln-tick" style={{ left: k.x }}>
                  {hm(k.at)}
                </span>
              ))}
            <span className="ln-tick now" style={{ left: g.now }}>
              {t('now')}
            </span>
            {g.cards.map((c, i) => {
              const b = blocks[i]!
              const idleAt = idle.get(c.mate)
              const { queued, line } = b
              const view = mateOf(c.mate)
              return (
                <Fragment key={c.mate}>
                  <div className="ln-card" style={{ top: c.top, width: g.geo.card || '100%', height: c.height, ...(view ? { '--t': tintVar(view.slot) } : {}) } as React.CSSProperties}>
                    <i className="ln-bar" style={{ height: c.bar }} aria-hidden />
                    <span className="ln-who">
                      <b title={who(c.mate)}>{who(c.mate)}</b>
                      <span className="ln-lanes">
                        {idleAt !== undefined && b.running === 0
                          ? b.lanes === 1
                            ? t('idle since {time} · 1 lane', { time: hm(idleAt) })
                            : t('idle since {time} · {n} lanes', { time: hm(idleAt), n: b.lanes })
                          : b.lanes === 1
                            ? t('{n} of 1 lane running', { n: b.running })
                            : t('{n} of {of} lanes running', { n: b.running, of: b.lanes })}
                      </span>
                      {line && <span className="ln-model">{line}</span>}
                      {queued && (
                        <span className="ln-wait" title={t('At limit · {run} waits for a lane', { run: queued.run_tag ?? queued.run })}>
                          {t('At limit · {run} waits for a lane', { run: queued.run_tag ?? queued.run })}
                        </span>
                      )}
                    </span>
                    <i className={`ln-state${b.running > 0 ? ' on' : ''}`} aria-hidden />
                  </div>
                  {c.ys.map((y, n) => (
                    <span key={n} className="ln-no" style={{ left: g.geo.label, top: y - 8 }}>
                      {t('lane {n}', { n: n + 1 })}
                    </span>
                  ))}
                  {c.free.map((n) => (
                    <span key={`free${n}`} className="ln-free" style={{ left: free, top: c.ys[n]! - 20 }}>
                      {freeText(c.mate)}
                    </span>
                  ))}
                </Fragment>
              )
            })}
            {g.runs.map((u, i) =>
              u.room < LABEL_ROOM ? null : (
                <span key={i} className={`ln-label ${u.seg.state}${u.clash >= 0 ? ' clash' : ''}`} style={{ left: u.x1 + 6, top: u.y - 20, maxWidth: u.room }}>
                  {segText(u.seg, u.seg.run ? tag(u.seg.run) : '', u.room, (stagesOf.get(u.mate)?.size ?? 0) > 1)}
                </span>
              ),
            )}
            {g.clashes.map((c) => {
              const text = t('clash · {file}', { file: clashes[c.clash]!.file.split('/').pop() ?? clashes[c.clash]!.file })
              // Kept inside the drawing: half the tag's width either side of the line.
              const half = (text.length * CHAR + 18) / 2
              return (
                <span key={c.clash} className="ln-clash-tag" style={{ left: Math.max(g.x0 + half, Math.min(c.x, g.width - g.geo.bleed - half)), top: c.tag - 11 }}>
                  {text}
                </span>
              )
            })}
          </div>
        </div>
      )}
      {clashes.map((c, k) => (
        <div key={c.file} className="ln-clash" role="status">
          <i aria-hidden />
          <span className="ln-clash-text">
            <b>
              {t('Clash since {time} on', { time: hm(c.at) })} <span className="mono">{c.file}</span>
            </b>
            <span className="dim">
              {c.own ? t("Two of {mate}'s lanes both edit it.", { mate: who(c.mates[0]!) }) : t('{a} and {b} both edit it. Both feeds have it as urgent.', { a: party(c.mates[0]!, k), b: party(c.mates[1] ?? c.mates[0]!, k) })}{' '}
              {t('Glowing amber above, joined by the dotted line.')}
            </span>
          </span>
          {openMates && (
            <button type="button" className="ln-pill" onClick={() => openMates(c.mates)}>
              {t('Open both')}
            </button>
          )}
        </div>
      ))}
    </div>
  )
}

const DOT = 14
/** How long a fresh handoff rides its edge before it settles as a dot in the queue. */
const FLIGHT_MS = 6000

/** The clock: every 30 s, and again at each of `at`'s times still to come, so a flight lands on time and the waits on the card keep growing. */
function useNow(at: number[]): number {
  const [now, setNow] = useState(() => Date.now())
  const next = Math.min(Infinity, ...at.filter((x) => x > now))
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(id)
  }, [])
  useEffect(() => {
    if (next === Infinity) return
    const id = setTimeout(() => setNow(Date.now()), Math.max(50, next - Date.now() + 20))
    return () => clearTimeout(id)
  }, [next])
  return now
}

/** The line under a queued run: why it sits where it does in the drain order. */
function queueWhy(q: CrewQueued, who: (id: string) => string, now: number): string {
  if (q.kind === 'rework') {
    const held = q.prefer && q.prefer_until && q.prefer_until > now ? ' ' + t('Held for {mate}, which last had it, until {time}.', { mate: who(q.prefer), time: when(q.prefer_until, now) }) : ''
    return t('Back from {from}, so it goes first.', { from: q.from }) + held
  }
  if (q.kind === 'needs') return t('{from} needs it before it can finish.', { from: q.from })
  return t('New work, oldest first. Waiting {n} min.', { n: mins(Math.max(0, now - q.enqueued_at)) })
}

/** "3 of 5 lanes busy" once ttyld sends lanes, else how many mates are on a run. */
function stageBusy(s: CrewStage): string {
  if (s.mates.length > 0 && s.mates.every((m) => m.lanes)) {
    const open = s.mates.reduce((n, m) => n + m.lanes!.open, 0)
    const busy = s.mates.reduce((n, m) => n + m.lanes!.busy, 0)
    return t('{busy} of {open} lanes busy', { busy, open })
  }
  return t('{busy} of {n} mates busy', { busy: s.mates.filter((m) => m.busy).length, n: s.mates.length })
}

/** A line's kind as the legend names it. */
export function edgeWord(k: EdgeKind): string {
  switch (k) {
    case 'route':
      return t('route')
    case 'handoff':
      return t('handoff')
    case 'result':
      return t('result')
    case 'bounce':
      return t('bounce')
    case 'ask':
      return t('asks you')
  }
}

/** The key under the graph: what each line means; a pulse runs the way the work goes. */
export function GraphLegend({ extra }: { extra?: ReactNode }) {
  return (
    <p className="crew-key">
      {EDGE_KINDS.map((k) => (
        <span key={k}>
          <i className={`line ${k}`} aria-hidden />
          {edgeWord(k)}
        </span>
      ))}
      <span>
        <i className="dash" aria-hidden />
        {t('guarded')}
      </span>
      {extra}
    </p>
  )
}

/** C2's line under a stage: `pm busy on LIN-60 · 1 queued`, `eng, eng-2 busy · 3 queued · 1 rework`, `qa idle · 1 queued`. */
function fullLine(s: CrewStage, who: (id: string) => string, board: CrewBoard, rework: number): string {
  const busy = s.mates.filter((m) => m.busy)
  const names = busy.map((m) => (who(m.mate_id) === m.mate_id ? m.label : who(m.mate_id)))
  const runs = [...new Set(busy.flatMap((m) => stageMateRuns(s, m, board.leases)))]
  const head = busy.length === 0 ? (s.mates[0] ? t('{who} idle', { who: names[0] ?? (who(s.mates[0].mate_id) === s.mates[0].mate_id ? s.mates[0].label : who(s.mates[0].mate_id)) }) : t('idle')) : busy.length === 1 && runs.length === 1 ? t('{who} busy on {run}', { who: names[0]!, run: runs[0]! }) : t('{who} busy', { who: names.join(', ') })
  const parts = [head, t('{n} queued', { n: s.queued })]
  if (rework > 0) parts.push(t('{n} rework', { n: rework }))
  return parts.join(' · ')
}

/** Top right of a stage in C2: each mate's lanes, `eng 2 of 3 lanes · eng-2 1 of 2`. Empty until ttyld sends them. */
function mateLanes(s: CrewStage, who: (id: string) => string): string {
  const withLanes = s.mates.filter((m) => m.lanes)
  if (withLanes.length === 0) return ''
  return withLanes
    .map((m, i) => {
      const name = who(m.mate_id) === m.mate_id ? m.label : who(m.mate_id)
      return i === 0 ? t('{who} {busy} of {open} lanes', { who: name, busy: m.lanes!.busy, open: m.lanes!.open }) : t('{who} {busy} of {open}', { who: name, busy: m.lanes!.busy, open: m.lanes!.open })
    })
    .join(' · ')
}

/** What a stage says under its name: who is busy and what waits. */
function stageLine(busy: number, queued: number, rework: number): string {
  const parts = [busy > 0 ? t('{n} busy', { n: busy }) : t('idle'), t('{n} queued', { n: queued })]
  if (rework > 0) parts.push(t('{n} rework', { n: rework }))
  return parts.join(' · ')
}

/** A node as the graph names it: the Captain, You, Done, or the stage. */
export function nodeName(id: string): string {
  return id === CAPTAIN ? t('Captain') : id === YOU ? t('You') : id === END ? t('Done') : id
}

/**
 * The crew map as a graph: stages top to bottom, `to` rules as edges
 * (dashed when guarded), each live run a dot on its stage that slides to
 * the next one on handoff; hollow dots wait in the queue, rework in amber.
 * The side tab draws the map alone (C10); the full view (`size`) adds the
 * Captain, who routes runs in and gets results back, and You, whom mates
 * ask, and Done counts today's merges. A line something moved along lately
 * pulses the way the work went (H4). A stage opens its mates and queue below.
 */
export function Graph({
  board,
  who,
  mateOf,
  problems,
  stale,
  idle = false,
  foot,
  size,
  run,
  path,
  onRun,
  onHold,
  flows = [],
  asking = [],
  onMate,
}: {
  board: CrewBoard
  who: (id: string) => string
  /** A mate's view, for its tile on the open stage's card. */
  mateOf?: (id: string) => MateView | undefined
  problems: MapProblem[]
  stale: boolean
  /** No run has touched the crew yet: the map stands a shade back (C10). */
  idle?: boolean
  foot?: ReactNode
  /** The full view's size (C2): wider, with each edge's rule written beside it. */
  size?: GraphSize
  /** The selected run, ringed; `path` holds its edges (`from>to`). */
  run?: string | null
  path?: Set<string>
  onRun?(run: string): void
  /** Hold or release a stage (`POST /v1/crew/stages/{stage}/hold`); rejects when ttyld refuses. */
  onHold?(stage: string, held: boolean): Promise<void>
  /** What moved along the lines, from the log (`crewFlows`). */
  flows?: CrewFlow[]
  /** Mates waiting on you (an approval open): their stages' lines to You pulse. */
  asking?: string[]
  /** A mate picked on the open stage's card. */
  onMate?(id: string): void
}) {
  const [open, setOpen] = useState<string | null>(null)
  const holds = useHolds(onHold)
  const badStage = new Map(problems.flatMap((p) => (p.stage ? [[p.stage, p.text] as const] : [])))
  const badEdge = (from: string, to: string) => problems.some((p) => p.edge?.from === from && p.edge.to === to)
  const ends = size ? graphEnds(board, flows, asking) : undefined
  const g = layoutGraph(board.stages, size, ends)
  const at = new Map(g.nodes.map((n) => [n.id, n]))
  const now = useNow(board.queue.map((q) => q.enqueued_at + FLIGHT_MS))
  const live = liveLines(flows, ends ?? NO_ENDS, now)
  const waitingOnYou = asking.filter((m) => board.stages.some((s) => s.mates.some((x) => x.mate_id === m))).length
  // A run handed off a moment ago rides the edge to its stage, labelled `#604 → qa`, until it settles in the queue.
  const flying = new Map<string, { x: number; y: number; to: string }>()
  for (const q of board.queue) {
    // `from` is the sending mate's label (or a stage's name): its node is the stage that mate works.
    const a = at.get(board.stages.find((s) => s.stage === q.from || s.mates.some((m) => m.label === q.from))?.stage ?? '')
    const b = at.get(q.stage)
    // Only a hop down to the next row has an edge to ride; a rework or long hop shows as a queued dot.
    if (!a || !b || b.y < a.y + a.h || b.y - (a.y + a.h) > 40 || now - q.enqueued_at >= FLIGHT_MS || flying.has(q.run)) continue
    flying.set(q.run, { x: (a.x + a.w / 2 + b.x + b.w / 2) / 2, y: (a.y + a.h + b.y) / 2, to: q.stage })
  }
  const dots: { run: string; x: number; y: number; queued: boolean; rework: boolean }[] = []
  const more = new Map<string, number>()
  const placed = new Set<string>()
  for (const s of board.stages) {
    const n = at.get(s.stage)
    if (!n) continue
    // Top right, beside the stage name, filling leftward from the edge as in C1; the full view's taller card (C2) keeps them in a row under its text.
    const fit = Math.max(3, Math.floor((n.w - (size?.h ? 40 : 120)) / DOT))
    const runs = stageRuns(s, board.queue, board.leases).filter((d) => !placed.has(d.run) && !flying.has(d.run))
    const shown = runs.slice(0, fit)
    shown.forEach((d, i) => {
      placed.add(d.run)
      dots.push(size?.h ? { ...d, x: n.x + 16 + i * DOT, y: n.y + n.h - 13 } : { ...d, x: n.x + n.w - 14 - (shown.length - 1 - i) * DOT, y: n.y + 15 })
    })
    if (runs.length > fit) more.set(s.stage, runs.length - fit)
  }
  const sel = board.stages.find((s) => s.stage === open)
  // The side tab's arrows are its own, so a full view open beside it keeps its colours.
  const ar = size ? 'crew-ar' : 'crew-ar-side'
  // Where a stage's text sits: C10's 12 px in on the side tab, the full view's own 10.
  const inset = size ? { x: 10, name: 17, line: 32 } : { x: 12, name: 19, line: 35 }
  return (
    <div className={`crew-graph${size ? '' : ' side'}${stale ? ' stale' : ''}${idle ? ' idle' : ''}`}>
      {/* The side tab's map is drawn at its own size (C10), so its text reads at the type scale. */}
      <svg viewBox={`0 0 ${g.width} ${g.height}`} width={size ? '100%' : g.width} height={size ? undefined : g.height} role="img" aria-label={t('Crew graph')}>
        <defs>
          <marker id={ar} viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto">
            <path d="M0,0 L8,4 L0,8z" className="crew-ar" />
          </marker>
          <marker id={`${ar}-fault`} viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto">
            <path d="M0,0 L8,4 L0,8z" className="crew-ar fault" />
          </marker>
        </defs>
        {g.edges.map((e) => (
          <path
            key={e.key}
            d={e.d}
            className={`crew-edge ${e.kind}${e.guard ? ' guard' : ''}${e.back ? ' back' : ''}${badEdge(e.from, e.to) ? ' fault' : ''}${path?.has(`${e.from}>${e.to}`) ? ' path' : ''}`}
            markerEnd={`url(#${badEdge(e.from, e.to) ? `${ar}-fault` : ar})`}
          >
            <title>{`${edgeWord(e.kind)}: ${nodeName(e.from)} → ${nodeName(e.to)}${e.when ? `: ${e.when}` : ''}`}</title>
          </path>
        ))}
        {g.edges
          .filter((e) => live.has(`${e.kind}:${e.from}>${e.to}`))
          .map((e) => (
            <path key={`p${e.key}`} d={e.d} className={`crew-pulse ${e.kind}`} aria-hidden />
          ))}
        {size &&
          g.edges.map(
            (e) =>
              (e.when || e.guardName) && (
                <text key={`l${e.key}`} x={e.label.x} y={e.label.y} textAnchor={e.label.anchor} className="crew-edge-label">
                  {e.when}
                  {e.guardName && (
                    <tspan className="mono guard">
                      {e.when ? ' · ' : ''}
                      {t('guard {name}', { name: e.guardName })}
                    </tspan>
                  )}
                </text>
              ),
          )}
        {g.nodes.map((n) => {
          const s = board.stages.find((x) => x.stage === n.id)
          if (n.id === CAPTAIN || n.id === YOU || (n.id === END && board.today && ends)) {
            const line =
              n.id === CAPTAIN
                ? board.today
                  ? t('routed {n} · returned {m}', { n: board.today.routed, m: board.today.returned })
                  : t('routes new runs')
                : n.id === YOU
                  ? waitingOnYou > 0
                    ? t('asks · {n} waiting', { n: waitingOnYou })
                    : t('nothing waiting')
                  : t('merged today · {n}', { n: board.today!.merged })
            const cls = n.id === CAPTAIN ? 'captain' : n.id === YOU ? `you${waitingOnYou > 0 ? ' asking' : ''}` : 'end'
            return (
              <g key={n.id} className={`crew-node ${cls}`} aria-label={`${nodeName(n.id)}: ${line}`}>
                <rect x={n.x} y={n.y} width={n.w} height={n.h} rx={9} />
                <text x={n.x + 10} y={n.y + 17} className="name">
                  {nodeName(n.id)}
                </text>
                <text x={n.x + 10} y={n.y + 32} className="dim small">
                  {line}
                </text>
              </g>
            )
          }
          if (!s)
            return (
              <g key={n.id} className="crew-node end">
                <rect x={n.x} y={n.y} width={n.w} height={n.h} rx={size ? 9 : n.h / 2} />
                <text x={n.x + n.w / 2} y={n.y + n.h / 2 + 4} textAnchor="middle">
                  {n.id === END ? t('Done') : n.id}
                </text>
              </g>
            )
          const busy = s.mates.filter((m) => m.busy).length
          const rework = board.queue.filter((q) => q.stage === s.stage && q.kind === 'rework').length
          const extra = more.get(s.stage)
          const fault = badStage.has(s.stage)
          // A stage no mate can work says so instead of its counts.
          const line = fault && s.mates.length === 0 ? t('no mate has this role') : size?.h ? fullLine(s, who, board, rework) : stageLine(busy, s.queued, rework)
          const lanes = size?.h ? mateLanes(s, who) : ''
          return (
            <g
              key={n.id}
              className={`crew-node${busy > 0 ? ' busy' : ''}${open === n.id ? ' on' : ''}${fault ? ' fault' : ''}`}
              role="button"
              tabIndex={0}
              aria-label={(fault && s.mates.length === 0 ? badStage.get(s.stage)! : `${s.stage}: ${line}${fault ? `. ${badStage.get(s.stage)}` : ''}`).replaceAll('`', '')}
              onClick={() => setOpen(open === n.id ? null : n.id)}
              onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), setOpen(open === n.id ? null : n.id))}
            >
              <rect x={n.x} y={n.y} width={n.w} height={n.h} rx={9} />
              <text x={n.x + inset.x} y={n.y + inset.name} className="name">
                {s.stage}
                <tspan className="dim role" dx={size ? undefined : 6}>
                  {size ? ` ${s.role}` : s.role}
                </tspan>
              </text>
              {lanes && (
                <text x={n.x + n.w - inset.x} y={n.y + inset.name} textAnchor="end" className="dim small">
                  {lanes}
                </text>
              )}
              <text x={n.x + inset.x} y={n.y + inset.line} className="dim small">
                {line}
              </text>
              {extra != null && (
                <text x={n.x + n.w - 8} y={n.y + n.h - 9} textAnchor="end" className="dim small">
                  +{extra}
                </text>
              )}
            </g>
          )
        })}
        {[...flying].map(([id, f]) => (
          <g key={`fly:${id}`} className="crew-fly">
            <text x={f.x - 9} y={f.y + 3.5} textAnchor="end" className="crew-fly-label mono">
              {id} → {f.to}
            </text>
            <circle r={5} className="crew-run" style={{ transform: `translate(${f.x}px, ${f.y}px)` }} />
          </g>
        ))}
        {dots.map((d) => (
          <circle
            key={d.run}
            r={d.run === run ? 6.5 : size ? 5 : d.queued ? 4 : 4.5}
            className={`crew-run${d.queued ? ' queued' : ''}${d.rework ? ' rework' : ''}${d.run === run ? ' sel' : ''}${onRun ? ' pick' : ''}`}
            style={{ transform: `translate(${d.x}px, ${d.y}px)` }}
            onClick={onRun && (() => onRun(d.run))}
          >
            <title>{d.queued ? (d.rework ? t('{run}, waiting: rework', { run: d.run }) : t('{run}, waiting', { run: d.run })) : d.run}</title>
          </circle>
        ))}
      </svg>
      {sel ? <StageCard sel={sel} board={board} who={who} mateOf={mateOf} onMate={onMate} holds={holds} stale={stale} now={now} /> : foot}
    </div>
  )
}

/** The side tab draws no Captain or You (C10): no lines to them. */
const NO_ENDS: GraphEnds = { routes: [], results: [], asks: [] }

/** Holds in flight and failed, per stage, so opening another card shows neither (#948). */
interface Holds {
  on: boolean
  holding: ReadonlySet<string>
  failed: ReadonlySet<string>
  hold(stage: string, held: boolean): void
}

function useHolds(onHold?: (stage: string, held: boolean) => Promise<void>): Holds {
  const [holding, setHolding] = useState<ReadonlySet<string>>(new Set())
  const [failed, setFailed] = useState<ReadonlySet<string>>(new Set())
  const mark = (set: typeof setHolding, stage: string, on: boolean) => set((s) => { const n = new Set(s); on ? n.add(stage) : n.delete(stage); return n })
  return {
    on: !!onHold,
    holding,
    failed,
    hold: (stage, held) => {
      if (!onHold) return
      mark(setHolding, stage, true)
      mark(setFailed, stage, false)
      onHold(stage, held).catch(() => mark(setFailed, stage, true)).finally(() => mark(setHolding, stage, false))
    },
  }
}

/** An open stage's card: its mates and lanes, Hold or Release, and its queue in priority order. */
function StageCard({ sel, board, who, mateOf, onMate, holds, stale, now }: { sel: CrewStage; board: CrewBoard; who: (id: string) => string; mateOf?: (id: string) => MateView | undefined; onMate?(id: string): void; holds: Holds; stale: boolean; now: number }) {
  const waiting = board.queue.filter((q) => q.stage === sel.stage)
  return (
    <div className="crew-stage">
      <div className="crew-stage-head">
        <b>{sel.stage}</b>
        <span className="dim">{t('role {role}', { role: sel.role })}</span>
        {sel.held && <span className="crew-chip-limit">{t('Held')}</span>}
        <span className="dim crew-stage-count">{stageBusy(sel)}</span>
        {holds.on && (
          <button
            type="button"
            className="btn"
            disabled={holds.holding.has(sel.stage) || stale}
            title={sel.held ? t('Hand out queued runs again') : t('Stop handing out runs; claims already held carry on')}
            onClick={() => holds.hold(sel.stage, !sel.held)}
          >
            {sel.held ? t('Release') : t('Hold')}
          </button>
        )}
      </div>
      {holds.failed.has(sel.stage) && <p className="crew-error" role="alert">{t('Could not change the hold. Try again.')}</p>}
      <ul className="crew-mates">
        {sel.mates.length === 0 && <li className="dim">{t('No mate works this stage.')}</li>}
        {sel.mates.map((m) => {
          const view = mateOf?.(m.mate_id)
          const runs = stageMateRuns(sel, m, board.leases)
          return (
            <li key={m.mate_id}>
              {view && <Tile mate={view} />}
              {onMate ? (
                <button type="button" className="link crew-mate-pick" onClick={() => onMate(m.mate_id)}>
                  {who(m.mate_id) === m.mate_id ? m.label : who(m.mate_id)}
                </button>
              ) : (
                <b>{who(m.mate_id) === m.mate_id ? m.label : who(m.mate_id)}</b>
              )}
              <span className="dim">{m.lanes ? t('busy · {busy} of {open} lanes', { busy: m.lanes.busy, open: m.lanes.open }) : m.busy ? t('busy') : t('idle')}</span>
              {runs.length > 0 && <span className="dim mono crew-mate-run">{runs.join(', ')}</span>}
            </li>
          )
        })}
      </ul>
      {waiting.length > 0 && (
        <>
          <h4 className="crew-queue-head">{t('Queue · priority order')}</h4>
          <ol className="crew-queue">
            {waiting.map((q, i) => (
              <li key={`${q.run}:${q.enqueued_at}`}>
                <span className="crew-queue-n dim">{i + 1}</span>
                <span className="crew-queue-row">
                  <span className={`crew-tag ${q.kind}`}>{q.kind === 'rework' ? t('Rework') : q.kind === 'needs' ? t('Needs') : t('New')}</span>
                  <b className="mono">{q.run}</b>
                  <span className="crew-queue-task" title={q.task}>{q.task}</span>
                </span>
                <span className="crew-queue-why dim">{queueWhy(q, who, now)}</span>
              </li>
            ))}
          </ol>
        </>
      )}
    </div>
  )
}

/** Each lane's pulse speed, varied a little so the dots don't march in step (H7). */
const pace = (i: number) => `${(1.7 + ((i * 0.37) % 1.3)).toFixed(1)}s`

/** The Captain's model, from `GET /v1/router`: its pick, else what Auto picks now. */
function useCaptainModel(bridge?: Bridge): string | null {
  const [name, setName] = useState<string | null>(null)
  useEffect(() => {
    if (!bridge) return
    let live = true
    bridge.api<RouterView>('GET', '/v1/router').then(
      (v) => {
        const p = v?.pick ?? v?.auto
        if (!live || !p?.agent) return
        const id = p.agent === 'claude' ? p.model : p.model ? `${p.agent}/${p.model}` : p.agent
        setName(id ? (railModel({ model: id })?.name ?? null) : null)
      },
      () => {},
    )
    return () => void (live = false)
  }, [bridge])
  return name
}

/** The width an element gets, kept current; `fallback` until it is measured (and where nothing measures, as in tests). */
export function useWidth<T extends HTMLElement>(fallback: number): [React.RefObject<T | null>, number] {
  const ref = useRef<T>(null)
  const [width, setWidth] = useState(fallback)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(([e]) => e && e.contentRect.width > 0 && setWidth(e.contentRect.width))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  return [ref, width]
}

/** `useWidth` with the height too, for a graph that scales to fit its box. */
export function useBox<T extends HTMLElement>(fallback: number): [React.RefObject<T | null>, number, number] {
  const ref = useRef<T>(null)
  const [size, setSize] = useState({ w: fallback, h: 0 })
  useLayoutEffect(() => {
    const el = ref.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(([e]) => e && e.contentRect.width > 0 && setSize({ w: e.contentRect.width, h: e.contentRect.height }))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  return [ref, size.w, size.h]
}

/** The mates graph's key: what each line carries. H7 writes it capitalised in the head, C1 under the drawer's graph. */
export function FlowLegend({ caps = false, extra }: { caps?: boolean; extra?: ReactNode }) {
  const word = (k: EdgeKind) => (!caps ? edgeWord(k) : k === 'route' ? t('Route') : k === 'handoff' ? t('Handoff') : k === 'result' ? t('Result') : k === 'bounce' ? t('Bounce') : t('Asks you'))
  return (
    <p className={`crew-key crew-flow-key${caps ? ' caps' : ''}`}>
      {EDGE_KINDS.map((k) => (
        <span key={k}>
          <i className={`line ${k}`} aria-hidden />
          {word(k)}
        </span>
      ))}
      {extra}
    </p>
  )
}

/** How wide `text` sets in `font` (CSS, so the app's fonts), for laying cards out so nothing is cut; a close guess where nothing lays out (tests). */
let ruler: HTMLSpanElement | null = null
function textWidth(text: string, font: string, guess: number): number {
  if (typeof document === 'undefined' || !document.body) return text.length * guess
  if (!ruler) {
    ruler = document.createElement('span')
    ruler.setAttribute('aria-hidden', 'true')
    Object.assign(ruler.style, { position: 'absolute', left: '-9999px', top: '0', visibility: 'hidden', whiteSpace: 'pre' })
    document.body.appendChild(ruler)
  }
  const root = getComputedStyle(document.documentElement)
  ruler.style.font = font.replace('var(--font)', root.getPropertyValue('--font').trim() || 'sans-serif').replace('var(--mono)', root.getPropertyValue('--mono').trim() || 'monospace')
  ruler.textContent = text
  const w = ruler.getBoundingClientRect().width
  return w > 0 ? Math.ceil(w) : text.length * guess
}

/**
 * The crew as a flow of mates (H7, C1, C2): the Captain on the left with a
 * lane per run it routed to a mate or got back from one, You and Done in
 * the middle, the mates in a column on the right, each with its colour bar,
 * stage and runs; handoffs and bounces between mates go round the right.
 * Dots run along the lanes something moved on lately, the way the work
 * went; reduced motion stops them. Laid out at the width it gets, so its
 * text keeps its size; narrow, it is C1's column.
 */
export function MatesGraph({
  bridge,
  board,
  flows,
  asking,
  who,
  mateOf,
  stale = false,
  width: fallback,
  fitBox = false,
  mate,
  run,
  hops = [],
  onMate,
}: {
  bridge?: Bridge
  board: CrewBoard
  flows: CrewFlow[]
  asking: string[]
  who: (id: string) => string
  mateOf?: (id: string) => MateView | undefined
  stale?: boolean
  /** The width to lay out at until the graph's box is measured. */
  width: number
  /** Scale the graph down (to `FIT_MIN`) so it shows whole in its box, whose height it measures: the box is the flex space the parent gives it (#1024). */
  fitBox?: boolean
  /** The mate picked, ringed. */
  mate?: string | null
  /** The selected run: its lanes are drawn as its path (C2). */
  run?: string | null
  /** The mates the selected run went through, in order: the lanes between them are on its path too. */
  hops?: string[]
  onMate?(id: string): void
}) {
  const [box, width, height] = useBox<HTMLDivElement>(fallback)
  const model = useCaptainModel(bridge)
  const now = Date.now()
  const mates = crewMates(board, asking)
  const done = !!board.today || board.stages.some((s) => (s.to ?? []).some((e) => e.stage === END))
  const lanes = crewLanes(board, flows, mates, asking, now, done)
  const moves = crewMoves(board, flows, now)
  const runs = new Set(board.stages.flatMap((s) => stageRuns(s, board.queue, board.leases).map((d) => d.run))).size
  const waiting = mates.filter((m) => m.state === 'asking').length
  const byId = new Map(mates.map((m) => [m.id, m]))
  const name = (id: string) => (id === CAPTAIN ? t('Captain') : id === YOU ? t('You') : id === END ? t('Done') : who(id))
  const capSub = (wide: boolean) => (!wide && board.today ? t('routed {n} · returned {m}', { n: board.today.routed, m: board.today.returned }) : model ? t('{model} · routing', { model }) : t('routing'))
  const subOf = (id: string) => {
    if (id === CAPTAIN) return ''
    if (id === YOU) return waiting > 0 ? t('asks · {n} waiting', { n: waiting }) : t('nothing waiting')
    if (id === END) return board.today ? t('merged today · {n}', { n: board.today.merged }) : ''
    const m = byId.get(id)!
    return m.runs.length ? `${m.stage} · ${m.runs.join(', ')}` : `${m.stage} · ${t('idle')}`
  }
  // A card's width with its text whole: padding, bar, gaps and dot round the longer of its name and sub.
  const fit = (id: string, wide: boolean) => {
    const sub = id === CAPTAIN ? capSub(wide) : subOf(id)
    const text = Math.max(textWidth(name(id), wide ? '500 13px var(--font)' : '500 12px var(--font)', 7.4), textWidth(sub, wide ? '400 11px var(--mono)' : '400 10px var(--mono)', wide ? 6.7 : 6.1))
    return text + (wide ? 52 : 43) + 2
  }
  const layout = (w: number, compact = false) => layoutFlow(mates, lanes, w, { moves: moves.handoffs + moves.bounces > 0, fit, compact })
  const size = { w: width, h: height }
  const fits = (g: FlowLayout, scale: number) => g.width * scale <= width && g.height * scale <= height
  let g = layout(width)
  let scale = 1
  if (fitBox && height > 0) {
    const scaleOf = (g: FlowLayout) => fitScale(size, { w: g.width, h: g.height })
    scale = scaleOf(g)
    if (scale < 1 && !g.wide) {
      const wider = layout(width / scale)
      const next = scaleOf(wider)
      if (wider.wide && fits(wider, next)) {
        g = wider
        scale = next
      }
    }
    if (scale < 1) {
      // Prefer tighter rows when they give the text more room.
      const compact = layout(width, true)
      const next = scaleOf(compact)
      if (next > scale || !fits(g, scale)) {
        g = compact
        scale = next
      }
    }
  }
  // C2: the run's own lanes, and those between the mates it went through one after another (from the Captain to the first).
  const legs = new Set(run ? [CAPTAIN, ...hops].flatMap((m, i, all) => (i && all[i - 1] !== m ? [`${all[i - 1]}>${m}`] : [])) : [])
  const onPath = (l: FlowLine) => !!run && (l.run === run || legs.has(`${l.from}>${l.to}`))
  const card = (n: FlowNode) => {
    const at = { left: n.x, top: n.y, width: n.w, height: n.h }
    if (n.kind === 'captain') {
      const sub = capSub(true)
      const today = board.today
      return (
        <div key={n.id} className="crew-fn captain" style={at} aria-label={`${t('Captain')}: ${sub}${today ? `, ${t('routed {n} · returned {m}', { n: today.routed, m: today.returned })}` : ''}`}>
          <p className="crew-fn-head">
            <i className="crew-fn-bar" aria-hidden />
            <span className="crew-fn-txt">
              <b>{t('Captain')}</b>
              <span className="crew-fn-sub">{capSub(g.wide)}</span>
            </span>
            <i className="crew-fn-dot" aria-hidden />
          </p>
          {g.wide && today && (
            <>
              <i className="crew-fn-rule" aria-hidden />
              <p className="crew-fn-row">
                <span className="dim">{t('Routed')}</span>
                <span className="mono route">{tn(today.routed, '{n} run', '{n} runs')}</span>
              </p>
              <p className="crew-fn-row">
                <span className="dim">{t('Returned')}</span>
                <span className="mono result">{tn(today.returned, '{n} result', '{n} results')}</span>
              </p>
            </>
          )}
        </div>
      )
    }
    const m = byId.get(n.id)
    const sub = subOf(n.id)
    const state = n.kind === 'you' ? (waiting > 0 ? 'asking' : 'idle') : n.kind === 'done' ? 'busy' : m!.state
    const view = m ? mateOf?.(m.id) : undefined
    const style = { ...at, ...(view ? { '--t': tintVar(view.slot) } : {}) } as React.CSSProperties
    const inner = (
      <>
        <i className="crew-fn-bar" aria-hidden />
        <span className="crew-fn-txt">
          <b>{name(n.id)}</b>
          {sub && (
            <span className="crew-fn-sub" title={sub}>
              {sub}
            </span>
          )}
        </span>
        <i className={`crew-fn-dot ${state}`} aria-hidden />
      </>
    )
    return m ? (
      <button key={n.id} type="button" className={`crew-fn mate${mate === n.id ? ' on' : ''}`} style={style} aria-pressed={mate === n.id} aria-label={`${name(n.id)}: ${sub}`} onClick={() => onMate?.(n.id)}>
        {inner}
      </button>
    ) : (
      <div key={n.id} className={`crew-fn ${n.kind}`} style={style} aria-label={`${name(n.id)}: ${sub}`}>
        {inner}
      </div>
    )
  }
  return (
    <div className={`crew-flow${g.wide ? ' wide' : ''}${stale ? ' stale' : ''}${fitBox ? ' fit' : ''}`} ref={box} role="group" aria-label={t('Crew graph')} data-scale={scale.toFixed(2)}>
      <div className={`crew-flow-fit${scale < 1 ? ' scaled' : ''}`} style={scale < 1 ? { width: g.width * scale, height: g.height * scale } : undefined}>
      <div className="crew-flow-canvas" style={scale < 1 ? { height: g.height, width: g.width, transform: `scale(${scale})`, transformOrigin: '0 0' } : { height: g.height }}>
        <svg className="crew-flow-lines" width={g.width} height={g.height} aria-hidden>
          {g.lines.map((l, i) => (
            <g key={l.key} className={`crew-lane ${l.kind}`}>
              <path d={l.d} className="halo" />
              <path d={l.d} className="wire">
                <title>{`${edgeWord(l.kind)}: ${name(l.from)} → ${name(l.to)}${l.run ? ` · ${runTag(board, l.run)}` : ''}`}</title>
              </path>
              {l.live && <path d={l.d} className={`crew-dots${l.rev ? ' rev' : ''}`} style={{ animationDuration: pace(i) }} />}
            </g>
          ))}
          {g.lines.filter(onPath).map((l) => <path key={`path:${l.key}`} d={l.d} className="crew-path" />)}
          {g.ties.map((k, i) => (
            <g key={i} className="crew-tie">
              <rect x={k.x} y={k.y} width={k.w} height={k.h} rx={4} />
              {k.along ? (
                <path d={`M${k.x + 2.5},${k.y + k.h / 2 - 4}v8M${k.x + 5.5},${k.y + k.h / 2 - 4}v8`} />
              ) : (
                <path d={`M${k.x + k.w / 2 - 4},${k.y + 2.5}h8M${k.x + k.w / 2 - 4},${k.y + 5.5}h8`} />
              )}
            </g>
          ))}
          {g.ports.map((p, i) => (
            <circle key={i} cx={p.x} cy={p.y} r={p.captain ? 1.6 : 2} className={`crew-port${p.captain ? ' captain' : ''}`} />
          ))}
        </svg>
        {g.nodes.map(card)}
        {runs > 0 && (
          <span className="crew-pill route" style={{ left: g.runs.x, top: g.runs.y }}>
            ↑ {tn(runs, '{n} run', '{n} runs')}
          </span>
        )}
        {g.moves && (
          <span className="crew-pill handoff" style={{ left: g.moves.x, top: g.moves.y }}>
            {[t('handoffs {n}', { n: moves.handoffs }), ...(moves.bounces ? [t('bounce {n}', { n: moves.bounces })] : [])].join(' · ')}
          </span>
        )}
      </div>
      </div>
    </div>
  )
}

/** C1: the drawer's mates graph at its size; a mate picked opens its stage's card (mates, Hold, queue) below. */
function DrawerFlow({ bridge, board, flows, asking, who, mateOf, stale, onHold, foot }: { bridge: Bridge; board: CrewBoard; flows: CrewFlow[]; asking: string[]; who: (id: string) => string; mateOf: (id: string) => MateView | undefined; stale: boolean; onHold(stage: string, held: boolean): Promise<void>; foot?: ReactNode }) {
  const [picked, setPicked] = useState<string | null>(null)
  const holds = useHolds(onHold)
  const now = useNow([])
  const sel = picked ? board.stages.find((s) => s.mates.some((m) => m.mate_id === picked)) : undefined
  return (
    <div className="crew-graph">
      <MatesGraph bridge={bridge} board={board} flows={flows} asking={asking} who={who} mateOf={mateOf} stale={stale} width={376} mate={sel ? picked : null} onMate={(id) => setPicked(picked === id ? null : id)} />
      <FlowLegend />
      {sel ? <StageCard sel={sel} board={board} who={who} mateOf={mateOf} holds={holds} stale={stale} now={now} /> : (foot ?? <p className="dim crew-empty">{t('Click a mate for its stage and queue.')}</p>)}
    </div>
  )
}

/** ttyld writes names in backticks; the card sets them in code, as the frame does. */
export function codeSpans(text: string): ReactNode[] {
  return text.split(/`([^`]+)`/).map((part, i) => (i % 2 ? <code key={i}>{part}</code> : part))
}

/** One scored item: its score over a bar, the line, and why it matters (or why it was held). */
function FeedRow({ item, who, tag }: { item: FeedItem; who: (id: string) => string; tag: (run: string) => string }) {
  const name = item.mate_id ? item.mate_name || who(item.mate_id) : ''
  return (
    <li className={`crew-feed-item${item.delivered ? ' sent' : ''}`}>
      <span className="crew-score" title={t('Relevance to this mate, 0 to 1')}>
        <span className="mono">{scoreText(item.score)}</span>
        <i aria-hidden="true">
          <i style={{ width: `${Math.round(Math.max(0, Math.min(1, item.score)) * 100)}%` }} />
        </i>
      </span>
      <span className="crew-feed-text">
        <span>
          {item.held && <><span className={`crew-tag ${item.held}`}>{heldWord(item.held)}</span>{' '}</>}
          {/* A reply reads as said: `review: "…"`. */}
          {name && `${name}${item.kind === 'reply' ? ':' : ''} `}
          {codeSpans(item.detail)}
          {item.run && <>{' '}<span className="crew-run-tag">{tag(item.run)}</span></>}
          {!!item.folded && <span className="dim"> {t('(+{n} folded)', { n: item.folded })}</span>}
        </span>
        <span className="dim">
          {t('why: {reason}', { reason: reasonLine(item, tag) })}
          {item.delivered && <span className="crew-feed-sent"> · {t('delivered')}</span>}
        </span>
      </span>
    </li>
  )
}

/**
 * C5, the Feed for one mate: urgent items (0.9 and up) reach it as its next
 * message, the digest goes out with its next turn, the rest is held with the
 * reason, for the mate's `feed` tool. Narrowed to one of its runs.
 */
export function Feed({
  bridge,
  workspace,
  events,
  roster,
  own,
  who,
  handle,
  avatar = () => null,
  tag = (r) => r,
}: {
  bridge: Bridge
  workspace: number
  events: CrewEvent[]
  roster: string[]
  own?: string
  who: (id: string) => string
  handle: (id: string) => string
  avatar?: (id: string) => ReactNode
  tag?: (run: string) => string
}) {
  const [mate, setMate] = useState(() => (own && roster.includes(own) ? own : (roster[0] ?? own ?? '')))
  const [run, setRun] = useState<string | null>(null)
  const [held, setHeld] = useState(false)
  const { feed, error, retry } = useCrewFeed(bridge, workspace, mate || null, run, held)
  // A lane is one of the mate's runs (the claims it holds, #585).
  const lanes = mateRuns(events, mate)
  if (run && !lanes.includes(run)) lanes.unshift(run)
  const name = mate ? handle(mate) : ''
  const pick = (id: string) => (setMate(id), setRun(null), setHeld(false))
  return (
    <div className={`crew-feed${error && feed ? ' stale' : ''}`}>
      {error && <Unreachable at={null} retry={retry} />}
      <div className="crew-filters crew-feed-head">
        <ChipSelect
          label={t('Whose feed')}
          value={mate}
          onChange={pick}
          plain
          options={roster.map((id) => ({ value: id, label: <>{avatar(id)}<span>{who(id)}</span></>, text: who(id) }))}
          chip={
            <>
              {mate && avatar(mate)}
              <b>{name}</b>
              <span className="dim">{tn(lanes.length, '{n} lane', '{n} lanes')}</span>
            </>
          }
        />
        <div className="crew-pills" role="group" aria-label={t('Filter by lane')}>
          <button type="button" className={run === null ? 'on' : ''} aria-pressed={run === null} onClick={() => setRun(null)}>
            {t('All lanes')}
          </button>
          {lanes.map((r) => (
            <button key={r} type="button" className={run === r ? 'on' : ''} aria-pressed={run === r} onClick={() => setRun(r)}>
              {tag(r)}
            </button>
          ))}
        </div>
      </div>
      {!feed ? (
        !error && <p className="dim crew-empty">{t('Loading…')}</p>
      ) : (
        <>
          <section className="crew-feed-part urgent">
            <h4>
              <span>{t('Urgent · now')}</span>
              {/* The threshold reads as set (0.9); scores keep two places (0.94). */}
              <span>{t('{n} and up', { n: String(Number(scoreText(feed.urgent_from))) })}</span>
            </h4>
            {feed.urgent.length === 0 ? (
              <p className="dim crew-empty">{t('Nothing urgent.')}</p>
            ) : (
              <ol className="crew-feed-list">
                {feed.urgent.map((i) => (
                  <FeedRow key={i.seq} item={i} who={handle} tag={tag} />
                ))}
              </ol>
            )}
          </section>
          <section className="crew-feed-part">
            <h4>
              <span>{t('Digest · next turn')}</span>
              <span>{t('{used} of {of} slots', { used: feed.digest.used, of: feed.digest.of })}</span>
            </h4>
            {feed.digest.items.length === 0 ? (
              <p className="dim crew-empty">{t('Nothing waits for its next turn.')}</p>
            ) : (
              <ol className="crew-feed-list">
                {feed.digest.items.map((i) => (
                  <FeedRow key={i.seq} item={i} who={handle} tag={tag} />
                ))}
              </ol>
            )}
          </section>
          {feed.held.total > 0 && (
            <section className="crew-card crew-held">
              <h4>
                <span>{t('Held · {n} more', { n: feed.held.total })}</span>
                <code>feed {name} --why</code>
              </h4>
              <ul>
                {feed.held.by_reason
                  .filter((c) => c.count > 0)
                  .map((c) => (
                    <li key={c.code}>
                      <span className="mono">{c.count}</span>{' '}
                      <span>{heldLabel(c, feed.digest.of)}</span>
                    </li>
                  ))}
              </ul>
              <button type="button" className="crew-held-more" aria-expanded={held} onClick={() => setHeld(!held)}>
                {held ? t('Hide what was held') : t('Show what was held')}
              </button>
              {held && feed.held.items.length > 0 && (
                <ol className="crew-feed-list">
                  {feed.held.items.map((i) => (
                    <FeedRow key={i.seq} item={i} who={handle} tag={tag} />
                  ))}
                </ol>
              )}
            </section>
          )}
          <p className="crew-feed-foot dim">
            {codeSpans(t('What {mate} sees: urgent lands as its next message, the digest after its cached prompt at the next turn. The rest waits for the `feed` tool.', { mate: name }))}
          </p>
        </>
      )}
    </div>
  )
}

/** C10, Crew off: what Crew is, and the switch. */
export function CrewOff({ bridge, workspace, on }: { bridge: Bridge; workspace: number; on(): void }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const turnOn = async () => {
    setBusy(true)
    setError(null)
    try {
      await bridge.api('PUT', `/v1/workspaces/${workspace}`, { crew: true })
      on()
    } catch (e) {
      setError(String((e as Error).message ?? e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="crew-off">
      <span className="crew-off-mark" aria-hidden>
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <path d="M6 3v6M6 15v6M6 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM18 6a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM9 12h3c3 0 3-3 3-3" />
        </svg>
      </span>
      <b>{t('Crew is off for this project')}</b>
      <p className="dim">{t('Mates hand work to each other by name. Turn Crew on to give them a shared map with stages and queues.')}</p>
      <div className="crew-off-actions">
        <button type="button" className="crew-btn pri" disabled={busy} onClick={() => void turnOn()}>
          {t('Turn on Crew')}
        </button>
        <button type="button" className="crew-btn" onClick={() => void bridge.showManage('workspaces', workspace, undefined, 'crew').catch(() => {})}>
          {t('What changes')}
        </button>
      </div>
      {error && <p className="set-error">{error}</p>}
    </div>
  )
}

/** C10, ttyld out of reach: the views keep their last answer, greyed, and polling goes on. */
export function Unreachable({ at, retry }: { at: number | null; retry(): void }) {
  const again = t('Trying again every {n} seconds.', { n: POLL_SECONDS })
  return (
    <div className="crew-card crew-state crew-down" role="alert">
      <i className="crew-state-dot" aria-hidden />
      <span className="crew-down-text">
        <b>{t("Can't reach ttyld")}</b>
        <span className="dim">{at === null ? again : `${t('Showing the crew as of {time}.', { time: when(at) })} ${again}`}</span>
      </span>
      <button type="button" className="crew-btn sm" onClick={retry}>
        {t('Retry')}
      </button>
    </div>
  )
}

/** C10, map problems: ttyld's warnings on top; the graph marks the stage or edge at fault. */
function Problems({ problems, fix }: { problems: MapProblem[]; fix(): void }) {
  return (
    <div className="crew-card crew-state crew-problems" role="status">
      <b>{tn(problems.length, 'The crew map has {n} problem', 'The crew map has {n} problems')}</b>
      <ul>
        {problems.map((p, i) => (
          <li key={i}>
            <i className="crew-state-dot" aria-hidden />
            <span>{codeSpans(p.text)}</span>
          </li>
        ))}
      </ul>
      <p className="dim">{t('Runs keep moving on the last map that worked.')}</p>
      <button type="button" className="crew-btn sm" onClick={fix}>
        {t('Fix in workspace settings')}
      </button>
    </div>
  )
}

/** C10, no runs yet: the idle map stands, and this says how work starts. */
function NoRuns({ chat }: { chat(): void }) {
  return (
    <div className="crew-card crew-state crew-none">
      <b>{t('No runs yet')}</b>
      <p className="dim">{t('Give the Captain a task, or tag an issue for triage. It starts at the top.')}</p>
      <button type="button" className="crew-btn sm" onClick={chat}>
        {t('Open the Captain chat')}
      </button>
    </div>
  )
}

/** No run has touched the crew: nothing busy, nothing queued, no run in the log. */
const noRuns = (board: CrewBoard, events: CrewEvent[]) =>
  board.queue.length === 0 && board.stages.every((s) => s.mates.every((m) => !m.busy)) && !events.some((e) => e.run)

export function CrewTab({ bridge, state, workspace, mate, on, view, onView }: { bridge: Bridge; state: DaemonState; workspace: number; mate?: string; on?: boolean; view?: CrewView; onView?(v: CrewView): void }) {
  // Turning Crew on, here or in Settings (`on`, the workspace list's word), starts the polls again.
  const [gen, setGen] = useState(0)
  const [own, setOwn] = useState<CrewView>('graph')
  return <CrewViews key={`${gen}:${on}`} bridge={bridge} state={state} workspace={workspace} mate={mate} view={view ?? own} setView={onView ?? setOwn} reload={() => setGen((g) => g + 1)} />
}

function CrewViews({ bridge, state, workspace, mate, view, setView, reload }: { bridge: Bridge; state: DaemonState; workspace: number; mate?: string; view: CrewView; setView(v: CrewView): void; reload(): void }) {
  const { events, crew, error, retry: retryEvents } = useCrewEvents(bridge, workspace)
  // Every view reads the board: the graph and lanes draw it, the Stream and Feed read run tags (`#613`) from it.
  const { board, error: boardError, at, retry: retryBoard, refresh } = useCrewBoard(bridge, workspace)
  // Back on the graph or lanes, read the board at once rather than at the next poll.
  useEffect(() => {
    if (view === 'graph' || view === 'lanes') retryBoard()
  }, [view])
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
  // A mate's bare name, as the `feed` tool line reads (`feed eng --why`).
  const handle = (id: string) => mates.get(id)?.name || who(id)
  // A mate's tile, as the frames show it beside its name.
  const avatar = (id: string) => mateAvatar(mates.get(id))
  const hold = async (stage: string, held: boolean) => {
    await bridge.api('POST', `/v1/crew/stages/${encodeURIComponent(stage)}/hold?workspace=${workspace}`, { held })
    await refresh()
  }
  const crewMap = () => void bridge.showManage('workspaces', workspace, undefined, 'crew').catch(() => {})
  // What moved along the graph's lines, and the mates waiting on you.
  const flows = board?.crew ? crewFlows(events, board) : []
  const asking = (state.approvals ?? []).map((a) => a.mate_id)
  const home = hint('drawer-home')
  const retry = () => (retryEvents(), retryBoard())
  const down = view === 'graph' ? boardError : error
  const problems = view === 'graph' ? mapProblems(board) : []
  const toHome = () => void (view === 'graph' || view === 'lanes' ? bridge.showCrew(null, view) : bridge.showCrew()).catch(() => {})
  // With the keyboard in the drawer, ⌥1–4 switch its views and Mod+P opens this view on the home (H9).
  const onKeyDown = (e: React.KeyboardEvent) => {
    if ((e.target as HTMLElement).closest('input, textarea, select, [contenteditable="true"]')) return
    const i = keyIndex(e.nativeEvent, 'drawer-view')
    if (i >= 0) setView(CREW_VIEWS[i]!)
    else if (matches(e.nativeEvent, 'drawer-home')) toHome()
    else return
    e.preventDefault()
    e.stopPropagation()
  }
  return (
    <div className="side-crew" onKeyDown={onKeyDown}>
      <div className="crew-head">
        <div className="crew-seg" role="tablist" aria-label={t('Crew views')}>
          {CREW_VIEWS.map((v) => (
            <button key={v} role="tab" aria-selected={v === view} className={v === view ? 'on' : ''} title={hint('drawer-view', CREW_VIEWS.indexOf(v))} onClick={() => setView(v)}>
              {viewName(v)}
            </button>
          ))}
        </div>
        {home && (
          <kbd className="crew-home-key" aria-hidden>
            {home}
          </kbd>
        )}
        <button
          type="button"
          className="crew-expand"
          aria-label={home ? t('Open on the project home, {key}', { key: home }) : t('Open on the project home')}
          title={t('Open on the project home')}
          onClick={toHome}
        >
          <svg aria-hidden width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
            <path d="M14 4h6v6M10 20H4v-6M20 4l-7 7M4 20l7-7" />
          </svg>
        </button>
      </div>
      {crew === false ? (
        <CrewOff bridge={bridge} workspace={workspace} on={reload} />
      ) : crew === null ? (
        error && <Unreachable at={null} retry={retry} />
      ) : (
        <>
          {view !== 'feed' && down && <Unreachable at={view === 'graph' ? at : null} retry={retry} />}
          {view === 'graph' && board?.crew && (
            <>
              {problems.length > 0 && <Problems problems={problems} fix={crewMap} />}
              {graphMode() === 'mates' ? (
                <DrawerFlow bridge={bridge} board={board} flows={flows} asking={asking} who={handle} mateOf={(id) => mates.get(id)} stale={down} onHold={hold} foot={!down && noRuns(board, events) ? <NoRuns chat={() => bridge.showRouter()} /> : undefined} />
              ) : (
                <Graph board={board} who={who} mateOf={(id) => mates.get(id)} problems={problems} stale={down} idle={!down && noRuns(board, events)} onHold={hold} flows={flows} asking={asking} foot={!down && noRuns(board, events) ? <NoRuns chat={() => bridge.showRouter()} /> : undefined} />
              )}
            </>
          )}
          {view === 'lanes' && <Lanes events={events} mates={roster} idle={idle} who={handle} mateOf={(id) => mates.get(id)} board={board} openMates={(ids) => ids.forEach((id) => void bridge.openBox(id).catch(() => {}))} narrow />}
          {view === 'stream' && <Stream events={events} who={handle} live={!down} roster={roster} mateOf={(id) => mates.get(id)} tag={(r) => runTag(board, r)} />}
          {view === 'feed' && <Feed key={workspace} bridge={bridge} workspace={workspace} events={events} roster={roster} own={mate} who={who} handle={handle} avatar={avatar} tag={(r) => runTag(board, r)} />}
        </>
      )}
    </div>
  )
}
