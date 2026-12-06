import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { act, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { TaskList, tasksOf, type Task, type TaskState, type TurnPhase } from './TaskList.tsx'
import type { PlanItem } from '../lib/types.ts'

// A turn's plan: the rows agents send, the states ttyl derives from the
// turn, and the list folding to one line.

beforeAll(() => {
  GlobalRegistrator.register()
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})
afterAll(() => GlobalRegistrator.unregister())

// Claude's todos, Codex's plan steps and ACP's plan entries all reach the
// app as these items (channel/src/activity.ts planItems).
const plan: PlanItem[] = [
  { text: 'Read how the window is created', state: 'done' },
  { text: 'Turn vibrancy on', state: 'running' },
  { text: 'Run clippy', state: 'todo' },
]

describe('each phase of the turn gives the plan its row states', () => {
  const CASES: [TurnPhase, string, TaskState[]][] = [
    ['working', 'as the agent sent them', ['done', 'running', 'todo']],
    ['asking', 'the running step waits on you, the rest stay to do', ['done', 'ask', 'todo']],
    ['failed', 'the running step failed, the rest are skipped', ['done', 'failed', 'skipped']],
    ['ended', 'every unfinished step is skipped', ['done', 'skipped', 'skipped']],
  ]
  for (const [phase, what, want] of CASES) {
    test(`${phase}: ${what}`, () => {
      expect(tasksOf(plan, phase).map((x) => x.state)).toEqual(want)
    })
  }

  test('a step done stays done in every phase', () => {
    for (const phase of ['working', 'asking', 'failed', 'ended'] as const) expect(tasksOf([{ text: 'a', state: 'done' }], phase)[0]?.state).toBe('done')
  })
})

let root: Root
let host: HTMLElement

async function show(el: ReactElement) {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root.render(el))
}

async function hide() {
  await act(async () => root.unmount())
  host.remove()
}

const rows = () => [...host.querySelectorAll('.task-row')].map((r) => [r.getAttribute('data-state'), r.querySelector('.task-text')?.textContent, r.querySelector('.task-side')?.textContent ?? null])

test('a working list is open, times its running step, and counts what is done', async () => {
  const tasks: Task[] = tasksOf(plan, 'working').map((x) => (x.state === 'running' ? { ...x, since: Date.now() - 42_000 } : x))
  await show(<TaskList tasks={tasks} />)
  expect(host.querySelector('.task-head')?.getAttribute('aria-expanded')).toBe('true')
  expect(rows()).toEqual([
    ['done', 'Read how the window is created', null],
    ['running', 'Turn vibrancy on', '42s'],
    ['todo', 'Run clippy', null],
  ])
  expect(host.querySelector('.task-count')?.textContent).toBe('1 of 3')
  await hide()
})

test('only the running row animates', async () => {
  await show(<TaskList tasks={tasksOf(plan, 'working')} />)
  expect(host.querySelectorAll('canvas').length).toBe(1)
  expect(host.querySelector('.task-row[data-state="running"] canvas')).not.toBeNull()
  await hide()
  await show(<TaskList tasks={tasksOf(plan, 'asking')} />)
  expect(host.querySelectorAll('canvas').length).toBe(0)
  expect(rows()[1]).toEqual(['ask', 'Turn vibrancy on', 'Waiting on you'])
  await hide()
})

test('folded, it shows the step that matters now', async () => {
  await show(<TaskList tasks={tasksOf(plan, 'failed')} />)
  await act(async () => (host.querySelector('.task-head') as HTMLButtonElement).click())
  expect(host.querySelector('.task-rows')).toBeNull()
  expect(host.querySelector('.task-head .task-tile')?.getAttribute('data-state')).toBe('failed')
  expect(host.querySelector('.task-now')?.textContent).toBe('Turn vibrancy on')
  await hide()
})

test('it folds by itself once every step is done', async () => {
  await show(<TaskList tasks={tasksOf(plan, 'working')} />)
  expect(host.querySelector('.task-rows')).not.toBeNull()
  const finished = plan.map((p) => ({ ...p, state: 'done' as const }))
  await act(async () => root.render(<TaskList tasks={tasksOf(finished, 'working')} />))
  expect(host.querySelector('.task-rows')).toBeNull()
  expect(host.querySelector('.task-count')?.textContent).toBe('3 of 3')
  await hide()
})

test("a finished turn's list reads how long it worked, and opens onto its steps", async () => {
  const finished = plan.map((p) => ({ ...p, state: 'done' as const }))
  await show(
    <TaskList tasks={tasksOf(finished, 'ended')} ended worked={134}>
      <p className="steps">steps</p>
    </TaskList>,
  )
  expect(host.querySelector('.task-now')?.textContent).toBe('Worked for 2m 14s')
  expect(host.querySelector('.steps')).toBeNull()
  await act(async () => (host.querySelector('.task-head') as HTMLButtonElement).click())
  expect(rows().map((r) => r[0])).toEqual(['done', 'done', 'done'])
  expect(host.querySelector('.steps')).not.toBeNull()
  await hide()
})

test('times read whole seconds and never run below zero', async () => {
  const ahead: Task[] = [{ text: 'Turn vibrancy on', state: 'running', since: Date.now() + 5_000 }]
  await show(<TaskList tasks={ahead} />)
  expect(rows()).toEqual([['running', 'Turn vibrancy on', '0s']])
  await hide()
  await show(<TaskList tasks={[{ text: 'a', state: 'done' }]} ended worked={134.6} />)
  expect(host.querySelector('.task-now')?.textContent).toBe('Worked for 2m 14s')
  await hide()
})
