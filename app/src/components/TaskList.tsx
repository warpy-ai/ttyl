// A turn's plan, above the mate's reply (docs/DESKTOP-REDESIGN.md, R6): the
// steps its agent said it would take, each behind a 16 px dithered tile for
// where it stands. Claude's todos, Codex's plan and ACP's plan entries all
// arrive as the same items (lib/types.ts PlanItem); the three states no
// agent sends come from the turn: waiting on you, failed and skipped. Only a
// running row's tile animates (WorkingShimmer); the others are still CSS
// dither. The list folds to one line, and folds by itself once every step
// is done.
//
// Item texts come from the agent and are plain text.

import { useEffect, useState, type ReactNode } from 'react'
import { WorkingShimmer } from './WorkingShimmer.tsx'
import { t } from '../lib/i18n/index.ts'
import type { PlanItem } from '../lib/types.ts'

export type TaskState = 'todo' | 'running' | 'ask' | 'done' | 'failed' | 'skipped'

/** Where a turn stands, as its plan sees it. */
export type TurnPhase = 'working' | 'asking' | 'failed' | 'ended'

export interface Task {
  text: string
  state: TaskState
  /** Unix milliseconds: when the item entered its state, for a running row's timer. */
  since?: number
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

export function tasksOf(plan: PlanItem[], phase: TurnPhase): Task[] {
  return plan.map((p) => ({ text: p.text, state: ROW[phase][p.state], since: p.since }))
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

function Row({ task, now }: { task: Task; now: number }) {
  const side =
    task.state === 'running'
      ? task.since
        ? clock((now - task.since) / 1000)
        : null
      : task.state === 'ask' || task.state === 'failed'
        ? WORD[task.state]
        : null
  return (
    <li className="task-row" data-state={task.state} aria-label={`${WORD[task.state]}: ${task.text}`}>
      <Tile state={task.state} />
      <span className="task-text">{task.text}</span>
      {side && <span className="task-side">{side}</span>}
    </li>
  )
}

export function TaskList({
  tasks,
  ended,
  worked,
  children,
}: {
  tasks: Task[]
  /** The turn ended, so the list starts folded. */
  ended?: boolean
  /** Seconds the turn took, when worth a line: the folded line then says how long it worked. */
  worked?: number | null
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
  const now = useNow(tasks.some((x) => x.state === 'running' && x.since))
  // The step that matters now: one waiting on you or failed, else the one running, else the next.
  const lead =
    tasks.find((x) => x.state === 'ask' || x.state === 'failed') ??
    tasks.find((x) => x.state === 'running') ??
    tasks.find((x) => x.state === 'todo')
  const summary = lead ? (open ? null : lead.text) : worked != null ? t('Worked for {time}', { time: clock(worked) }) : null
  return (
    <>
      <div className={`task-list${open ? ' open' : ''}`}>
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
          <svg className="chev" width="8" height="8" viewBox="0 0 8 8" aria-hidden>
            <path d="M2.5 1.5 5.5 4l-3 2.5" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
        {open && (
          <ul className="task-rows">
            {tasks.map((x) => (
              <Row key={x.text} task={x} now={now} />
            ))}
          </ul>
        )}
      </div>
      {open && children}
    </>
  )
}
