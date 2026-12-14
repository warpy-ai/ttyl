import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { Bridge, Shell } from '../lib/bridge.ts'
import type { MessageView, StreamEvent } from '../lib/types.ts'
import type { HuddleView } from './Huddle.tsx'

// #753: a run moving never swaps the group replies for the stand-up.

let root: Root
let shell: Shell
let seen: HuddleView = null
const listeners = new Set<(ev: StreamEvent) => void>()
const emit = (ev: StreamEvent) => listeners.forEach((l) => l(ev))
const settle = (ms = 40) => act(async () => void (await new Promise((r) => setTimeout(r, ms))))
let standup = false
let Probe: () => null

beforeAll(async () => {
  GlobalRegistrator.register({ url: 'http://localhost:5173/' })
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  const { createDemoBridge } = await import('../lib/demo.ts')
  const { useHuddle } = await import('./Huddle.tsx')
  shell = createDemoBridge()
  const onEvent = shell.onEvent.bind(shell)
  shell.onEvent = (cb) => {
    listeners.add(cb)
    const off = onEvent(cb)
    return () => (listeners.delete(cb), off())
  }
  Probe = () => ((seen = useHuddle(shell as unknown as Bridge, undefined, standup)), null)
  const el = document.createElement('div')
  document.body.appendChild(el)
  root = createRoot(el)
  await act(async () => root.render(createElement(Probe)))
  await settle(200)
})

afterAll(async () => {
  await act(async () => root.unmount())
  GlobalRegistrator.unregister()
})

test('group replies stay when a handoff or merge arrives; the stand-up only when asked for', async () => {
  const msg = { id: 'm1', mate_id: 'x', role: 'user', text: 'hi all', group: 'g1' } as unknown as MessageView
  await act(async () => emit({ type: 'message', message: msg }))
  expect(seen?.kind).toBe('group')
  await act(async () => emit({ type: 'handoff', handoff: { id: 'h1', run: 'r1', from_id: 'a', to_id: 'b', from_label: 'pm', to_label: 'eng', task: 't', created_at: Date.now() } } as unknown as StreamEvent))
  await settle()
  expect(seen?.kind).toBe('group')
  standup = true
  await act(async () => root.render(createElement(Probe)))
  expect(seen?.kind).toBe('run')
})
