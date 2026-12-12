import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import type { Bridge } from '../lib/bridge.ts'
import type { DaemonState } from '../lib/store.ts'

// The Crew tab's Stream: the log's tail newest first, narrowed by mate; dark when Crew is off.

beforeAll(() => {
  GlobalRegistrator.register({ url: 'http://localhost:5173/' })
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})
afterAll(() => GlobalRegistrator.unregister())

const state = {
  mates: [
    { id: 'c_1', number: 1, name: 'lead' },
    { id: 'c_2', number: 2, name: 'desktop-ui' },
  ],
  helpers: [],
} as unknown as DaemonState

const e = (seq: number, mate_id: string, kind: string, detail: string) => ({ seq, at: Date.now(), kind, mate_id, run: null, detail })

function bridgeWith(debug: unknown, paths: string[] = []) {
  return {
    api: async (_m: string, path: string) => {
      paths.push(path)
      return path.startsWith('/v1/crew/debug') ? debug : { events: [], cursor: 3, more: false }
    },
    onEvent: () => () => {},
  } as unknown as Bridge
}

async function mount(bridge: Bridge) {
  const { CrewTab } = await import('./Crew.tsx')
  const el = document.createElement('div')
  document.body.appendChild(el)
  const root = createRoot(el)
  await act(async () => root.render(createElement(CrewTab, { bridge, state, workspace: 1 })))
  await act(async () => {
    await new Promise((r) => setTimeout(r, 10))
  })
  return { el, done: () => act(async () => (root.unmount(), el.remove())) }
}

test('Stream lists the tail newest first and the mate filter narrows it', async () => {
  const paths: string[] = []
  const events = [e(1, 'c_1', 'handoff', 'to desktop-ui'), e(2, 'c_2', 'ci', 'CI red'), e(3, 'c_1', 'merge', 'merged')]
  const { el, done } = await mount(bridgeWith({ crew: true, events, last_seq: 3 }, paths))
  expect(paths[0]).toBe('/v1/crew/debug?workspace=1&tail=200')
  const rows = () => [...el.querySelectorAll('.crew-ev')].map((r) => r.querySelector('.crew-text')!.textContent)
  expect(rows()).toEqual(['#1 lead merged', '#2 desktop-ui CI red', '#1 lead to desktop-ui'])
  const mate = el.querySelector<HTMLSelectElement>('select[aria-label="Filter by mate"]')!
  await act(async () => {
    mate.value = 'c_2'
    mate.dispatchEvent(new Event('change', { bubbles: true }))
  })
  expect(rows()).toEqual(['#2 desktop-ui CI red'])
  await done()
})

test('says Crew is off, and polls nothing more, when ttyld says so', async () => {
  const paths: string[] = []
  const { el, done } = await mount(bridgeWith({ crew: false, events: [], last_seq: 0 }, paths))
  expect(el.textContent).toContain('Crew is off for this project.')
  expect(paths.filter((p) => p.startsWith('/v1/crew/events'))).toEqual([])
  await done()
})
