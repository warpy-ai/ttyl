import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, beforeAll, beforeEach, expect, test } from 'bun:test'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import type { Bridge } from '../lib/bridge.ts'
import { setAgents } from '../lib/agents.ts'
import { DEMO_AGENTS } from '../lib/demo-agents.ts'
import type { PrototypeRun, PrototypeView, StreamEvent } from '../lib/types.ts'
import { Prototypes } from './Prototypes.tsx'

const SIZE = { clientWidth: 1000, clientHeight: 700 }
const real: PropertyDescriptorMap = {}

beforeAll(() => {
  GlobalRegistrator.register({ url: 'http://localhost:5173/' })
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  // happy-dom lays nothing out, and the board waits for a size.
  for (const [side, size] of Object.entries(SIZE)) {
    real[side] = Object.getOwnPropertyDescriptor(HTMLElement.prototype, side)!
    Object.defineProperty(HTMLElement.prototype, side, { configurable: true, get: () => size })
  }
})
afterAll(() => {
  // The next file's window has the same HTMLElement.
  Object.defineProperties(HTMLElement.prototype, real)
  return GlobalRegistrator.unregister()
})
beforeEach(() => {
  localStorage.clear()
  // One that failed must not leave its board to the next.
  document.body.replaceChildren()
})

const run = (over: Partial<PrototypeRun>): PrototypeRun => ({ id: 'r1', model: 'opus', prompt: 'a cafe', state: 'done', version: 1, created_at: 1, ...over })
const page = (latest: number, mate_id = '') =>
  ({ id: 'a1', mate_id, workspace_id: 1, title: 'Cafe', kind: 'page', name: 'p.html', latest, versions: Array.from({ length: latest }, (_, i) => ({ n: i + 1, size: 1, created_at: 1 })) }) as unknown as PrototypeView['artifact']
const proto = (over: Partial<PrototypeView> = {}): PrototypeView => ({ id: 'p1', workspace_id: 1, title: 'Cafe', x: 0, y: 0, w: 1280, h: 800, runs: [run({})], artifact: page(1), created_at: 1, ...over })

let workspace = 100
async function mount(list: PrototypeView[], answer: (method: string, path: string, body: any) => unknown = () => ({})) {
  const calls: [string, string, unknown][] = []
  const subs = new Set<(ev: StreamEvent) => void>()
  const bridge = {
    api: async (method: string, path: string, body?: unknown) => {
      if (method === 'GET' && path.startsWith('/v1/prototypes')) return list
      if (path === '/v1/agents') return DEMO_AGENTS
      calls.push([method, path, body])
      return answer(method, path, body)
    },
    onEvent: (cb: (ev: StreamEvent) => void) => (subs.add(cb), () => subs.delete(cb)),
    onConnection: () => () => {},
    artifactFrameUrl: async () => 'about:blank',
    artifactBytes: async () => new TextEncoder().encode('<h1>Cafe</h1>'),
    artifactFile: async () => true,
  } as unknown as Bridge
  setAgents(DEMO_AGENTS)
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  await act(async () => root.render(createElement(Prototypes, { bridge, workspace: ++workspace })))
  await act(async () => {})
  const q = (s: string) => document.querySelector<HTMLElement>(s)
  return {
    calls,
    q,
    all: (s: string) => [...document.querySelectorAll<HTMLElement>(s)],
    emit: (ev: StreamEvent) => act(async () => subs.forEach((s) => s(ev))),
    click: (el: Element | null) => act(async () => (el as HTMLElement).click()),
    /** A press on a frame that doesn't move. */
    pick: (s: string) =>
      act(async () => {
        q(s)!.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))
        window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }))
      }),
    type: (text: string) =>
      act(async () => {
        // happy-dom's input events don't reach React's onChange.
        const props = Object.entries(q('.proto-card textarea')!).find(([k]) => k.startsWith('__reactProps'))![1] as { onChange(e: unknown): void }
        props.onChange({ target: { value: text } })
      }),
    enter: () => act(async () => void q('.proto-card textarea')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))),
    done: () => act(async () => (root.unmount(), host.remove())),
  }
}

