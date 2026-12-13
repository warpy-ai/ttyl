// The Router only rail (docs/CREW-ROUTER-DESIGN.md, R2; brief open decision
// 6): with Chat with set to Router only, the router's chat is the only chat
// and the mates shrink to this 280px rail. Top to bottom:
// - Talking now: who the router is talking to this second;
// - each mate with its model and state;
// - how many runs are busy and queued at each stage.
// Space (or a click) on a mate's row peeks into its box over the chat. The
// header's arrow opens Crew's full view (C2).

import { useEffect, useState } from 'react'
import type { Bridge } from '../lib/bridge.ts'
import { stageCounts, useCrewBoard, type CrewBoard } from '../lib/crew.ts'
import { modelLabel } from '../lib/agents.ts'
import { useRouterChat, type RouterChatLine } from '../lib/routerChat.ts'
import { LIVE_MS } from '../lib/talks.ts'
import { label } from '../lib/store.ts'
import type { MateView } from '../lib/types.ts'
import { t, tn } from '../lib/i18n/index.ts'
import { RouterMark, TalkIcon } from './TalkIcon.tsx'
import { Tile } from './Tile.tsx'

export const RAIL_W = 280

/** A row of Talking now: the router handing a run to a mate, or a mate answering it. */
export interface TalkingNow {
  id: string
  kind: 'delegate' | 'answer'
  mate?: string
  /** The mate's name as the line gave it, for one the roster no longer has. */
  who: string
  what: string
  at: number
}

const runTag = (run?: string) => (run ?? '').replace(/^r_/, '').slice(0, 8)

/**
 * Who the router is talking to now, newest first: a delegation that changed
 * state within LIVE_MS and hasn't ended, and an answer the router passed on
 * within LIVE_MS. ttyld keeps no "talking" state of its own yet, so this
 * reads the router chat the way talk chips read talks (lib/talks.ts).
 */
export function talkingNow(lines: RouterChatLine[], mates: MateView[], now: number): TalkingNow[] {
  const byId = new Map(mates.map((m) => [m.id, m]))
  const out: TalkingNow[] = []
  for (const l of lines) {
    const at = l.since ?? l.created_at
    if (now - at > LIVE_MS) continue
    if (l.kind === 'task' && (l.state === 'ready' || l.state === 'running' || l.state === undefined) && l.mate_id) {
      const m = byId.get(l.mate_id)
      out.push({ id: l.id, kind: 'delegate', mate: l.mate_id, who: m ? m.name || label(m) : l.mate_id, what: t('Handing over {run}', { run: runTag(l.run) }), at })
    } else if (l.kind === 'answer') {
      out.push({ id: l.id, kind: 'answer', who: l.from_label ?? '', what: t('{mate} answered', { mate: l.from_label ?? '' }), at })
    }
  }
  return out.sort((a, b) => b.at - a.at)
}

/** "now" under 10 s, then "12s", "3m". */
export function ago(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000))
  if (s < 10) return t('now')
  return s < 60 ? t('{n}s', { n: s }) : t('{n}m', { n: Math.floor(s / 60) })
}

/** The stage and run a mate holds on the board, if any. */
function holding(board: CrewBoard | null, mateId: string): { stage: string; run: string | null } | null {
  for (const s of board?.stages ?? []) for (const m of s.mates) if (m.mate_id === mateId && m.busy) return { stage: s.stage, run: m.run }
  return null
}

/** The mate's state in a few words, and the signal its dot takes. */
export function mateState(m: MateView, held: { stage: string; run: string | null } | null): { words: string; signal: 'working' | 'ask' | 'error' | 'idle' } {
  if (m.status === 'ask' || m.status === 'stalled') return { words: m.status_note || t('Needs you'), signal: 'ask' }
  if (m.status === 'error' || m.status === 'unreachable') return { words: m.status_note || t('Stopped'), signal: 'error' }
  const run = held?.run ? t('{stage} · {run}', { stage: held.stage, run: runTag(held.run) }) : null
  if (m.status === 'running') return { words: m.status_note || run || t('Working'), signal: 'working' }
  return { words: run || m.status_note || t('Idle'), signal: held ? 'working' : 'idle' }
}

function useClock(ms: number) {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), ms)
    return () => clearInterval(id)
  }, [ms])
  return now
}

