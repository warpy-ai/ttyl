import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { MotionGlobalConfig } from 'motion/react'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import type { Bridge } from '../lib/bridge.ts'
import type { DaemonState } from '../lib/store.ts'
import type { ActivityView } from '../lib/types.ts'
import { HomeActivity } from './HomeActivity.tsx'

// The Activity tab (H1): the year's handoffs and merges, the busiest day,
// and the last 7 days by mate, where a row opens that mate's box.

beforeAll(() => {
  GlobalRegistrator.register({ url: 'http://localhost:5173/' })
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  // The graph's cells fade in; happy-dom's animations call back without the `this` motion needs.
  MotionGlobalConfig.skipAnimations = true
})
afterAll(() => GlobalRegistrator.unregister())

const now = new Date()
const ago = (days: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate() - days)
const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

const state = {
  mates: [
    { id: 'eng', number: 1, name: 'eng', workspace: 1, status: 'waiting', unread: 0 },
    { id: 'review', number: 2, name: 'review', workspace: 1, status: 'waiting', unread: 0 },
  ],
  approvals: [],
  helpers: [],
} as unknown as DaemonState

const busy: ActivityView = {
  days: [
    { date: ymd(ago(10)), count: 7 },
    { date: ymd(ago(3)), count: 5 },
  ],
  repos: [],
  mates: [
    { mate_id: 'eng', count: 8 },
    { mate_id: 'gone', count: 6 },
    { mate_id: 'router', count: 4 },
    { mate_id: 'review', count: 2 },
  ],
  mate_days: [
    { mate_id: 'review', date: ymd(ago(10)), count: 5 },
    { mate_id: 'gone', date: ymd(ago(10)), count: 2 },
    { mate_id: 'eng', date: ymd(ago(3)), count: 3 },
    { mate_id: 'router', date: ymd(ago(3)), count: 2 },
  ],
}

async function mount(view: ActivityView) {
  const calls: string[] = []
  const bridge = {
    api: async (m: string, path: string) => {
      calls.push(`${m} ${path}`)
      return view
    },
    hideCrew: async () => void calls.push('hide'),
    setTarget: (t: { id: string }[]) => void calls.push(`target ${t[0]!.id}`),
    openBox: async (id: string) => void calls.push(`open ${id}`),
    showRouter: () => void calls.push('router'),
    onEvent: () => () => {},
    onConnection: () => () => {},
  } as unknown as Bridge
  const el = document.createElement('div')
  document.body.append(el)
  const root = createRoot(el)
  await act(async () => root.render(createElement(HomeActivity, { bridge, state, workspace: 1 })))
  await act(async () => await new Promise((r) => setTimeout(r, 0)))
  return { el, calls, done: () => act(() => root.unmount()) }
}

const texts = (el: HTMLElement, sel: string) => [...el.querySelectorAll(sel)].map((x) => x.textContent)

test('the headline counts the year and names its busiest day', async () => {
  const { el, calls, done } = await mount(busy)
  expect(calls).toEqual(['GET /v1/factory/activity?days=364&workspace=1'])
  expect(el.querySelector('.home-activity-total')!.textContent).toBe('12 handoffs and merges · in the last year')
  const busiest = el.querySelector('.home-activity-busiest')!.textContent!
  expect(busiest).toStartWith('Busiest ')
  expect(busiest).toContain(String(ago(10).getDate()))
  expect(busiest).toEndWith(' · 7')
  await done()
})

test('the last 7 days rank the mates, the router by name, and skip ids no mate holds', async () => {
  const { el, done } = await mount(busy)
  expect(texts(el, '.home-activity-n')).toEqual(['1', '2', '3'])
  expect(texts(el, '.home-activity-name')).toEqual(['#1 eng', 'Captain', '#2 review'])
  expect(texts(el, '.home-activity-count')).toEqual(['8', '4', '2'])
  expect([...el.querySelectorAll<HTMLElement>('.home-activity-bar')].map((b) => b.style.width)).toEqual(['100%', '50%', '25%'])
  await done()
})

test('a mate’s row opens its box; the router’s opens the router', async () => {
  const { el, calls, done } = await mount(busy)
  calls.length = 0
  const rows = [...el.querySelectorAll<HTMLElement>('.home-activity-row')]
  await act(async () => rows[0]!.click())
  expect(calls).toEqual(['hide', 'target eng', 'open eng'])
  calls.length = 0
  await act(async () => rows[1]!.click())
  expect(calls).toEqual(['router'])
  await done()
})

test('with nothing yet, it says so instead of an empty graph', async () => {
  const { el, done } = await mount({ days: [], repos: [], mates: [] })
  expect(el.querySelector('.home-activity-empty')).not.toBeNull()
  expect(el.querySelector('.home-activity-total')).toBeNull()
  expect(el.querySelector('.home-activity-row')).toBeNull()
  await done()
})

test('By mate gives each mate its own year, busiest first, and a row opens the mate', async () => {
  const { el, calls, done } = await mount(busy)
  const tabs = [...el.querySelectorAll<HTMLElement>('.home-activity-seg [role="tab"]')]
  expect(tabs.map((b) => [b.textContent, b.getAttribute('aria-selected')])).toEqual([
    ['All', 'true'],
    ['By mate', 'false'],
  ])
  await act(async () => tabs[1]!.click())
  expect(tabs[1]!.getAttribute('aria-selected')).toBe('true')
  expect(el.querySelector('.home-activity-row')).toBeNull()
  expect(texts(el, '.home-activity-year .home-activity-name')).toEqual(['#2 review', '#1 eng', 'Captain'])
  expect(texts(el, '.home-activity-year .home-activity-count')).toEqual(['5handoffs and merges', '3handoffs and merges', '2handoffs and merges'])
  calls.length = 0
  await act(async () => el.querySelector<HTMLElement>('.home-activity-year')!.click())
  expect(calls).toEqual(['hide', 'target review', 'open review'])
  await done()
})
