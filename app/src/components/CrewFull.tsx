// Crew's full view (C2, #666): the crew map fills the window, every edge with
// its rule, and the selected run's way through it on the right. "Open the
// run" goes to its detail (C6): each claim from triage to merge with its
// times, agent, guard and CI checks, the bounces, claim epochs and scores.
// Reached through Mod+K only (brief #644, open decision 1); Esc steps back.

import { useEffect, useRef, useState } from 'react'
import type { Bridge } from '../lib/bridge.ts'
import {
  END,
  FULL_GRAPH,
  mapProblems,
  pickableRuns,
  runJourney,
  runScores,
  stageRuns,
  useCrewBoard,
  useCrewEvents,
  type CrewBoard,
  type CrewScore,
  type RunJourney,
  type RunNote,
  type RunStep,
} from '../lib/crew.ts'
import { label, type DaemonState } from '../lib/store.ts'
import { modelLabel, railModel } from '../lib/agents.ts'
import { t, tn } from '../lib/i18n/index.ts'
import { CrewOff, Feed, Graph, Lanes, Stream, Unreachable, codeSpans, mateAvatar, when } from './Crew.tsx'

/** The full view's tabs: the side tab's, less Chat, which has its own panel. */
const TABS = ['graph', 'lanes', 'stream', 'feed'] as const
type Tab = (typeof TABS)[number]

function tabName(v: Tab): string {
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

/** `1h 25m`, `12m`, `40s`. */
export function span(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000))
  if (s < 60) return t('{n}s', { n: s })
  const m = Math.round(s / 60)
  if (m < 60) return t('{n}m', { n: m })
  return t('{h}h {m}m', { h: Math.floor(m / 60), m: m % 60 })
}

/** How a step ended, in a line. */
function endLine(s: RunStep): { text: string; tone: RunNote['tone'] } | null {
  switch (s.end) {
    case 'back':
      return { text: t('Back to {stage} as rework', { stage: s.next ?? '' }), tone: 'rework' }
    case 'handed':
      return s.next ? { text: s.next === END ? t('Handed on: done') : t('Handed to {stage}', { stage: s.next }), tone: 'info' } : null
    case 'lost':
      return { text: t('Lease lost at {time}', { time: when(s.to ?? 0) }), tone: 'fail' }
    case 'done':
    case 'running':
      return null
  }
}

/** A check's mark: ✓ passed, ✕ failed, ↺ rework, · news. */
const MARK: Record<RunNote['tone'], string> = { ok: '✓', fail: '✕', rework: '↺', info: '·' }

function Notes({ notes }: { notes: RunNote[] }) {
  if (notes.length === 0) return null
  return (
    <ul className="crew-run-notes">
      {notes.map((n, i) => (
        <li key={i} className={n.tone}>
          <span className="mark" aria-hidden>
            {MARK[n.tone]}
          </span>
          {n.what && <code>{n.what}</code>} <span className="dim">{codeSpans(n.text)}</span>
        </li>
      ))}
    </ul>
  )
}

/** One step of the journey: stage, role, who and on what agent, its times, how it ended and its checks. */
function Step({ step, role, who, agent, full }: { step: RunStep; role: string; who: (id: string) => string; agent: (id: string) => string; full: boolean }) {
  const end = endLine(step)
  const state = step.end === 'running' ? 'running' : step.end === 'back' || step.rework ? 'rework' : step.end === 'lost' ? 'lost' : 'done'
  return (
    <li className={`crew-step ${state}`}>
      <i className="crew-step-dot" aria-hidden />
      <div className="crew-step-head">
        <span>
          <b>{step.stage}</b> <span className="dim">{[role, step.mate && who(step.mate), step.epoch != null && t('epoch {n}', { n: step.epoch })].filter(Boolean).join(' · ')}</span>
        </span>
        <span className="mono dim">
          {when(step.from)} → {step.to == null ? t('now') : when(step.to)}
        </span>
      </div>
      {step.rework && <p className="dim">{t('Rework: it went first in the queue.')}</p>}
      {full && step.mate && <p className="crew-step-agent dim">{agent(step.mate)}</p>}
      <Notes notes={full ? step.notes : step.notes.filter((n) => n.tone !== 'info')} />
      {end && <p className={`crew-step-end ${end.tone}`}>{end.text}</p>}
    </li>
  )
}

