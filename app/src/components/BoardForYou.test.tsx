import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, beforeAll, beforeEach, expect, test } from 'bun:test'
import { act, createElement } from 'react'
import { createRoot, isolate } from '../lib/testing.ts'
import type { Bridge } from '../lib/bridge.ts'
import type { CrewBoard } from '../lib/crew.ts'
import { setAgents } from '../lib/agents.ts'
import { DEMO_AGENTS } from '../lib/demo-agents.ts'
import type { DaemonState } from '../lib/store.ts'
import { BoardForYou } from './BoardForYou.tsx'
import { demoCrewFeed } from '../lib/demo-crewfeed.ts'

// The Board's For You (H7, B4): one mate's feed in its three parts, every
// signal behind the top item's score and the words that last reached it;
// You is the owner's own feed, which nothing sends.

beforeAll(() => {
  GlobalRegistrator.register({ url: 'http://localhost:5173/' })
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})
afterAll(() => GlobalRegistrator.unregister())
isolate()
// Codex and ACP mates are named from the agent list, which other files also set.
beforeEach(() => setAgents(DEMO_AGENTS))

const state = {
  mates: [
    { id: 'pm', number: 1, name: 'pm', workspace: 1, model: 'opus', status: 'waiting', unread: 0, slot: 0 },
    { id: 'eng', number: 2, name: 'eng', workspace: 1, model: 'codex', status: 'working', unread: 0, slot: 1 },
  ],
  approvals: [],
  helpers: [],
} as unknown as DaemonState

const t0 = Date.now()
const board: CrewBoard & Record<string, unknown> = {
  crew: true,
  stages: [
    { stage: 'triage', role: 'pm', queued: 0, mates: [{ mate_id: 'pm', label: 'pm', busy: false, run: null }], to: [{ stage: 'implement', when: 'small' }] },
    { stage: 'implement', role: 'eng', queued: 0, mates: [{ mate_id: 'eng', label: 'eng', busy: true, run: 'r_73' }], to: [{ stage: 'review', guard: 'ci_green' }] },
    { stage: 'review', role: 'review', queued: 0, mates: [], to: [] },
  ],
  queue: [],
  leases: [{ stage: 'implement', run: 'r_73', run_tag: 'LIN-73', mate_id: 'eng', epoch: 3, lease_until: t0 + 221_000, task: 'Rate limit /share', claimed_at: t0 - 60_000 }],
  tasks: [{ id: 'k60', run: 'r_60', run_tag: 'LIN-60', stage: 'implement', state: 'blocked', needs: [], block_kind: 'needs_failed', block_reason: 'CI failed twice.', task: 'Wake handler' }],
  talking: [],
  warnings: [],
}
const events = [
  { seq: 1, at: t0 - 9 * 60_000, kind: 'handoff', mate_id: null, run: 'r_73', detail: 'router to stage triage, queued: Rate limit /share' },
  { seq: 2, at: t0 - 8 * 60_000, kind: 'claim', mate_id: 'pm', run: 'r_73', detail: 'took stage triage, epoch 1' },
  { seq: 3, at: t0 - 5 * 60_000, kind: 'handoff', mate_id: 'pm', run: 'r_73', detail: 'to stage implement, queued: Rate limit /share' },
  { seq: 4, at: t0 - 60_000, kind: 'claim', mate_id: 'eng', run: 'r_73', detail: 'took stage implement, epoch 3' },
  { seq: 5, at: t0 - 30_000, kind: 'reply', mate_id: 'eng', run: null, detail: 'The bucket is in.' },
]

async function mount(st: DaemonState = state) {
  const asked: string[] = []
  const bridge = {
    api: async (_m: string, path: string) => {
      if (path.startsWith('/v1/crew/feed')) {
        asked.push(new URLSearchParams(path.split('?')[1]).get('mate')!)
        return demoCrewFeed(path, (n) => n, t0)
      }
      if (path.startsWith('/v1/crew/debug')) return board
      return {}
    },
    onEvent: () => () => {},
    onConnection: () => () => {},
  } as unknown as Bridge
  const el = document.createElement('div')
  document.body.append(el)
  const root = createRoot(el)
  await act(async () => root.render(createElement(BoardForYou, { bridge, state: st, workspace: 1 })))
  await act(async () => void (await new Promise((r) => setTimeout(r, 30))))
  return { el, asked }
}

