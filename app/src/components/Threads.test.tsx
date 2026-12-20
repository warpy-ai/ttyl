import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import type { Bridge } from '../lib/bridge.ts'
import { setPlatformForTests } from '../lib/keys.ts'
import type { DaemonState } from '../lib/store.ts'
import type { SessionView } from '../lib/types.ts'
import { Threads } from './Threads.tsx'

// The Threads tab (H2): the project's threads under their groups, and a row
// that opens its mate's box, resuming a finished session there first.

beforeAll(() => {
  GlobalRegistrator.register({ url: 'http://localhost:5173/' })
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  setPlatformForTests('mac')
})
afterAll(() => GlobalRegistrator.unregister())

const now = Date.now()
const state = {
  mates: [
    { id: 'review', number: 1, name: 'review', workspace: 1, status: 'ask', status_note: 'may previews fetch private addresses?', status_since: now - 120_000, unread: 0, session: 's_review' },
    { id: 'eng', number: 2, name: 'eng', workspace: 1, status: 'running', status_note: 'second pass', status_since: now - 60_000, unread: 0, session: 's_eng' },
    { id: 'site', number: 1, name: 'site', workspace: 2, status: 'ask', status_note: null, status_since: now, unread: 0 },
  ],
  approvals: [],
  helpers: [],
} as unknown as DaemonState
const sessions: SessionView[] = [
  { id: 's_review', title: 'Rate limit /share', state: 'waiting', mate_id: 'review', updated_at: now - 120_000, workspace: 1 },
  { id: 's_eng', title: 'Link previews', state: 'active', mate_id: 'eng', updated_at: now - 60_000, workspace: 1 },
  { id: 's_old', title: 'Crew map rescan', state: 'done', mate_id: 'eng', updated_at: now - 3_600_000, workspace: 1 },
] as unknown as SessionView[]

async function mount() {
  const calls: string[] = []
  const bridge = {
    api: async (m: string, path: string) => {
      if (m === 'POST') calls.push(`POST ${path}`)
      if (path.includes('/sessions')) return sessions
      return []
    },
    hideCrew: async () => void calls.push('hide'),
    setTarget: (t: { id: string }[]) => void calls.push(`target ${t[0]!.id}`),
    openBox: async (id: string) => void calls.push(`open ${id}`),
    onEvent: () => () => {},
    onConnection: () => () => {},
  } as unknown as Bridge
  const el = document.createElement('div')
  document.body.append(el)
  const root = createRoot(el)
  await act(async () => root.render(createElement(Threads, { bridge, state, workspace: 1 })))
  await act(async () => await new Promise((r) => setTimeout(r, 0)))
  return { el, calls, done: () => act(() => root.unmount()) }
}

const rows = (el: HTMLElement, group: string) => [...el.querySelectorAll(`.threads-group.${group} .thread-title`)].map((x) => x.textContent)

test('the groups hold this project’s threads, titled by their sessions', async () => {
  const { el, done } = await mount()
  expect(rows(el, 'waiting')).toEqual(['Rate limit /share'])
  expect(rows(el, 'working')).toEqual(['Link previews'])
  expect(rows(el, 'earlier')).toEqual(['Crew map rescan'])
  expect(el.querySelector('.threads-group.waiting .thread-chip')!.className).toContain('ask')
  expect(el.textContent).not.toContain('site')
  await done()
})

test('a live thread opens its mate’s box; a finished one is resumed there first', async () => {
  const { el, calls, done } = await mount()
  const click = (group: string) => act(async () => (el.querySelector(`.threads-group.${group} .thread-row`) as HTMLElement).click())
  await click('working')
  expect(calls).toEqual(['hide', 'target eng', 'open eng'])
  calls.length = 0
  await click('earlier')
  expect(calls).toEqual(['POST /v1/mates/eng/sessions/s_old/resume', 'hide', 'target eng', 'open eng'])
  await done()
})