/** The line under a run's name: how long, how many handoffs and bounces, who has it now. */
function runLine(j: RunJourney, who: (id: string) => string): string {
  const now = j.steps.find((s) => s.end === 'running')
  const parts = [t('{time} in', { time: span(j.last - j.start) }), tn(j.handoffs, '{n} handoff', '{n} handoffs')]
  if (j.bounces) parts.push(tn(j.bounces, '{n} bounce', '{n} bounces'))
  if (now?.mate) parts.push(t('{who} is on it now', { who: who(now.mate) }))
  else if (j.waiting) parts.push(t('waiting at {stage}', { stage: j.waiting }))
  return parts.join(' · ')
}

/** C2's right side: the selected run's steps, short, with the way to its detail and its mate. */
function SelectedRun({ j, roles, who, agent, open, openMate }: { j: RunJourney; roles: Map<string, string>; who: (id: string) => string; agent: (id: string) => string; open(): void; openMate(id: string): void }) {
  const now = j.steps.find((s) => s.end === 'running')?.mate ?? null
  return (
    <>
      <div className="crew-run-title">
        <span className="mono">{j.run}</span> {j.task && <b>{j.task}</b>}
      </div>
      <p className="dim">{runLine(j, who)}</p>
      <ol className="crew-journey">
        {j.steps.map((s, i) => (
          <Step key={i} step={s} role={roles.get(s.stage) ?? ''} who={who} agent={agent} full={false} />
        ))}
        {j.waiting && !now && (
          <li className="crew-step next">
            <i className="crew-step-dot" aria-hidden />
            <div className="crew-step-head">
              <b>{j.waiting}</b>
              <span className="mono dim">{t('next')}</span>
            </div>
          </li>
        )}
      </ol>
      <div className="crew-card-actions crew-full-actions">
        <button type="button" className="btn" onClick={open}>
          {t('Open the run')}
        </button>
        {now && (
          <button type="button" className="btn" onClick={() => openMate(now)}>
            {t('Open {name}', { name: who(now) })}
          </button>
        )}
      </div>
    </>
  )
}

/** ttyld's scores are 1 to 5; the bar fills by fifths. */
function Scores({ scores, who }: { scores: CrewScore[] | null; who: (id: string) => string }) {
  if (scores === null) return <p className="dim">{t('Loading…')}</p>
  if (scores.length === 0) return <p className="dim">{t('No scores for this run yet. evals scores a run once it is done.')}</p>
  const mean = scores.reduce((a, s) => a + s.score, 0) / scores.length
  return (
    <>
      <div className="crew-score-big">
        <span className="mono">{mean.toFixed(1)}</span>
        <span className="dim">{t('of 5, mean of {n}', { n: scores.length })}</span>
      </div>
      <ul className="crew-scores">
        {scores.map((s) => (
          <li key={`${s.subject}:${s.scorer}`}>
            <span>
              <b>{s.scorer || 'evals'}</b> <span className="dim mono">{s.subject}</span>
              {s.mate_id && <span className="dim"> · {who(s.mate_id)}</span>}
              <span className="dim crew-score-why">{s.reason}</span>
            </span>
            <span className="crew-score-bar" aria-hidden>
              <i style={{ width: `${(Math.max(0, Math.min(5, s.score)) / 5) * 100}%` }} />
            </span>
            <span className={`mono crew-score-n${s.score <= 2 ? ' low' : ''}`}>{s.score}/5</span>
          </li>
        ))}
      </ul>
    </>
  )
}

