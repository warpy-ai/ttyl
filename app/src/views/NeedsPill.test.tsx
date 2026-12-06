import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, beforeAll, expect, jest, test } from 'bun:test'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { Shell } from '../lib/bridge.ts'
import { STALLED_NEEDS_YOU_MS } from '../lib/inbox.ts'
import type { MateView, StreamEvent } from '../lib/types.ts'

// The top bar's "N need you" pill against the browser demo, inbox shut.

let root: Root
let shell: Shell
const listeners = new Set<(ev: StreamEvent) => void>()
const emit = (ev: StreamEvent) => listeners.forEach((l) => l(ev))
const settle = (ms = 40) => act(async () => void (await new Promise((r) => setTimeout(r, ms))))
const pill = () => document.querySelector('.needs-pill')?.textContent

beforeAll(async () => {
  GlobalRegistrator.register({ url: 'http://localhost:5173/' })
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  const { createDemoBridge } = await import('../lib/demo.ts')
  const { Window } = await import('./Window.tsx')
  shell = createDemoBridge()
  const onEvent = shell.onEvent.bind(shell)
  shell.onEvent = (cb) => {
    listeners.add(cb)
    const off = onEvent(cb)
    return () => (listeners.delete(cb), off())
  }
  const el = document.createElement('div')
  document.body.appendChild(el)
  root = createRoot(el)
  await act(async () => root.render(createElement(Window, { shell, sheet: null })))
  await settle(300)
})

afterAll(async () => {
  await act(async () => root.unmount())
  GlobalRegistrator.unregister()
})

test('a mate that stalls comes to need you while the inbox is shut', async () => {
  const mates = await shell.api<MateView[]>('GET', '/v1/mates')
  // None stalled to start with, so the clock starts with the one that stalls here.
  for (const m of mates.filter((m) => m.status === 'stalled')) await act(async () => emit({ type: 'mate', mate: { ...m, status: 'waiting' } }))
  await settle()
  const before = pill()
  const quiet = mates.find((m) => m.status === 'waiting' && !m.unread && m.later_until == null)!
  jest.useFakeTimers()
  await act(async () => emit({ type: 'mate', mate: { ...quiet, status: 'stalled', status_since: Date.now() } }))
  expect(pill()).toBe(before)
  jest.setSystemTime(Date.now() + STALLED_NEEDS_YOU_MS)
  await act(async () => void jest.advanceTimersByTime(30_000))
  jest.useRealTimers()
  await settle()
  expect(pill()).not.toBe(before)
})
