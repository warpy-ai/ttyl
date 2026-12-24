import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { act, createElement } from 'react'
import { createRoot, isolate } from '../lib/testing.ts'
import type { Bridge } from '../lib/bridge.ts'
import type { CrewBoard } from '../lib/crew.ts'
import type { DaemonState } from '../lib/store.ts'
import { BoardSwitch, HomeBoard, type BoardView } from './HomeBoard.tsx'

// The Board tab (H7, B2): a switch whose Tasks view lays the crew's work out
// by claim state, a stage filter, Claimed cards that open their mate, and
// the crew log below.

beforeAll(() => {
  GlobalRegistrator.register({ url: 'http://localhost:5173/' })
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})
afterAll(() => GlobalRegistrator.unregister())
isolate()

const state = {
  mates: [
    { id: 'eng', number: 1, name: 'eng', workspace: 1, status: 'working', unread: 0 },
    { id: 'review', number: 2, name: 'review', workspace: 1, status: 'waiting', unread: 0 },
  ],
  approvals: [],
  helpers: [],
} as unknown as DaemonState

const t0 = Date.now()
const stage = (name: string) => ({ stage: name, role: name, queued: 0, mates: [] })
const board: CrewBoard & Record<string, unknown> = {
  crew: true,
  stages: [stage('implement'), stage('review')],
  queue: [
    { stage: 'implement', role: 'eng', kind: 'rework', run: 'r_77', run_tag: 'LIN-77', from: 'review', task: 'Tidy the share errors', enqueued_at: t0 - 60_000, prefer: 'eng', prefer_until: t0 + 6 * 60_000 },
    { stage: 'review', role: 'review', kind: 'new', run: 'r_80', run_tag: 'LIN-80', from: 'eng', task: 'Review #618', enqueued_at: t0 - 14 * 60_000, prefer: null, prefer_until: null },
  ],
  leases: [
    { stage: 'implement', run: 'r_73', run_tag: 'LIN-73', mate_id: 'eng', epoch: 3, lease_until: t0 + 221_000, task: 'Rate limit /share', claimed_at: t0 - 60_000 },
    { stage: 'review', run: 'r_613', run_tag: '#613', mate_id: 'router', epoch: 2, lease_until: t0 + 69_000, task: 'Share links timeout', claimed_at: t0 - 125 * 60_000 },
  ],
  tasks: [
    { id: 'k73', run: 'r_73', stage: 'implement', state: 'claimed', needs: [], task: 'Rate limit /share' },
    { id: 'k75', run: 'r_73', stage: 'implement', state: 'waiting', needs: ['k73'], task: 'Replay endpoint' },
    { id: 'k60', run: 'r_60', stage: 'review', state: 'blocked', needs: [], block_kind: 'needs_failed', block_reason: 'A slice failed CI twice.', task: 'Wake handler' },
    { id: 'k61', run: 'r_61', stage: 'implement', state: 'failed', needs: [], task: 'Flaky upload' },
  ],
  events: [{ seq: 1, at: t0 - 5000, kind: 'claim', mate_id: 'eng', run: 'LIN-73', detail: 'took stage implement, epoch 3' }],
  last_seq: 1,
  warnings: [],
}

async function mount(crewOn = true, view: BoardView = 'tasks') {
  const calls: string[] = []
  const bridge = {
    api: async (m: string, path: string) => {
      calls.push(`${m} ${path}`)
      if (path.startsWith('/v1/crew/events')) return { events: [], cursor: 1, more: false }
      return board
    },
    hideCrew: async () => void calls.push('hide'),
    setTarget: (t: { id: string }[]) => void calls.push(`target ${t[0]!.id}`),
    openBox: async (id: string) => void calls.push(`open ${id}`),
    showRouter: () => void calls.push('router'),
    showManage: async () => {},
    onEvent: () => () => {},
    onConnection: () => () => {},
  } as unknown as Bridge
  const el = document.createElement('div')
  document.body.append(el)
  const root = createRoot(el)
  await act(async () => root.render(createElement(HomeBoard, { bridge, state, workspace: 1, crewOn, view })))
  await act(async () => await new Promise((r) => setTimeout(r, 0)))
  return { el, calls, done: () => act(() => root.unmount()) }
}

const texts = (el: Element, sel: string) => [...el.querySelectorAll(sel)].map((x) => x.textContent)
const col = (el: HTMLElement, name: string) => el.querySelector<HTMLElement>(`.home-board-col[aria-label="${name}"]`)!
const counts = (el: HTMLElement) => texts(el, '.home-board-col .home-board-count')