/** C6: one run from its first claim to merge. */
function RunDetail({ bridge, workspace, repos, j, roles, who, agent }: { bridge: Bridge; workspace: number; repos: number; j: RunJourney; roles: Map<string, string>; who: (id: string) => string; agent: (id: string) => string }) {
  const [scores, setScores] = useState<CrewScore[] | null>(null)
  const prs = j.prs.join(',')
  useEffect(() => {
    let live = true
    setScores(null)
    bridge
      .api<{ scores: CrewScore[] }>('GET', `/v1/crew/scores?workspace=${workspace}&limit=200`)
      .then((r) => live && setScores(runScores(r.scores, j.run, j.prs, repos)))
      .catch(() => live && setScores([]))
    return () => void (live = false)
  }, [bridge, workspace, repos, j.run, prs])
  const mates = new Set(j.steps.flatMap((s) => (s.mate ? [s.mate] : [])))
  const agents = new Set([...mates].map(agent))
  const running = j.steps.some((s) => s.end === 'running')
  return (
    <div className="crew-full-body crew-run-detail">
      <section className="crew-full-main">
        <h2 className="crew-run-title">
          <span className="mono">{j.run}</span> {j.task && <b>{j.task}</b>}
          <span className={`crew-badge ${j.merged ? 'ok' : running ? 'run' : 'wait'}`}>{j.merged ? t('Merged') : running ? t('Running') : t('Waiting')}</span>
        </h2>
        <p className="crew-chips">
          <span>{span(j.last - j.start)}</span>
          <span>{tn(j.handoffs, '{n} handoff', '{n} handoffs')}</span>
          {j.bounces > 0 && <span className="rework">{tn(j.bounces, '{n} bounce', '{n} bounces')}</span>}
          <span>{tn(j.epochs, '{n} claim epoch', '{n} claim epochs')}</span>
          {j.refused > 0 && <span className="fail">{tn(j.refused, '{n} guard refused', '{n} guards refused')}</span>}
        </p>
        <h4 className="crew-full-cap">{t('Journey')}</h4>
        <ol className="crew-journey full">
          {j.steps.map((s, i) => (
            <Step key={i} step={s} role={roles.get(s.stage) ?? ''} who={who} agent={agent} full />
          ))}
          {j.waiting && !running && (
            <li className="crew-step next">
              <i className="crew-step-dot" aria-hidden />
              <div className="crew-step-head">
                <b>{j.waiting}</b>
                <span className="mono dim">{t('next')}</span>
              </div>
              <p className="dim">{t('Waiting in its queue.')}</p>
            </li>
          )}
        </ol>
      </section>
      <aside className="crew-full-side">
        <h4 className="crew-full-cap">{t('Scores')}</h4>
        <Scores scores={scores} who={who} />
        <div className="crew-run-foot">
          <h4 className="crew-full-cap">{t('Run')}</h4>
          <p>
            {j.prs.map((p) => (
              <span key={p} className="mono">
                {p}{' '}
              </span>
            ))}
            <span>{t('{m} mates, {a} agents', { m: mates.size, a: agents.size })}</span>
          </p>
        </div>
      </aside>
    </div>
  )
}

/** The head's counts: mates on the map, runs live, mates busy. */
function counts(board: CrewBoard | null): string {
  if (!board?.crew) return ''
  const mates = new Set(board.stages.flatMap((s) => s.mates.map((m) => m.mate_id)))
  // Lanes: what ttyld says each mate has open and busy, else one lane that is busy or not.
  const ms = board.stages.flatMap((s) => s.mates)
  const lanes = ms.reduce((n, m) => n + (m.lanes?.open ?? 1), 0)
  const busy = ms.reduce((n, m) => n + (m.lanes?.busy ?? (m.busy ? 1 : 0)), 0)
  const runs = new Set(board.stages.flatMap((s) => stageRuns(s, board.queue, board.leases).map((d) => d.run)))
  return [tn(mates.size, '{n} mate', '{n} mates'), tn(runs.size, '{n} run live', '{n} runs live'), t('{n} of {of} lanes running', { n: busy, of: lanes })].join(' · ')
}

