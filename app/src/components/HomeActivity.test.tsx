import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import type { Bridge } from '../lib/bridge.ts'
import type { DaemonState } from '../lib/store.ts'
import { mapStart, periodStart, WEEKS, ymd } from '../lib/team-activity.ts'
import type { ActivityView } from '../lib/types.ts'
import { HomeActivity } from './HomeActivity.tsx'

// The Activity tab (H1, H2): the year's runs shipped or handoffs and merges,
// its busiest day, the mates ranked by the runs they shipped in a period in
// their role's words, and By mate's year per mate. A row opens that mate.

beforeAll(() => {
  GlobalRegistrator.register({ url: 'http://localhost:5173/' })
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})
afterAll(() => GlobalRegistrator.unregister())

const now = new Date()
const ago = (days: number) => ymd(new Date(now.getFullYear(), now.getMonth(), now.getDate() - days))
const today = ago(0)
const newYear = periodStart('year', now)
// In the first days of January, 1 January is in this week too.
const pmThisWeek = newYear >= periodStart('week', now)

const state = {
  mates: [
    { id: 'eng', number: 1, name: 'eng', slot: 1, workspace: 1, status: 'waiting', unread: 0, model: null, effort: 'high' },
    { id: 'review', number: 2, name: 'review', slot: 2, workspace: 1, status: 'waiting', unread: 0 },
    { id: 'pm', number: 3, name: 'pm', slot: 3, workspace: 1, status: 'waiting', unread: 0 },
  ],
  approvals: [],
  helpers: [],
} as unknown as DaemonState

const busy: ActivityView = {
  days: [
    { date: ago(10), count: 7 },
    { date: today, count: 5 },
  ],
  repos: [],
  shipped: [
    { date: ago(10), count: 2 },
    { date: today, count: 3 },
  ],
  mate_runs: [
    { mate_id: 'review', role: 'review', days: [{ date: today, count: 2 }] },
    { mate_id: 'gone', role: '', days: [{ date: today, count: 6 }] },
    { mate_id: 'eng', role: 'eng', days: [{ date: ago(10), count: 2 }, { date: today, count: 4 }] },
    { mate_id: 'router', role: 'router', days: [{ date: today, count: 1 }] },
    { mate_id: 'pm', role: 'pm', days: [{ date: newYear, count: 1 }] },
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
const click = (el: Element | null | undefined) => act(async () => (el as HTMLElement).click())
const pick = async (el: HTMLElement, which: number, option: string) => {
  await click(el.querySelectorAll('.home-activity-pick > button')[which])
  await click([...el.querySelectorAll('[role="menuitemradio"]')].find((b) => b.textContent === option))
}

test('the headline counts the year’s runs shipped and names its busiest day', async () => {
  const { el, calls, done } = await mount(busy)
  expect(calls).toEqual(['GET /v1/factory/activity?days=371&workspace=1'])
  expect(el.querySelector('.home-activity-total')!.textContent).toBe('5runs shipped⌄ · in the last year')
  expect(el.querySelector('.home-activity-busiest')!.textContent).toMatch(/^Busiest \S+ \d+ \S+ · 3 runs$/)
  await done()
})

test('the ⌄ counts every handoff and merge instead', async () => {
  const { el, done } = await mount(busy)
  await pick(el, 0, 'handoffs and merges')
  expect(el.querySelector('.home-activity-total b')!.textContent).toBe('12')
  expect(el.querySelector('.home-activity-busiest')!.textContent).toEndWith(' · 7 handoffs and merges')
  expect(el.querySelector('[role="menu"]')).toBeNull()
  await done()
})

test('this week ranks the mates by runs shipped in their role’s words, the Captain too, and skips ids no mate holds', async () => {
  const { el, done } = await mount(busy)
  expect(texts(el, '.home-activity-name')).toEqual(['eng', 'review', ...(pmThisWeek ? ['pm'] : []), 'Captain'])
  expect(texts(el, '.home-activity-did')).toEqual(['runs shipped', 'reviews passed', ...(pmThisWeek ? ['spec handed off'] : []), 'run started'])
  expect(texts(el, '.home-activity-count')).toEqual(['4', '2', '1', ...(pmThisWeek ? ['1'] : [])])
  expect(texts(el, '.home-activity-n').slice(0, 3)).toEqual(['1', '2', '3'])
  expect([...el.querySelectorAll<HTMLElement>('.home-activity-bar')].map((b) => b.style.getPropertyValue('--share')).slice(0, 3)).toEqual(['1', '0.5', '0.25'])
  await done()
})

test('This year counts back to 1 January', async () => {
  const { el, done } = await mount(busy)
  await pick(el, 1, 'This year')
  expect(texts(el, '.home-activity-name')).toContain('pm')
  expect(texts(el, '.home-activity-listhead .home-activity-pick button')).toEqual(['This year⌄'])
  await done()
})

test('a mate’s row opens its box; the Captain’s opens the Captain', async () => {
  const { el, calls, done } = await mount(busy)
  calls.length = 0
  const rows = [...el.querySelectorAll<HTMLElement>('.home-activity-row')]
  await click(rows[0])
  expect(calls).toEqual(['hide', 'target eng', 'open eng'])
  calls.length = 0
  await click(rows.find((r) => r.textContent!.includes('Captain'))!)
  expect(calls).toEqual(['router'])
  await done()
})

test('with nothing yet, it says so instead of an empty map', async () => {
  const { el, done } = await mount({ days: [], repos: [] })
  expect(el.querySelector('.home-activity-empty')).not.toBeNull()
  expect(el.querySelector('.home-activity-total')).toBeNull()
  expect(el.querySelector('.home-heat')).toBeNull()
  await done()
})

test('“by mate” opens each mate’s year, busiest first without the Captain; All goes back', async () => {
  const { el, calls, done } = await mount(busy)
  await click(el.querySelector('.home-activity-link'))
  expect(el.querySelector('.home-activity-row')).toBeNull()
  const pmInLast52Weeks = newYear >= ymd(mapStart(now, WEEKS))
  expect(texts(el, '.home-activity-year .home-activity-name')).toEqual(['eng', 'review', ...(pmInLast52Weeks ? ['pm'] : [])])
  expect(texts(el, '.home-activity-year .home-activity-model')).toEqual(['High'])
  expect(texts(el, '.home-activity-sum > span:first-child')).toEqual(['6 runs', '2 reviews', ...(pmInLast52Weeks ? ['1 spec'] : [])])
  const tabs = [...el.querySelectorAll<HTMLElement>('.home-activity-seg [role="tab"]')]
  expect(tabs.map((b) => [b.textContent, b.getAttribute('aria-selected')])).toEqual([
    ['All', 'false'],
    ['By mate', 'true'],
  ])
  calls.length = 0
  await click(el.querySelector('.home-activity-year'))
  expect(calls).toEqual(['hide', 'target eng', 'open eng'])
  await click(tabs[0])
  expect(el.querySelector('.home-activity-row')).not.toBeNull()
  await done()
})
