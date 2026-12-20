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
import { railModel } from '../lib/agents.ts'
import { runTagOf } from '../lib/routerChat.ts'
import { shortLabel, talkingNow, useLiveTalks } from '../lib/talks.ts'
import { label } from '../lib/store.ts'
import type { LiveTalk, MateView } from '../lib/types.ts'
import { t, tn } from '../lib/i18n/index.ts'
import { RouterMark, TalkIcon, talkArrow } from './TalkIcon.tsx'
import { Tile } from './Tile.tsx'

export const RAIL_W = 280

/** A row of Talking now: one talk ttyld has open (#874), as the rail words it. */
export interface TalkingRow {
  id: string
  kind: 'delegate' | 'consult' | 'read_box'
  /** The mate the talk is with (its tile). */
  mate?: string
  /** True when the router started it; else the row names who did. */
  router: boolean
  words: string
  at: number
}

/**
 * The rows of Talking now, newest first: the talks ttyld has in flight, not
 * a guess from how recent a chat line is. A consult reads "Asking about #588",
 * a box read "Reading review's box", a handoff "Handing over LIN-74".
 */
export function talkingRows(talks: LiveTalk[], workspace: number): TalkingRow[] {
  return [...talkingNow(talks, workspace)].sort((a, b) => b.started_at - a.started_at).map((x) => {
    const to = shortLabel(x.to_label)
    const router = x.from_id === 'router' || x.from_label === 'router'
    const kind = x.kind === 'handoff' ? 'delegate' : x.kind
    const words =
      x.kind === 'consult'
        ? x.run_tag
          ? t('Asking about {run}', { run: x.run_tag })
          : t('Asking {mate}', { mate: to })
        : x.kind === 'read_box'
          ? t("Reading {mate}'s box", { mate: to })
          : t('Handing over {run}', { run: x.run_tag || x.summary || to })
    return { id: x.id, kind, mate: x.to_id, router, words: router ? words : `${shortLabel(x.from_label)} · ${words}`, at: x.started_at }
  })
}

/** "now" under 10 s, then "12s", "3m". */
export function ago(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000))
  if (s < 10) return t('now')
  return s < 60 ? t('{n}s', { n: s }) : t('{n}m', { n: Math.floor(s / 60) })
}

/** The stage and run a mate holds on the board, if any. */
export function holding(board: CrewBoard | null, mateId: string): { stage: string; run: string | null; tag?: string } | null {
  for (const s of board?.stages ?? [])
    for (const m of s.mates)
      if (m.mate_id === mateId && m.busy) return { stage: s.stage, run: m.run, tag: board?.leases?.find((l) => l.mate_id === mateId && l.run === m.run)?.run_tag }
  return null
}

/** The mate's state in a few words, and the signal its dot takes. */
export function mateState(m: MateView, held: { stage: string; run: string | null; tag?: string } | null): { words: string; signal: 'working' | 'ask' | 'error' | 'idle' } {
  if (m.status === 'ask' || m.status === 'stalled') return { words: m.status_note || t('Needs you'), signal: 'ask' }
  if (m.status === 'error' || m.status === 'unreachable') return { words: m.status_note || t('Stopped'), signal: 'error' }
  const run = held?.run ? t('{stage} · {run}', { stage: held.stage, run: runTagOf(held.run, held.tag) }) : null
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
  const live = useLiveTalks(bridge, workspace)
  const now = useClock(5_000)
  const crew = mates.filter((m) => !m.parent && (m.workspace ?? 1) === workspace).sort((a, b) => a.number - b.number)
  const talking = talkingRows(live, workspace)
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
          <p className="dim crew-rail-quiet">{t('The Captain is talking to nobody right now.')}</p>
        ) : (
          <ul className="crew-rail-talk">
            {talking.map((x) => {
              const m = x.mate ? byId.get(x.mate) : undefined
              return (
                <li key={x.id} title={x.words}>
                  {x.router && <RouterMark size={16} />}
                  <TalkIcon kind={x.kind} state="live" size={14} />
                  {m && (
                    <span className="talk-arrow" aria-hidden>
                      {talkArrow('out')}
                    </span>
                  )}
                  {m ? <Tile mate={m} emoji={false} /> : null}
                  <span className="crew-rail-what">{x.words}</span>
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
            const model = railModel(m)
            // A live talk with this mate, in the mate's own words; an idle mate with a run waiting in its stage gets the amber ring.
            const talk = talkingNow(live, workspace).find((x) => x.to_id === m.id)
            const held = holding(board, m.id)
            const waits = !held && m.status !== 'running' && (board?.queue ?? []).filter((q) => board?.stages.find((s) => s.stage === q.stage)?.mates.some((x) => x.mate_id === m.id)).length
            const words = talk ? (talk.kind === 'consult' ? t('Answering the Captain') : talk.kind === 'handoff' ? t('Picking up {run}', { run: talk.run_tag || talk.summary || '' }) : st.words) : st.words
            const signal = talk ? 'talk' : waits ? 'wait' : st.signal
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
                      {model && (
                        <span className="dim">
                          {' '}
                          <i className="mp-dot" data-family={model.family} aria-hidden /> {model.name}
                        </span>
                      )}
                    </span>
                    <span className="crew-rail-state">{waits && st.signal === 'idle' ? t('Idle · {n} waiting', { n: waits }) : words}</span>
                  </span>
                  {talk && <TalkIcon kind={talk.kind === 'handoff' ? 'delegate' : 'consult'} state="live" size={14} />}
                  {!talk && signal !== 'idle' && <i className={`crew-rail-dot ${signal}`} aria-hidden />}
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