export function CrewFull({
  bridge,
  state,
  workspace,
  run,
  name,
  style,
  repos = 1,
  covered = false,
}: {
  bridge: Bridge
  state: DaemonState
  workspace: number
  run: string | null
  name: string
  style?: React.CSSProperties
  /** The workspace's GitHub repositories: with more than one, a bare `pr:N` score names none of them. */
  repos?: number
  /** A sheet is over the view: Esc is the sheet's. */
  covered?: boolean
}) {
  const [tab, setTab] = useState<Tab>('graph')
  const [picked, setPicked] = useState<string | null>(null)
  const [gen, setGen] = useState(0)
  const { events, crew, error, retry: retryEvents } = useCrewEvents(bridge, workspace, true)
  const { board, error: boardError, at, retry: retryBoard } = useCrewBoard(bridge, workspace, true)
  const root = useRef<HTMLDivElement>(null)
  const all = new Map([...state.mates, ...state.helpers].map((m) => [m.id, m]))
  const who = (id: string) => {
    const m = all.get(id)
    return m ? label(m) : id
  }
  const handle = (id: string) => all.get(id)?.name || who(id)
  const avatar = (id: string) => mateAvatar(all.get(id))
  const agent = (id: string) => modelLabel(all.get(id)?.model)
  const roster = [...state.mates]
    .filter((m) => (m.workspace ?? 1) === workspace)
    .sort((a, b) => a.number - b.number)
    .map((m) => m.id)
  const idle = new Map([...state.mates, ...state.helpers].filter((m) => m.status === 'waiting' || m.status === 'error' || m.status === 'unreachable').map((m) => [m.id, m.status_since]))
  const order = board?.stages.map((s) => s.stage) ?? []
  const roles = new Map(board?.stages.map((s) => [s.stage, s.role]) ?? [])
  const runs = pickableRuns(board, events)
  // Until one is picked, the first run the log can tell the way of.
  const selected = picked && runs.includes(picked) ? picked : (runs.find((r) => events.some((e) => e.run === r)) ?? runs[0] ?? null)
  const journey = selected ? runJourney(events, selected, order) : null
  const detail = run ? runJourney(events, run, order) : null
  const problems = mapProblems(board)
  const retry = () => (retryEvents(), retryBoard())
  const close = () => void bridge.hideCrew().then(() => bridge.focusBar())
  const back = () => void bridge.showCrew(null)
  const openRun = (r: string) => void bridge.showCrew(r)
  const openMate = (id: string) => void bridge.openBox(id, { focus: true })
  const pickTab = (v: Tab) => (setTab(v), run && back())

  // Esc: from a run back to the map, from the map back to the boxes. A field that took the key keeps it.
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      // A sheet over the view (Project, Settings…) takes Esc first.
      if (e.key !== 'Escape' || e.defaultPrevented || covered) return
      const el = e.target as HTMLElement | null
      if (el?.closest?.('input, textarea, select, [contenteditable="true"]')) return
      e.preventDefault()
      if (run) back()
      else close()
    }
    window.addEventListener('keydown', on)
    return () => window.removeEventListener('keydown', on)
  }, [run, covered])
  useEffect(() => root.current?.focus(), [])

  return (
    <div className="crew-full" style={style} ref={root} tabIndex={-1} role="region" aria-label={t('Crew, full view')}>
      <header className="crew-full-head">
        <nav className="crew-crumbs" aria-label={t('Where you are')}>
          {run ? (
            <>
              <button type="button" className="link" onClick={back}>
                {t('Crew')}
              </button>
              <span className="dim" aria-hidden>
                ›
              </span>
              <b className="mono">{run}</b>
            </>
          ) : (
            <b>{t('Crew')}</b>
          )}
          <span className="dim">{name}</span>
        </nav>
        <div className="crew-seg" role="tablist" aria-label={t('Crew views')}>
          {TABS.map((v) => (
            <button key={v} role="tab" aria-selected={v === tab} className={v === tab ? 'on' : ''} onClick={() => pickTab(v)}>
              {tabName(v)}
            </button>
          ))}
        </div>
        <span className="dim crew-full-counts">{counts(board)}</span>
        <button type="button" className="icon-btn" title={t('Close ({key})', { key: 'Esc' })} aria-label={t('Close')} onClick={close}>
          ×
        </button>
      </header>
      {crew === false ? (
        <CrewOff key={gen} bridge={bridge} workspace={workspace} on={() => (setGen((g) => g + 1), retry())} />
      ) : (
        <>
          {(error || boardError) && <Unreachable at={at} retry={retry} />}
          {run ? (
            detail ? (
              <RunDetail bridge={bridge} workspace={workspace} repos={repos} j={detail} roles={roles} who={who} agent={agent} />
            ) : (
              <p className="dim crew-empty">{events.length ? t('{run} has no events in the last {n} the view keeps.', { run, n: events.length }) : t('Loading…')}</p>
            )
          ) : tab === 'graph' ? (
            <div className="crew-full-body">
              <section className="crew-full-main">
                <h4 className="crew-full-cap">
                  {t('Crew map · live')} <span className="dim">{t('Edges read top to bottom, first match wins. Dashed edges have a guard ttyld checks.')}</span>
                </h4>
                {board?.crew ? (
                  <Graph board={board} who={who} mateOf={(id) => all.get(id)} problems={problems} stale={boardError} size={FULL_GRAPH} run={selected} path={journey?.path} onRun={setPicked} />
                ) : (
                  !boardError && <p className="dim crew-empty">{t('Loading…')}</p>
                )}
                <p className="crew-legend dim crew-full-legend">
                  <span className="running">{t('running')}</span>
                  <span className="queued">{t('queued')}</span>
                  <span className="rework">{t('rework')}</span>
                  <span className="guarded">{t('guarded')}</span>
                  <span className="path">{t("selected run's path")}</span>
                  <span className="crew-full-hint">{t('Click a run for its path, a stage for its queue')}</span>
                </p>
              </section>
              <aside className="crew-full-side">
                <h4 className="crew-full-cap">{t('Selected run')}</h4>
                {runs.length > 1 && (
                  <div className="crew-pills crew-full-runs" role="group" aria-label={t('Pick a run')}>
                    {runs.map((r) => (
                      <button key={r} type="button" className={`mono${r === selected ? ' on' : ''}`} aria-pressed={r === selected} onClick={() => setPicked(r)}>
                        {r}
                      </button>
                    ))}
                  </div>
                )}
                {journey ? (
                  <SelectedRun j={journey} roles={roles} who={who} agent={agent} open={() => openRun(journey.run)} openMate={openMate} />
                ) : (
                  <p className="dim">{runs.length ? t('Click a run on the map.') : t('No runs yet')}</p>
                )}
              </aside>
            </div>
          ) : (
            <div className="crew-full-body one">
              {tab === 'lanes' && <Lanes events={events} mates={roster} idle={idle} who={handle} avatar={avatar} board={board} modelOf={(id) => railModel(all.get(id) ?? {})} openMates={(ids) => ids.forEach(openMate)} />}
              {tab === 'stream' && <Stream events={events} who={who} />}
              {tab === 'feed' && <Feed key={workspace} bridge={bridge} workspace={workspace} events={events} roster={roster} who={who} handle={handle} avatar={avatar} />}
            </div>
          )}
        </>
      )}
    </div>
  )
}