export function CrewRail({ bridge, workspace, mates, peek, onPeek }: { bridge: Bridge; workspace: number; mates: MateView[]; peek: string | null; onPeek(id: string | null): void }) {
  const { board } = useCrewBoard(bridge, workspace)
  const { lines } = useRouterChat(bridge, workspace)
  const now = useClock(5_000)
  const crew = mates.filter((m) => !m.parent && (m.workspace ?? 1) === workspace).sort((a, b) => a.number - b.number)
  const talking = talkingNow(lines ?? [], crew, now)
  const counts = stageCounts(board)
  const runs = new Set<string>()
  for (const c of counts.values()) for (const r of [...c.running, ...c.queued]) runs.add(r)
  const byId = new Map(crew.map((m) => [m.id, m]))

  return (
    <aside className="crew-rail" aria-label={t('Crew')}>
      <header className="crew-rail-head">
        <b>{t('Crew')}</b>
        <span className="dim">{t('{mates} · {runs}', { mates: tn(crew.length, '{n} mate', '{n} mates'), runs: tn(runs.size, '{n} run', '{n} runs') })}</span>
        <button type="button" className="crew-rail-full" title={t('Crew, full view')} aria-label={t('Crew, full view')} onClick={() => void bridge.showCrew()}>
          <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d="M7 1.5h3.5V5M10.5 1.5 6.5 5.5M5 10.5H1.5V7M1.5 10.5l4-4" />
          </svg>
        </button>
      </header>
      <section className="crew-rail-sec">
        <h3>{t('Talking now')}</h3>
        {talking.length === 0 ? (
          <p className="dim crew-rail-quiet">{t('The router is talking to nobody right now.')}</p>
        ) : (
          <ul className="crew-rail-talk">
            {talking.map((x) => {
              const m = x.mate ? byId.get(x.mate) : undefined
              return (
                <li key={x.id} title={x.kind === 'delegate' ? `${x.who} · ${x.what}` : x.what}>
                  <RouterMark size={14} />
                  <TalkIcon kind={x.kind} state="live" size={14} />
                  {m ? <Tile mate={m} emoji={false} /> : null}
                  {/* The tile names the mate; a mate the roster no longer has keeps its name in the words. */}
                  <span className="crew-rail-what">{x.kind === 'delegate' && !m ? `${x.who} · ${x.what}` : x.what}</span>
                  <span className="mono dim">{ago(now - x.at)}</span>
                </li>
              )
            })}
          </ul>
        )}
      </section>
      <section className="crew-rail-sec crew-rail-mates">
        <h3>{t('Mates')}</h3>
        <ul>
          {crew.map((m) => {
            const st = mateState(m, holding(board, m.id))
            const model = m.model ? modelLabel(m.model) : ''
            return (
              <li key={m.id}>
                <button
                  type="button"
                  className={`crew-rail-mate${peek === m.id ? ' on' : ''}`}
                  aria-pressed={peek === m.id}
                  title={t('Space to peek into {name}', { name: label(m) })}
                  onClick={() => onPeek(peek === m.id ? null : m.id)}
                  onKeyDown={(e) => {
                    // Space peeks (the button's own Space would fire on key up too).
                    if (e.key === ' ') {
                      e.preventDefault()
                      onPeek(peek === m.id ? null : m.id)
                    }
                  }}
                >
                  <Tile mate={m} emoji={false} />
                  <span className="crew-rail-who">
                    <span className="crew-rail-name">
                      <b>{m.name || label(m)}</b>
                      {model && <span className="dim"> · {model}</span>}
                    </span>
                    <span className="crew-rail-state dim">{st.words}</span>
                  </span>
                  {st.signal !== 'idle' && <i className={`crew-rail-dot ${st.signal}`} aria-hidden />}
                </button>
              </li>
            )
          })}
        </ul>
      </section>
      {board?.crew && board.stages.length > 0 && (
        <section className="crew-rail-sec crew-rail-stages">
          <h3>{t('Stages')}</h3>
          <ul>
            {board.stages.map((s) => {
              const c = counts.get(s.stage)
              const parts = [c?.running.length ? t('{n} busy', { n: c.running.length }) : '', c?.queued.length ? t('{n} queued', { n: c.queued.length }) : ''].filter(Boolean)
              return (
                <li key={s.stage}>
                  <span>{s.stage}</span>
                  <span className="mono dim">{parts.join(' · ') || '—'}</span>
                </li>
              )
            })}
          </ul>
        </section>
      )}
    </aside>
  )
}
