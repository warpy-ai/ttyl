import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import type { Bridge } from '../lib/bridge.ts'
import type { MateView } from '../lib/types.ts'

// A box's chip row: a helper's chip opens its panel, and its × closes the helper.

beforeAll(() => {
  GlobalRegistrator.register({ url: 'http://localhost:5173/' })
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})
afterAll(() => GlobalRegistrator.unregister())

test("a helper's chip opens its panel, and its × closes the helper", async () => {
  const { SubagentStrip } = await import('./Subagents.tsx')
  const calls: string[] = []
  const opened: string[] = []
  const bridge = {
    api: async (method: string, path: string) => void calls.push(`${method} ${path}`),
  } as unknown as Bridge
  const helper = { id: 'c_h', number: 10, name: 'e2e', model: null, status: 'waiting', parent: 'c_1' } as unknown as MateView
  const el = document.createElement('div')
  document.body.appendChild(el)
  const root = createRoot(el)
  await act(async () => root.render(createElement(SubagentStrip, { bridge, agents: [], helpers: [helper], open: null, onOpen: (id: string) => void opened.push(id) })))

  const chip = el.querySelector('.sub-chip.helper')!
  await act(async () => (chip.querySelector('.sub-chip-pick') as HTMLElement).click())
  expect(opened).toEqual(['c_h'])
  expect(calls).toEqual([])

  const close = chip.querySelector<HTMLElement>('.sub-chip-x')!
  expect(close.getAttribute('aria-label')).toBe('Close #10 e2e')
  await act(async () => close.click())
  expect(calls).toEqual(['POST /v1/mates/c_h/archive'])
  expect(opened).toEqual(['c_h'])
  // The mate itself on another task (Tasks per mate) isn't called a helper.
  const title = () => el.querySelector('.sub-chip-pick')!.getAttribute('title')
  expect(title()).toStartWith('Helper #10 e2e')
  const worker = { ...helper, name: 'eng-b', second_worker: true }
  await act(async () => root.render(createElement(SubagentStrip, { bridge, agents: [], helpers: [worker], open: null, onOpen: () => {} })))
  expect(title()).toStartWith('Extra worker #10 eng-b')
  await act(async () => root.unmount())
  el.remove()
})
