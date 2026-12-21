import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, beforeAll, beforeEach, expect, setSystemTime, test } from 'bun:test'
import { act, createElement } from 'react'
import { createRoot, isolate } from '../lib/testing.ts'
import type { Bridge } from '../lib/bridge.ts'
import type { CrewBoard } from '../lib/crew.ts'
import { setAgents } from '../lib/agents.ts'
import { DEMO_AGENTS } from '../lib/demo-agents.ts'
import type { DaemonState } from '../lib/store.ts'
import { BoardTalk } from './BoardTalk.tsx'

// The Board's Talk (H7, B3): the Captain and the mates with a line for each
// way two of them talked, who talks now, and the picked edge's rows, each
// opening its run's thread on the Board.

beforeAll(() => {
  GlobalRegistrator.register({ url: 'http://localhost:5173/' })
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})
afterAll(() => {
  setSystemTime()
  GlobalRegistrator.unregister()
})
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

// Midday, so "today" holds every event whatever hour the suite runs (it failed at 00:06).
setSystemTime(new Date(2026, 11, 9, 12, 0))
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

const talks = [
  { id: 'tk1', kind: 'consult', workspace: 1, from_id: 'eng', from_label: 'eng', to_id: 'pm', to_label: 'pm', summary: 'Is Friday the deadline?', run: 'r_73', ok: true, at: t0 - 2 * 60_000 },
  { id: 'tk2', kind: 'read_box', workspace: 1, from_id: 'pm', from_label: 'pm', to_id: 'eng', to_label: 'eng', summary: 'LIN-73', run: 'r_73', ok: true, at: t0 - 60_000 },
]
const talking = [{ id: 'lt1', kind: 'consult', workspace: 1, from_id: 'eng', from_label: 'eng', to_id: 'pm', to_label: 'pm', summary: 'Enough for review?', run: 'r_73', run_tag: 'LIN-73', started_at: t0 - 20_000 }]

async function mount() {
  const opened: string[] = []
  const bridge = {
    api: async (_m: string, path: string) => {
      if (path.startsWith('/v1/crew/debug') && path.includes('tail=1&')) return { ...board, talking }
      if (path.startsWith('/v1/crew/debug')) return { ...board, talking, events, last_seq: 5 }
      if (path.startsWith('/v1/crew/events')) return { events: [], cursor: 5, more: false }
      if (path.startsWith('/v1/talks')) return { talks }
      return {}
    },
    onEvent: () => () => {},
    onConnection: () => () => {},
  } as unknown as Bridge
  const el = document.createElement('div')
  document.body.append(el)
  const root = createRoot(el)
  await act(async () => root.render(createElement(BoardTalk, { bridge, state, workspace: 1, onOpen: (run: string) => void opened.push(run) })))
  await act(async () => void (await new Promise((r) => setTimeout(r, 30))))
  return { el, opened }
}

test('the Captain and each mate that talked, with a chip per line; who talks now', async () => {
  const { el } = await mount()
  expect([...el.querySelectorAll('.bt-node b')].map((b) => b.textContent)).toEqual(['Captain', 'eng', 'pm'])
  expect([...el.querySelectorAll('.bt-node .dim')].map((b) => b.textContent)).toEqual(['1 ask today', 'LIN-73 · working', 'idle · 1 min'])
  expect([...el.querySelectorAll('.bt-chip')].map((c) => `${c.className} ${c.textContent} · ${c.getAttribute('title')}`)).toEqual([
    'bt-chip consult live on 2 · eng and pm',
    'bt-chip read_box on 1 · eng and pm',
    'bt-chip handoff on 1 · eng and pm',
    'bt-chip handoff 1 · pm and Captain',
  ])
  expect(el.querySelector('.bt-now-text')!.textContent).toBe('“Enough for review?” · LIN-73')
})

test('an edge’s rows walk with J/K and open their run’s thread; a chip picks its edge', async () => {
  const { el, opened } = await mount()
  expect(el.querySelector('.bt-aside section:nth-child(2) h3')!.textContent).toBe('Edge · eng ↔ pm, last hour')
  const rows = [...el.querySelectorAll<HTMLElement>('.bt-edge [data-row]')]
  expect(rows.map((r) => r.querySelector('.bt-edge-text')!.textContent)).toEqual(['eng asked pm: Enough for review?', 'pm read eng’s box', 'eng asked pm: Is Friday the deadline?', 'Rate limit /share handed to eng'])
  await act(async () => rows[1]!.click())
  expect(opened).toEqual(['r_73'])
  await act(async () => el.querySelector<HTMLElement>('.bt-chip[title="pm and Captain"]')!.click())
  expect(el.querySelector('.bt-aside section:nth-child(2) h3')!.textContent).toBe('Edge · pm ↔ Captain, last hour')
})
