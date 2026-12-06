import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import type { Bridge } from '../lib/bridge.ts'

// The side panel's Simulator tab polls frames from `simctl`, which can be slow.

beforeAll(() => {
  GlobalRegistrator.register({ url: 'http://localhost:5173/' })
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})
afterAll(() => GlobalRegistrator.unregister())

const wait = (ms: number) => act(async () => void (await new Promise((r) => setTimeout(r, ms))))

test('a slow frame holds the next one back, and a frame that comes through clears the error', async () => {
  const { Simulator } = await import('./Simulator.tsx')
  let calls = 0
  let inFlight = 0
  let most = 0
  const bridge = {
    demo: false,
    simulatorFrame: async () => {
      const n = ++calls
      most = Math.max(most, ++inFlight)
      // The first frame fails; the second takes 2.5 s, past the poll's second.
      await new Promise((r) => setTimeout(r, n === 2 ? 2500 : 10))
      inFlight--
      if (n === 1) throw new Error('simctl: no device')
      return new Uint8Array([0x89, 0x50, 0x4e, 0x47])
    },
    simulatorAct: async () => {},
  } as unknown as Bridge
  const el = document.createElement('div')
  document.body.appendChild(el)
  const root = createRoot(el)
  await act(async () => root.render(createElement(Simulator, { bridge, device: { udid: 'AAAA-1', name: 'iPhone 17' }, mates: [] })))
  await wait(100)
  expect(el.querySelector('.sim-error')?.textContent).toBe('simctl: no device')
  await wait(3600)
  expect(most).toBe(1)
  expect(el.querySelector('.sim-phone img')).not.toBeNull()
  expect(el.querySelector('.sim-error')).toBeNull()
  await act(async () => root.unmount())
}, 10_000)