const texts = (el: Element, sel: string) => [...el.querySelectorAll(sel)].map((x) => x.textContent)

test('opens on the mate that holds a claim: its urgent, digest and held, as rows J/K walk', async () => {
  const { el, asked } = await mount()
  expect(asked.at(-1)).toBe('eng')
  expect(texts(el, '.bf-head .bd-seg button')).toEqual(['You', 'pm', 'eng'])
  expect(el.querySelector('.bf-who')!.textContent).toBe('eng · Codex · on LIN-73 · read to #4182')
  expect(texts(el, '.bf-cap > span:first-child')).toEqual(['Urgent · next message at the turn boundary', 'Digest · appended to the next message · 5 slots', 'Held · 41 since your last turn'])
  expect(el.querySelectorAll('[data-row]')).toHaveLength(5)
  expect(el.querySelector('.bf-item.urgent.amber .bf-why')!.textContent).toBe('why · a file clash with your lane on LIN-73')
  expect(texts(el, '.bf-held code')).toEqual(['filtered', 'low', 'folded'])
})

test('why the top item scored, factor by factor, and the words that reached the mate', async () => {
  const { el } = await mount()
  expect(el.querySelector('.bf-aside h3')!.textContent).toBe('Why the top item scored 0.94')
  expect([...el.querySelectorAll('.bf-factors li')].map((li) => `${li.className} ${li.textContent}`)).toEqual([
    'on file clash0.94',
    ' own run0.00',
    ' mention0.00',
    ' reference0.00',
    'on same stage0.30',
    'on task words0.30',
  ])
  expect(el.querySelector('.bf-sent')!.textContent).toStartWith('Crew feed, urgent.')
})

test('You is the owner’s feed: scored on what needs a person, and nothing is sent', async () => {
  const { el, asked } = await mount()
  await act(async () => el.querySelector<HTMLElement>('.bf-head .bd-seg button')!.click())
  await act(async () => void (await new Promise((r) => setTimeout(r, 30))))
  expect(asked.at(-1)).toBe('@you')
  expect(el.querySelector('.bf-item .bf-why')!.textContent).toBe('why · asks you')
  expect(texts(el, '.bf-factors li')).toEqual(['needs the owner0.95'])
  expect(el.querySelector('.bf-sent')).toBeNull()
})

test('past five mates the chips keep their tile alone, but You and the picked one, so nothing truncates', async () => {
  const more = ['inbox', 'perf', 'research', 'code', 'release', 'qa', 'docs'].map((id, i) => ({ ...state.mates[0], id, name: id, number: i + 3, slot: i + 2 }))
  const { el } = await mount({ ...state, mates: [...state.mates, ...more] } as DaemonState)
  const chips = [...el.querySelectorAll<HTMLElement>('.bf-head .bd-seg button')]
  expect(chips).toHaveLength(10)
  expect(chips.filter((b) => !b.classList.contains('bare')).map((b) => b.textContent)).toEqual(['You', 'eng'])
  // A bare chip still says who it is, to a screen reader and on hover.
  expect(chips.filter((b) => b.classList.contains('bare')).map((b) => b.getAttribute('aria-label'))).toEqual(['pm', 'inbox', 'perf', 'research', 'code', 'release', 'qa', 'docs'])
  expect(chips[1].title).toBe('pm')
  await act(async () => chips[1].click())
  await act(async () => void (await new Promise((r) => setTimeout(r, 30))))
  expect([...el.querySelectorAll('.bf-head .bd-seg button:not(.bare)')].map((b) => b.textContent)).toEqual(['You', 'pm'])
})
