import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { act, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { ctxFor, TaskList, tasksOf, type Task, type TaskState, type TurnPhase } from './TaskList.tsx'
import type { MateView, PlanItem } from '../lib/types.ts'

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
  expect(rows()[1]).toEqual(['ask', 'Turn vibrancy on', 'Answer'])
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

test('a done step reads how long it took, from the step done before it', () => {
  const at = 1_000_000
  const timed: PlanItem[] = [
    { text: 'a', state: 'done', since: at + 18_000 },
    { text: 'b', state: 'done', since: at + 60_000 },
    { text: 'c', state: 'running', since: at + 60_000 },
  ]
  expect(tasksOf(timed, 'working', { started: at }).map((x) => x.seconds)).toEqual([18, 42, undefined])
})

test('the waiting step asks its question and offers Answer; a failed one shows its error and Retry', async () => {
  const asked: string[] = []
  await show(<TaskList tasks={tasksOf(plan, 'asking', { note: 'Which material?' })} onAnswer={() => asked.push('answer')} />)
  expect(host.querySelector('.task-row[data-state=ask] .task-note')?.textContent).toBe('Which material?')
  await act(async () => host.querySelector<HTMLButtonElement>('.task-act')!.click())
  expect(asked).toEqual(['answer'])
  await act(async () => (host.querySelector('.task-head') as HTMLButtonElement).click())
  expect(host.querySelector('.task-now')?.textContent).toBe('Which material?')
  await hide()
  await show(<TaskList tasks={tasksOf(plan, 'failed', { note: 'exit 1' })} onRetry={() => asked.push('retry')} />)
  expect(host.querySelector('.task-row[data-state=failed] .task-note')?.textContent).toBe('exit 1')
  await act(async () => host.querySelector<HTMLButtonElement>('.task-act')!.click())
  expect(asked).toEqual(['answer', 'retry'])
  await hide()
})

test('sub-steps sit under their step, and a handed step shows its mate', async () => {
  const reviewer = { id: 'c9', name: 'reviewer', number: 9, slot: 3, status: 'waiting' } as MateView
  const nested: PlanItem[] = [
    { text: 'Turn vibrancy on', state: 'running', steps: [{ text: 'Add the crate', state: 'done' }, { text: 'Apply it', state: 'running' }] },
    { text: 'Review the change', state: 'todo', mate: 'c9' },
  ]
  await show(<TaskList tasks={tasksOf(nested, 'working', { mates: [reviewer] })} />)
  expect([...host.querySelectorAll('.task-row')].map((r) => [r.classList.contains('sub'), r.querySelector('.task-text')?.textContent])).toEqual([
    [false, 'Turn vibrancy on'],
    [true, 'Add the crate'],
    [true, 'Apply it'],
    [false, 'Review the change'],
  ])
  expect(host.querySelector('.task-mate')?.textContent).toBe('reviewer')
  expect(host.querySelectorAll('.task-seg').length).toBe(2)
  await hide()
})

test("a finished plan gets the roster only when a step names a helper, so mates' status changes leave its message alone", () => {
  const ctx = { mates: [] as MateView[] }
  const own: PlanItem[] = [{ text: 'Fix it', state: 'done' }]
  expect(ctxFor(undefined, ctx)).toBeUndefined()
  expect(ctxFor(own, ctx)).toBeUndefined()
  expect(ctxFor([...own, { text: 'Review', state: 'done', mate: 'c_2' }], ctx)).toBe(ctx)
})

test('a waiting or failed step with sub-steps offers Answer or Retry once, on the step', async () => {
  const nested: PlanItem[] = [{ text: 'Turn vibrancy on', state: 'running', steps: [{ text: 'Add the crate', state: 'done' }, { text: 'Apply it', state: 'running' }] }]
  for (const [phase, word] of [['asking', 'Answer'], ['failed', 'Retry']] as const) {
    await show(<TaskList tasks={tasksOf(nested, phase)} onAnswer={() => {}} onRetry={() => {}} />)
    expect([...host.querySelectorAll('.task-act')].map((b) => b.textContent)).toEqual([word])
    expect(rows()).toEqual([
      [phase === 'asking' ? 'ask' : 'failed', 'Turn vibrancy on', word],
      ['done', 'Add the crate', null],
      [phase === 'asking' ? 'ask' : 'failed', 'Apply it', null],
    ])
    await hide()
  }
})
