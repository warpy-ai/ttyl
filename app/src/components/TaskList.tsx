// A turn's plan, above the mate's reply: the steps its agent said it would
// take, each behind a 16 px dithered tile for where it stands. Claude's
// todos, Codex's plan and ACP's plan entries all arrive as the same items
// (lib/types.ts PlanItem); the three states no agent sends come from the
// turn: waiting on you, failed and skipped. Only a running row's tile
// animates (WorkingShimmer); the others are still CSS dither. The list folds
// to one line, and folds by itself once every step is done.
//
// Item texts and notes come from the agent and are plain text.

import { useEffect, useState, type ReactNode } from 'react'
import { WorkingShimmer } from './WorkingShimmer.tsx'
import { Tile as MateTile } from './Tile.tsx'
import { t } from '../lib/i18n/index.ts'
import type { MateView, PlanItem } from '../lib/types.ts'

export type TaskState = 'todo' | 'running' | 'ask' | 'done' | 'failed' | 'skipped'

/** Where a turn stands, as its plan sees it. */
export type TurnPhase = 'working' | 'asking' | 'failed' | 'ended'

export interface Task {
  text: string
  state: TaskState
  /** Unix milliseconds: when the item entered its state, for a running row's timer. */
  since?: number
  /** Seconds a done step took. */
  seconds?: number
  /** The question a waiting step asks, or the error a failed one hit. */
  note?: string
  /** The mate the step was handed to. */
  mate?: MateView
  /** One level of sub-steps. */
  steps?: Task[]
}

/**
 * A plan item's row in each phase of its turn. While the mate waits on you,
 * its running step waits too and the rest stay to do. A failed turn fails
 * its running step; a turn that ended leaves its unfinished steps skipped.
 */
const ROW: Record<TurnPhase, Record<PlanItem['state'], TaskState>> = {
  working: { todo: 'todo', running: 'running', done: 'done' },
  asking: { todo: 'todo', running: 'ask', done: 'done' },
  failed: { todo: 'skipped', running: 'failed', done: 'done' },
  ended: { todo: 'skipped', running: 'skipped', done: 'done' },
}

export interface TurnContext {
  /** When the turn started: the first done step's time counts from it. */
  started?: number
  /** The question or error for the step that waits or failed. */
  note?: string
  /** Every mate and helper, for a step that names the helper it went to. */
  mates?: MateView[]
}

/**
 * `ctx` for a finished turn's plan only when a step names a mate: the
 * roster changes with every mate's status, and a memoized message given it
 * otherwise would render again each time.
 */
export function ctxFor(plan: PlanItem[] | undefined, ctx: TurnContext): TurnContext | undefined {
  return plan?.some((p) => p.mate) ? ctx : undefined
}

/**
 * The plan as rows. A done step took from the step done before it (or the
 * turn's start) until it was marked done; agents mark steps one at a time,
 * so that gap is the step's own time.
 */
export function tasksOf(plan: PlanItem[], phase: TurnPhase, ctx: TurnContext = {}): Task[] {
  let mark = ctx.started
  return plan.map((p) => {
    const state = ROW[phase][p.state]
    let seconds: number | undefined
    if (p.state === 'done' && p.since != null) {
      if (mark != null && p.since > mark) seconds = (p.since - mark) / 1000
      mark = p.since
    }
    const note = state === 'ask' || state === 'failed' ? ctx.note : undefined
    const steps = p.steps?.length ? p.steps.map((s) => ({ text: s.text, state: ROW[phase][s.state] })) : undefined
    const mate = p.mate ? ctx.mates?.find((m) => m.id === p.mate) : undefined
    return { text: p.text, state, since: p.since, seconds, note, mate, steps }
  })
}

const WORD: Record<TaskState, string> = {
  todo: t('To do'),
  running: t('Running'),
  ask: t('Waiting on you'),
  done: t('Done'),
  failed: t('Failed'),
  skipped: t('Skipped'),
}

