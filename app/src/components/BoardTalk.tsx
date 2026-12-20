// The Board's Talk view (H7, frame B3): who talks to whom. The Captain in
// the middle, the mates round it, a line for each way two of them talked in
// the window (thicker the more, dashed for reading, blue while live, amber
// for work sent back), a chip on each with its count. Beside it: who talks
// right now, the picked edge's list (a row opens its thread on the Board),
// and the window's talk by kind.

import { useMemo, useState, type ReactNode } from 'react'
import type { Bridge } from '../lib/bridge.ts'
import { useCrewBoard, useCrewEvents } from '../lib/crew.ts'
import { useWorkspaceTalks } from '../lib/board.ts'
import { layout, offsets, ROUTER, strokeOf, talkGraph, type CountKind, type KindFilter, type Line, type LineKind, type Said } from '../lib/talkgraph.ts'
import { useLiveTalks } from '../lib/talks.ts'
import type { DaemonState } from '../lib/store.ts'
import { t, tn, tx } from '../lib/i18n/index.ts'
import { hm } from './BoardChannels.tsx'
import { Unreachable } from './Crew.tsx'
import { holding } from './CrewRail.tsx'
import { RouterMark, TalkIcon, type TalkKind } from './TalkIcon.tsx'
import { Tile } from './Tile.tsx'
import './board.css'

type Window = '15m' | '1h' | 'today'
const W = 940
const H = 760

const since = (w: Window, now: number) => (w === '15m' ? now - 15 * 60_000 : w === '1h' ? now - 60 * 60_000 : new Date(now).setHours(0, 0, 0, 0))
const icon: Record<LineKind | CountKind, TalkKind> = { handoff: 'handoff', consult: 'consult', read_box: 'read_box', recall: 'recall', bounce: 'bounce', ask: 'ask' }
const kindWord = (k: CountKind) =>
  ({ handoff: t('handoff'), consult: t('consult'), read_box: t('read box'), recall: t('recall'), bounce: t('sent back'), ask: t('ask') })[k]
const windowWord = (w: Window) => (w === '15m' ? t('last 15 min') : w === '1h' ? t('last hour') : t('today'))

