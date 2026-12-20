import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, beforeAll, beforeEach, expect, test } from 'bun:test'
import { act, createElement } from 'react'
import { createRoot, isolate } from '../lib/testing.ts'
import type { Bridge } from '../lib/bridge.ts'
import type { CrewBoard } from '../lib/crew.ts'
import { setPlatformForTests } from '../lib/keys.ts'
import { setAgents } from '../lib/agents.ts'
import { DEMO_AGENTS } from '../lib/demo-agents.ts'
import type { DaemonState } from '../lib/store.ts'
import { BoardChannels } from './BoardChannels.tsx'

// The Board's Channels (H7, B1): channels on the left, the channel's threads
// as rows the home's J/K walk, the picked thread with its path, its posts,
// its pills on ⌥1–3 and a reply into the holder's box.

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

async function mount() {
  const calls: string[] = []
  const bridge = {
    api: async (m: string, path: string, body?: unknown) => {
      if (m !== 'GET') calls.push(`${m} ${path}${body ? ` ${JSON.stringify(body)}` : ''}`)
      if (path.startsWith('/v1/crew/debug') && path.includes('tail=1&')) return board
      if (path.startsWith('/v1/crew/debug')) return { ...board, events, last_seq: 5 }
      if (path.startsWith('/v1/crew/events')) return { events: [], cursor: 5, more: false }
      if (path.startsWith('/v1/talks')) return { talks: [] }
      return {}
    },
    hideCrew: async () => void calls.push('hide'),
    openBox: async (id: string) => void calls.push(`open ${id}`),
    showRouter: () => void calls.push('router'),
    onEvent: () => () => {},
    onConnection: () => () => {},
  } as unknown as Bridge
  const el = document.createElement('div')
  document.body.append(el)
  const root = createRoot(el)
  await act(async () => root.render(createElement(BoardChannels, { bridge, state, workspace: 1 })))
  await act(async () => void (await new Promise((r) => setTimeout(r, 30))))
  return { el, calls }
}

const altKey = (target: Element, digit: string) =>
  act(async () => {
    const e = new KeyboardEvent('keydown', { key: digit, code: `Digit${digit}`, altKey: true, bubbles: true, cancelable: true })
    target.dispatchEvent(e)
    return e
  })

test('channels per stage, the Captain’s asks and each mate; a stage picks its threads', async () => {
  const { el } = await mount()
  const ch = [...el.querySelectorAll('.bd-ch')].map((b) => b.textContent)
  expect(ch).toEqual(['#all runs2', '#triage0', '#implement2', '#review0', 'your asks1', 'pmidle', 'engLIN-73', '@mentions of you0'])
  expect([...el.querySelectorAll('[data-row]')].map((r) => r.querySelector('.bd-row-top')!.textContent!.replace(/\d\d:\d\d$/, ''))).toEqual(['ClaimedLIN-73', 'BlockedLIN-60'])
  await act(async () => [...el.querySelectorAll<HTMLElement>('.bd-ch')].find((b) => b.textContent === 'your asks1')!.click())
  expect(el.querySelectorAll('[data-row]')).toHaveLength(1)
})

test('the picked thread: holder and agent, lease, path along the map, its posts, run-less lines filed under its one run', async () => {
  const { el } = await mount()
  const meta = el.querySelector('.bd-th-meta')!.textContent!
  expect(meta).toContain('eng holds it · Codex')
  expect(meta).toContain('epoch 3')
  expect([...el.querySelectorAll('.bd-stop')].map((s) => `${s.className.split(' ')[1]} ${s.querySelector('b')!.textContent}`)).toEqual(['done triage', 'now implement', 'next review'])
  expect([...el.querySelectorAll('.bd-posts > li')].map((p) => p.className)).toEqual(['bd-post', 'bd-note', 'bd-post', 'bd-note', 'bd-post'])
  expect(el.querySelector('.bd-posts > li:last-child .bd-post-body')!.textContent).toBe('The bucket is in.')
})

test('⌥1 and ⌥2 on the thread’s row run its pills in place of the home’s tabs; each pill shows its key', async () => {
  setPlatformForTests('mac')
  const { el, calls } = await mount()
  expect([...el.querySelectorAll('.bd-pills .router-pill')].map((b) => b.textContent)).toEqual(['⌥1Peek eng', '⌥2Release'])
  const row = el.querySelector<HTMLElement>('[data-row]')!
  const peek = await altKey(row, '1')
  expect(peek.defaultPrevented).toBe(true)
  expect(calls).toEqual(['hide', 'open eng'])
  await altKey(row, '2')
  expect(calls.at(-1)).toBe('POST /v1/runs/r_73/release')
  // A blocked task's pills decide it.
  await act(async () => el.querySelectorAll<HTMLElement>('[data-row]')[1]!.click())
  expect([...el.querySelectorAll('.bd-pills .router-pill')].map((b) => b.textContent)).toEqual(['⌥1Retry', '⌥2Continue without it', '⌥3Cancel the run'])
  await altKey(el.querySelectorAll('[data-row]')[1]!, '3')
  expect(calls.at(-1)).toBe('POST /v1/crew/tasks/k60/decide {"decision":"cancel"}')
})

test('a reply lands in the holder’s box, with any @mate it names', async () => {
  const { el, calls } = await mount()
  const input = el.querySelector<HTMLInputElement>('.bd-reply input')!
  expect(input.placeholder).toBe('Reply in the thread · it lands in eng’s box at its next turn · @ to bring in a mate')
  // React's own onChange, as CrewMap.test types.
  const props = Object.entries(input).find(([k]) => k.startsWith('__reactProps'))![1] as { onChange(e: unknown): void }
  await act(async () => props.onChange({ target: { value: 'ask @pm too' } }))
  const now = Object.entries(input).find(([k]) => k.startsWith('__reactProps'))![1] as { onKeyDown(e: unknown): void }
  await act(async () => now.onKeyDown({ key: 'Enter', nativeEvent: { isComposing: false }, preventDefault() {} }))
  expect(calls.at(-1)).toBe('POST /v1/messages {"targets":{"ids":["eng","pm"]},"text":"ask @pm too","via":"box"}')
})