function clock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds))
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`
}

/** Ticks once a second while a row's timer runs. */
function useNow(ticking: boolean): number {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (!ticking) return
    setNow(Date.now())
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [ticking])
  return now
}

function Tile({ state }: { state: TaskState }) {
  return (
    <span className="task-tile" data-state={state} aria-hidden="true">
      {state === 'running' && <WorkingShimmer cell={1} tinted />}
      {state === 'done' && (
        <svg viewBox="0 0 24 24">
          <path d="M5 12.5l4.5 4.5L19 7.5" />
        </svg>
      )}
      {state === 'failed' && (
        <svg viewBox="0 0 24 24">
          <path d="M7 7l10 10M17 7L7 17" />
        </svg>
      )}
      {state === 'ask' && <b>?</b>}
      {state === 'skipped' && <i />}
    </span>
  )
}

interface Actions {
  onAnswer?(): void
  onRetry?(): void
}

function Side({ task, now, actions, sub }: { task: Task; now: number; actions: Actions; sub?: boolean }) {
  if (task.state === 'running') return task.since ? <span className="task-side">{clock((now - task.since) / 1000)}</span> : null
  if (task.state === 'done') return task.seconds != null && task.seconds >= 1 ? <span className="task-side">{clock(task.seconds)}</span> : null
  // A sub-step waits or fails with its step, which carries the one Answer or Retry.
  if ((task.state !== 'ask' && task.state !== 'failed') || sub) return null
  const word = task.state === 'ask' ? t('Answer') : t('Retry')
  const act = task.state === 'ask' ? actions.onAnswer : actions.onRetry
  return act ? (
    <button type="button" className="task-side task-act" onClick={act}>
      {word}
    </button>
  ) : (
    <span className="task-side">{word}</span>
  )
}

function Row({ task, now, actions, sub }: { task: Task; now: number; actions: Actions; sub?: boolean }) {
  return (
    <li className={`task-row${sub ? ' sub' : ''}`} data-state={task.state} aria-label={`${WORD[task.state]}: ${task.text}`}>
      <span className="task-mark">
        <Tile state={task.state} />
      </span>
      <span className="task-text">
        {task.text}
        {task.note && <span className="task-note">{task.note}</span>}
      </span>
      {task.mate && (
        <span className="task-mate">
          <MateTile mate={task.mate} emoji={false} />
          <span>{task.mate.name ?? `#${task.mate.number}`}</span>
        </span>
      )}
      <Side task={task} now={now} actions={actions} sub={sub} />
    </li>
  )
}

function Chevron() {
  return (
    <svg className="chev" width="14" height="14" viewBox="0 0 24 24" aria-hidden>
      <path d="M6 9l6 6 6-6" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

export function TaskList({
  tasks,
  ended,
  worked,
  onAnswer,
  onRetry,
  children,
}: {
  tasks: Task[]
  /** The turn ended, so the list starts folded. */
  ended?: boolean
  /** Seconds the turn took, when worth a line: the folded line then says how long it worked. */
  worked?: number | null
  /** Takes you to what the waiting step asks. */
  onAnswer?(): void
  /** Runs the failed turn again. */
  onRetry?(): void
  /** Shown under the list while it is open: a finished turn's steps. */
  children?: ReactNode
}) {
  const done = tasks.filter((x) => x.state === 'done').length
  const allDone = done === tasks.length
  const [open, setOpen] = useState(!allDone && !ended)
  const [wasDone, setWasDone] = useState(allDone)
  if (allDone !== wasDone) {
    setWasDone(allDone)
    if (allDone) setOpen(false)
  }
  const every = tasks.flatMap((x) => [x, ...(x.steps ?? [])])
  const now = useNow(every.some((x) => x.state === 'running' && x.since))
  // The step that matters now: one waiting on you or failed, else the one running, else the next.
  const lead =
    tasks.find((x) => x.state === 'ask' || x.state === 'failed') ??
    tasks.find((x) => x.state === 'running') ??
    tasks.find((x) => x.state === 'todo')
  const summary = lead
    ? open
      ? null
      : lead.state === 'ask' && lead.note
        ? lead.note
        : lead.text
    : worked != null
      ? t('Worked for {time}', { time: clock(worked) })
      : null
  const actions = { onAnswer, onRetry }
  return (
    <>
      <div className={`task-list reply-well${open ? ' open' : ''}`}>
        <button type="button" className="task-head" aria-expanded={open} onClick={() => setOpen(!open)}>
          {!open && <Tile state={lead?.state ?? (allDone ? 'done' : 'skipped')} />}
          <b>{t('Tasks')}</b>
          <span className="task-segs" aria-hidden="true">
            {tasks.map((x) => (
              <span key={x.text} className="task-seg" data-state={x.state} />
            ))}
          </span>
          {summary && <span className={`task-now${lead ? '' : ' quiet'}`}>{summary}</span>}
          <span className="task-count">{t('{n} of {total}', { n: done, total: tasks.length })}</span>
          <Chevron />
        </button>
        {open && (
          <ul className="task-rows">
            {tasks.flatMap((x) => [
              <Row key={x.text} task={x} now={now} actions={actions} />,
              ...(x.steps ?? []).map((s) => <Row key={`${x.text}\n${s.text}`} task={s} now={now} actions={actions} sub />),
            ])}
          </ul>
        )}
      </div>
      {open && children}
    </>
  )
}