export function BoardTalk({ bridge, state, workspace, onOpen }: { bridge: Bridge; state: DaemonState; workspace: number; onOpen(run: string): void }) {
  const { board, error, at, retry } = useCrewBoard(bridge, workspace)
  const { events } = useCrewEvents(bridge, workspace)
  const talks = useWorkspaceTalks(bridge, workspace)
  const live = useLiveTalks(bridge, workspace)
  const [win, setWin] = useState<Window>('1h')
  const [kinds, setKinds] = useState<KindFilter>('all')
  const [edge, setEdge] = useState<string | null>(null)
  const now = Date.now()
  const graph = useMemo(() => (board ? talkGraph(board, events, talks, live, since(win, now), kinds) : null), [board, events, talks, live, win, kinds])
  const byId = new Map([...state.mates, ...state.helpers].map((m) => [m.id, m]))
  const name = (id: string) => (id === ROUTER ? t('Captain') : byId.get(id)?.name || id)
  const face = (id: string, size: number): ReactNode =>
    id === ROUTER ? <RouterMark size={size} /> : byId.get(id) ? <span className="bd-face" style={{ '--size': `${size}px` } as React.CSSProperties}><Tile mate={byId.get(id)!} n={workspace} emoji={false} /></span> : null
  if (!board || !graph) return <div className="bt">{error && <Unreachable at={at} retry={retry} />}</div>

  const at_ = layout(graph.parties, (id) => byId.get(id)?.number ?? 99)
  const off = offsets(graph.lines)
  const talking = live.filter((x) => x.ended_at === undefined)
  const liveIds = new Set(talking.flatMap((x) => [x.from_id, x.to_id]))
  // The picked edge: the one clicked, else a live one, else the busiest.
  const pairs = [...new Set(graph.lines.map((l) => `${l.a} ${l.b}`))]
  const pair = (edge && pairs.includes(edge) ? edge : null) ?? graph.lines.find((l) => l.live)?.id.split(' ').slice(0, 2).join(' ') ?? [...graph.lines].sort((a, b) => b.n - a.n)[0]?.id.split(' ').slice(0, 2).join(' ') ?? null
  const [pa, pb] = pair ? pair.split(' ') : []
  const onEdge = pair ? graph.said.filter((x) => [x.from, x.to].sort().join(' ') === pair) : []
  const top = Math.max(1, ...graph.byKind.map(([, n]) => n))
  const routedToday = events.filter((e) => e.kind === 'handoff' && !e.mate_id && e.at >= since('today', now)).length

  const sub = (id: string): string => {
    if (id === ROUTER) return tn(routedToday, '{n} ask today', '{n} asks today')
    const held = holding(board, id)
    if (held) {
      const lease = board.leases?.find((l) => l.mate_id === id && l.run === held.run)
      const age = lease?.claimed_at ? now - lease.claimed_at : 0
      return age > 60 * 60_000 ? t('{run} · stuck {h}h', { run: held.tag || held.run || held.stage, h: Math.round(age / 3_600_000) }) : t('{run} · working', { run: held.tag || held.run || held.stage })
    }
    const last = graph.said.find((x) => x.from === id)
    return last ? t('idle · {n} min', { n: Math.max(1, Math.round((now - last.at) / 60_000)) }) : t('idle')
  }
  const said = (x: Said): ReactNode => {
    const who = (id: string) => <b className="ink">{name(id)}</b>
    if (x.kind === 'consult') return tx('{who} asked {mate}: {text}', { who: who(x.from), mate: name(x.to), text: x.text })
    if (x.kind === 'read_box') return tx('{who} read {mate}’s box', { who: who(x.from), mate: name(x.to) })
    if (x.kind === 'bounce') return tx('{task} sent back to {mate}', { task: x.text, mate: who(x.to) })
    return tx('{task} handed to {mate}', { task: x.text, mate: who(x.to) })
  }
  const tag = (run: string | null | undefined) => (run ? (board.leases?.find((l) => l.run === run)?.run_tag ?? board.queue.find((q) => q.run === run)?.run_tag ?? run) : null)
  return (
    <div className="bt">
      <header className="bt-head">
        <b>{t('Who talks to whom')}</b>
        <span className="bd-seg" role="group" aria-label={t('Window')}>
          {(['15m', '1h', 'today'] as Window[]).map((w) => (
            <button key={w} type="button" className={win === w ? 'on' : ''} aria-pressed={win === w} onClick={() => setWin(w)}>
              {w === '15m' ? t('15 min') : w === '1h' ? t('1 hour') : t('Today')}
            </button>
          ))}
        </span>
        <span className="bd-seg" role="group" aria-label={t('Kinds of talk')}>
          {(['all', 'handoffs', 'questions', 'reading'] as KindFilter[]).map((k) => (
            <button key={k} type="button" className={kinds === k ? 'on' : ''} aria-pressed={kinds === k} onClick={() => setKinds(k)}>
              {k === 'all' ? t('All talk') : k === 'handoffs' ? t('Handoffs') : k === 'questions' ? t('Questions') : t('Reading')}
            </button>
          ))}
        </span>
      </header>
      <div className="bt-body">
        <div className="bt-graph-box">
          {graph.parties.length === 0 ? (
            <p className="dim bd-none">{t('Nobody talked in this window.')}</p>
          ) : (
            <div className="bt-graph">
              <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden>
                {graph.lines.map((l) => (
                  <Stroke key={l.id} l={l} from={at_.get(l.a)!} to={at_.get(l.b)!} off={off.get(l.id) ?? 0} />
                ))}
              </svg>
              {graph.lines.map((l) => {
                const a = at_.get(l.a)!
                const b = at_.get(l.b)!
                const o = off.get(l.id) ?? 0
                const [dx, dy] = normal(a, b, o)
                // Side by side lines' chips step along them too, so none hides another.
                const f = 0.5 + (o / 7) * 0.14
                const p = `${l.a} ${l.b}`
                return (
                  <button
                    key={l.id}
                    type="button"
                    className={`bt-chip ${l.kind}${l.live ? ' live' : ''}${p === pair ? ' on' : ''}`}
                    style={{ left: `${((a.x + (b.x - a.x) * f + dx) / W) * 100}%`, top: `${((a.y + (b.y - a.y) * f + dy) / H) * 100}%` }}
                    title={t('{a} and {b}', { a: name(l.a), b: name(l.b) })}
                    onClick={() => setEdge(p)}
                  >
                    <TalkIcon kind={icon[l.kind]} state={l.live ? 'live' : l.kind === 'bounce' ? 'waiting' : 'done'} size={12} />
                    <span className="mono">{l.n}</span>
                  </button>
                )
              })}
              {graph.parties.map((id) => {
                const p = at_.get(id)!
                return (
                  <div key={id} className={`bt-node${id === ROUTER ? ' captain' : ''}${liveIds.has(id) ? ' live' : ''}`} style={{ left: `${(p.x / W) * 100}%`, top: `${(p.y / H) * 100}%` }}>
                    <span className="bt-mark">{face(id, id === ROUTER ? 44 : 36)}</span>
                    <span className="bt-label">
                      <b>{name(id)}</b>
                      <span className="dim">{sub(id)}</span>
                    </span>
                  </div>
                )
              })}
            </div>
          )}
        </div>
        <aside className="bt-aside">
          <section>
            <h3>{t('Talking now')}</h3>
            {talking.length ? (
              <ol className="bt-now">
                {talking.map((x) => (
                  <li key={x.id}>
                    <button type="button" data-row onClick={() => x.run && onOpen(x.run)}>
                      <span className="bt-now-who">
                        {face(x.from_id, 16)}
                        <b>{name(x.from_id)}</b>
                        <TalkIcon kind={x.kind === 'handoff' ? 'handoff' : x.kind} state="live" size={12} />
                        {face(x.to_id, 16)}
                        <b>{name(x.to_id)}</b>
                        <span className="mono dim bd-small bd-at">{hm(x.started_at)}</span>
                      </span>
                      <span className="dim bt-now-text">{tag(x.run) ? t('“{text}” · {run}', { text: x.summary, run: tag(x.run)! }) : t('“{text}”', { text: x.summary })}</span>
                    </button>
                  </li>
                ))}
              </ol>
            ) : (
              <p className="dim bt-quiet">{t('Nobody is talking right now.')}</p>
            )}
          </section>
          {pair && (
            <section>
              <h3>{t('Edge · {a} ↔ {b}, {window}', { a: name(pa!), b: name(pb!), window: windowWord(win) })}</h3>
              <ol className="bt-edge">
                {onEdge.slice(0, 8).map((x) => (
                  <li key={x.id}>
                    <button type="button" data-row disabled={!x.run} onClick={() => x.run && onOpen(x.run)}>
                      <TalkIcon kind={icon[x.kind]} state={x.live ? 'live' : x.kind === 'bounce' ? 'waiting' : 'done'} size={12} />
                      <span className="bt-edge-text">{said(x)}</span>
                      <span className="mono dim bd-small">{hm(x.at)}</span>
                    </button>
                  </li>
                ))}
              </ol>
            </section>
          )}
          {graph.byKind.length > 0 && (
            <section>
              <h3>{t('{window}, by kind', { window: windowWord(win) })}</h3>
              <ol className="bt-kinds">
                {graph.byKind.map(([k, n]) => (
                  <li key={k}>
                    <TalkIcon kind={icon[k]} size={12} />
                    <span className="bt-kind">{kindWord(k)}</span>
                    <span className="bt-bar">
                      <i style={{ width: `${(n / top) * 90}%` }} />
                    </span>
                    <span className="mono dim bd-small bt-n">{n}</span>
                  </li>
                ))}
              </ol>
            </section>
          )}
          <p className="dim bt-foot">{t('Line width is how much two mates talked in the window. Dashed is reading, not talking. Blue is live, amber needs a look. Click an edge to open its thread on the Board.')}</p>
        </aside>
      </div>
    </div>
  )
}

/** The offset (dx, dy) of a line `off` to the side of a→b. */
function normal(a: { x: number; y: number }, b: { x: number; y: number }, off: number): [number, number] {
  const len = Math.hypot(b.x - a.x, b.y - a.y) || 1
  return [(-(b.y - a.y) / len) * off, ((b.x - a.x) / len) * off]
}

function Stroke({ l, from, to, off }: { l: Line; from: { x: number; y: number }; to: { x: number; y: number }; off: number }) {
  const [dx, dy] = normal(from, to, off)
  const p = { x1: from.x + dx, y1: from.y + dy, x2: to.x + dx, y2: to.y + dy }
  const width = l.live ? 3.5 : l.kind === 'bounce' ? 1.5 : strokeOf(l.n)
  return (
    <>
      {l.live && <line {...p} className="bt-glow" strokeWidth={10} strokeLinecap="round" />}
      <line {...p} className={`bt-line ${l.kind}${l.live ? ' live' : ''}`} strokeWidth={width} strokeLinecap="round" strokeDasharray={l.kind === 'read_box' ? '4 5' : undefined} />
    </>
  )
}