test('say what it should be, pick models, and each is asked for one', async () => {
  const b = await mount([], (_m, _p, body) => body.models.map((model: string, i: number) => ({ ...proto({ id: `n${i}`, workspace_id: workspace, artifact: undefined }), runs: [run({ model, state: 'waiting', version: undefined })] })))
  await b.click(b.q('.proto-empty .btn'))
  await b.type('a cafe')
  await b.click(b.q('.proto-agents [aria-label=Codex]'))
  expect(b.all('.proto-pick').map((p) => p.textContent)).toEqual(['Claude×', 'Codex×'])
  await b.enter()
  expect(b.calls).toEqual([['POST', '/v1/prototypes', { workspace, prompt: 'a cafe', models: ['claude', 'codex'], place: { x: 0, y: 0, w: 1280, h: 800 } }]])
  expect(b.all('.proto')).toHaveLength(2)
  expect(b.all('.proto-chip').map((c) => c.textContent)).toEqual(['Claude Waiting for room…×', 'Codex Waiting for room…×'])
  // The picks are the start of the next one.
  await b.click(b.q('.proto-bar button'))
  expect(b.all('.proto-pick')).toHaveLength(2)
  await b.done()
})

test('a change goes to the model you pick, from the version on show', async () => {
  const p = proto({ artifact: page(2), runs: [run({}), run({ id: 'r2', model: 'codex', version: 2, base: 1 })] })
  const b = await mount([{ ...p }], () => p)
  await b.pick('.proto-frame')
  expect(b.q('.proto-versions span')!.textContent).toBe('v2 of 2')
  expect(b.q('.proto-card .mp-chip')!.textContent).toBe('Codex')
  await b.click(b.q('.proto-versions button'))
  expect(b.q('.proto-by')!.textContent).toContain('Opus')
  await b.click(b.q('.proto-agents [aria-label=Cursor]'))
  await b.type('sell tea')
  await b.enter()
  expect(b.calls).toEqual([['POST', '/v1/prototypes/p1/change', { prompt: 'sell tea', model: 'cursor', version: 1 }]])
  await b.done()
})

test('while one is drawn its page shows with nothing running in it, and it can be stopped', async () => {
  const going = proto({ artifact: undefined, runs: [run({ state: 'writing', version: undefined })] })
  const b = await mount([going])
  await b.emit({ type: 'prototype_draft', id: 'p1', run: 'r1', at: 0, append: '<h1>Hi' })
  const frame = b.q('.proto-frame iframe')!
  expect(frame.getAttribute('sandbox')).toBe('')
  expect(frame.getAttribute('srcdoc')).toContain('<h1>Hi')
  await b.click(b.q('.proto-stop'))
  expect(b.calls[0]!.slice(0, 2)).toEqual(['POST', '/v1/prototypes/p1/stop'])
  await b.done()
})

test('one that failed says why and tries again as it was asked', async () => {
  const b = await mount([proto({ artifact: undefined, runs: [run({ model: 'cursor', state: 'failed', error: 'signed out', version: undefined })] })], () => proto())
  expect(b.q('.proto-why')!.textContent).toBe('Cursor failed: signed out')
  await b.click(b.q('.proto-chip button'))
  expect(b.calls).toEqual([['POST', '/v1/prototypes/p1/change', { prompt: 'a cafe', model: 'cursor', version: undefined }]])
  await b.done()
})

test('deleting asks first, in the card', async () => {
  const b = await mount([proto()])
  await b.pick('.proto-frame')
  await b.click(b.q('.proto-card [aria-label=Delete]'))
  expect(b.calls).toEqual([])
  await b.click(b.q('.proto-leave .danger'))
  expect(b.calls[0]!.slice(0, 2)).toEqual(['DELETE', '/v1/prototypes/p1'])
  expect(b.all('.proto')).toHaveLength(0)
  await b.done()
})

test('Play opens it full size with its source, and Esc goes back to the board', async () => {
  const b = await mount([proto()])
  await b.click(b.q('.proto-play'))
  expect(b.q('.proto-player iframe')!.getAttribute('sandbox')).toBe('allow-scripts')
  await b.click(b.all('.proto-player [role=radio]')[1]!)
  expect(b.q('.proto-player pre')!.textContent).toBe('<h1>Cafe</h1>')
  await act(async () => void b.q('.proto-player')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
  expect(b.q('.proto-player')).toBeNull()
  expect(b.q('.proto-board')).not.toBeNull()
  await b.done()
})