test('the switch names the four views, marks the one shown and reports a pick', async () => {
  const picked: string[] = []
  const el = document.createElement('div')
  document.body.append(el)
  const root = createRoot(el)
  await act(async () => root.render(createElement(BoardSwitch, { view: 'tasks', onView: (v: BoardView) => void picked.push(v) })))
  const tabs = [...el.querySelectorAll<HTMLElement>('.home-board-seg button')]
  expect(tabs.map((b) => [b.textContent, b.getAttribute('aria-pressed')])).toEqual([
    ['Channels', 'false'],
    ['Tasks', 'true'],
    ['Talk', 'false'],
    ['For You', 'false'],
  ])
  await act(async () => tabs[2]!.click())
  expect(picked).toEqual(['talk'])
  await act(async () => root.unmount())
  el.remove()
})

test('each column holds its work, counted, from the board ttyld sends', async () => {
  const { el, done } = await mount()
  expect(texts(el, '.home-board-col > header b')).toEqual(['Waiting', 'Ready', 'Claimed', 'Blocked'])
  expect(counts(el)).toEqual(['1', '2', '2', '2'])

  const waiting = col(el, 'Waiting')
  expect(texts(waiting, '.home-board-task')).toEqual(['Replay endpoint'])
  expect(texts(waiting, '.home-board-run')).toEqual(['LIN-73'])
  expect(texts(waiting, '.home-board-tag')).toEqual(['needs 1 task'])
  expect(texts(waiting, '.home-board-line')).toEqual(['Ready when Rate limit /share is done'])

  const ready = col(el, 'Ready')
  expect(texts(ready, '.home-board-task')).toEqual(['Tidy the share errors', 'Review #618'])
  expect(texts(ready, '.home-board-tag')).toEqual(['rework', 'new'])
  expect(texts(ready, '.home-board-line')).toEqual(['Offered to #1 eng first, 6 min left', 'Waiting 14 min'])

  const claimed = col(el, 'Claimed')
  expect(texts(claimed, '.home-board-task')).toEqual(['Rate limit /share', 'Share links timeout'])
  expect(texts(claimed, '.home-board-mate')).toEqual(['#1 eng', 'Captain'])
  const leases = texts(claimed, '.home-board-lease')
  expect(leases[0]).toMatch(/^3:[34]\d · ep 3$/)
  expect(leases[1]).toMatch(/^1:0\d · ep 2$/)
  expect(texts(claimed, '.home-board-line')).toEqual(['Held 2h 05m'])

  const blocked = col(el, 'Blocked')
  expect(texts(blocked, '.home-board-tag')).toEqual(['needs_failed', 'failed'])
  expect(texts(blocked, '.home-board-task')).toEqual(['Wake handler', 'Flaky upload'])
  expect(texts(blocked, '.home-board-line')).toEqual(['A slice failed CI twice.'])

  expect(el.querySelector('.home-board-log .crew-ev')!.textContent).toContain('took stage implement, epoch 3')
  await done()
})

test('a stage chip keeps that stage’s work, and an emptied column says None', async () => {
  const { el, done } = await mount()
  const chips = [...el.querySelectorAll<HTMLElement>('.home-board-chip')]
  expect(chips.map((c) => [c.textContent, c.getAttribute('aria-pressed')])).toEqual([
    ['All stages', 'true'],
    ['implement', 'false'],
    ['review', 'false'],
  ])
  await act(async () => chips[2]!.click())
  expect(chips[2]!.getAttribute('aria-pressed')).toBe('true')
  expect(counts(el)).toEqual(['0', '1', '1', '1'])
  expect(texts(col(el, 'Waiting'), '.home-board-none')).toEqual(['None'])
  expect(texts(col(el, 'Ready'), '.home-board-task')).toEqual(['Review #618'])
  expect(texts(col(el, 'Blocked'), '.home-board-task')).toEqual(['Wake handler'])
  await done()
})

test('a Claimed card opens the mate that holds it; the Captain’s opens the Captain', async () => {
  const { el, calls, done } = await mount()
  calls.length = 0
  const cards = [...el.querySelectorAll<HTMLElement>('.home-board-claim')]
  await act(async () => cards[0]!.click())
  expect(calls).toEqual(['hide', 'target eng', 'open eng'])
  calls.length = 0
  await act(async () => cards[1]!.click())
  expect(calls).toEqual(['router'])
  await done()
})

test('with Crew off it offers to turn Crew on and reads nothing', async () => {
  const { el, calls, done } = await mount(false)
  expect(el.querySelector('.crew-off')).not.toBeNull()
  expect(el.querySelector('.home-board-cols')).toBeNull()
  expect(calls).toEqual([])
  await done()
})

test('a claim that waits says on what, not when its lease runs out', async () => {
  const lease = board.leases![0]!
  lease.wait = { on: 'owner', note: 'which database', since: t0 }
  try {
    const { el } = await mount()
    const said = [...col(el, 'Claimed').querySelectorAll('.home-board-lease')]
    expect(said[0]!.textContent).toBe('Waiting on you')
    expect(said[0]!.getAttribute('title')).toBe('which database')
    expect(said[1]!.textContent).toMatch(/ep 2$/)
  } finally {
    delete lease.wait
  }
})
