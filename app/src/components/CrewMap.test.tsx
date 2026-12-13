import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import type { Bridge } from '../lib/bridge.ts'
import type { CrewBoard } from '../lib/crew.ts'
import type { CrewMapFile } from '../lib/crewMap.ts'

// The Crew tab's Map view (#581): the map as written, an editor whose
// drafts ttyld checks as they change, a Save that only works on a valid
// draft, and a two-click reset to the default.

beforeAll(() => {
  GlobalRegistrator.register({ url: 'http://localhost:5173/' })
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})
afterAll(() => GlobalRegistrator.unregister())

const TEXT = 'stages:\n  build:\n    role: eng\n    split:\n      helper: long work\n    to:\n      - stage: end\n        when: done\n'
const file = (over: Partial<CrewMapFile> = {}): CrewMapFile => ({
  workspace: 1,
  text: TEXT,
  stored: true,
  stages: [{ stage: 'build', role: 'eng', in: null, out: null, to: [{ stage: 'end', when: 'done', guard: null }], split: { subagent: null, helper: 'long work', mate: null } }],
  error: null,
  warnings: [],
  roles: ['eng', 'pm', 'review'],
  ...over,
})

type Call = [string, string, unknown]
function bridgeWith(calls: Call[], checkError: (text: string) => string | null = () => null) {
  return {
    api: async (method: string, path: string, body?: { text: string }) => {
      calls.push([method, path, body])
      if (method === 'GET') return file()
      if (method === 'DELETE') return file({ stored: false, text: 'default', stages: [] })
      const error = checkError(body!.text)
      if (method === 'PUT' && error) throw new Error(error)
      return error ? file({ text: body!.text, stages: [], error }) : file({ text: body!.text })
    },
    onEvent: () => () => {},
  } as unknown as Bridge
}

const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 350))))

async function mount(bridge: Bridge, board: CrewBoard | null = null) {
  const { CrewMap } = await import('./CrewMap.tsx')
  const el = document.createElement('div')
  document.body.appendChild(el)
  const root = createRoot(el)
  await act(async () => root.render(createElement(CrewMap, { bridge, workspace: 1, board })))
  await settle()
  return { el, done: () => act(async () => (root.unmount(), el.remove())) }
}

const button = (el: HTMLElement, name: string) => [...el.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === name)!
const click = (b: HTMLElement) => act(async () => b.click())
// happy-dom doesn't raise React's onChange for text fields, so call the
// handler React put on the node with the value typed.
async function type(input: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const key = Object.keys(input).find((k) => k.startsWith('__reactProps'))!
  const props = (input as unknown as Record<string, { onChange: (e: unknown) => void }>)[key]
  await act(async () => props.onChange({ target: { value } }))
}

test('shows the map as written, stage by stage', async () => {
  const calls: Call[] = []
  const { el, done } = await mount(bridgeWith(calls))
  expect(calls[0]).toEqual(['GET', '/v1/workspaces/1/crew/map', undefined])
  expect(el.textContent).toContain("This project's own map.")
  const stage = el.querySelector('.crew-map-stage')!.textContent
  expect(stage).toContain('build')
  expect(stage).toContain(', when done')
  expect(stage).toContain('Split to Helper: long work')
  await done()
})

test('each stage shows its live counts, rework marked, once the board loads', async () => {
  const q = (run: string, kind: string) => ({ stage: 'build', role: 'eng', kind, run, from: '#1', task: 't', enqueued_at: 1 })
  const board: CrewBoard = {
    crew: true,
    stages: [{ stage: 'build', role: 'eng', mates: [{ mate_id: 'c_1', label: '#1', busy: true, run: 'r_a' }], queued: 2 }],
    queue: [q('r_b', 'rework'), q('r_c', 'new')],
    warnings: [],
  }
  const without = await mount(bridgeWith([]))
  expect(without.el.querySelector('.crew-map-live')).toBeNull()
  await without.done()
  const { el, done } = await mount(bridgeWith([]), board)
  const live = el.querySelector('.crew-map-live')!
  expect(live.textContent).toBe('1 running')
  // A square per queued run, by kind, rework first as the queue drains it.
  expect([...live.querySelectorAll('.crew-sq')].map((q) => [q.className, q.getAttribute('title')])).toEqual([
    ['crew-sq rework', 'r_b · rework, goes first'],
    ['crew-sq new', 'r_c · new'],
  ])
  expect(live.querySelector('.on')!.getAttribute('title')).toBe('r_a')
  // The legend explains the squares; the mate shows as its label without a view.
  expect([...el.querySelectorAll('.crew-map-legend span')].map((s) => s.textContent?.trim())).toEqual(['rework, goes first', 'needed by another run', 'new'])
  expect(el.querySelector('.crew-map-mates')!.textContent).toBe('#1')
  await done()
})

test('a form edit is checked by ttyld, then saved with PUT', async () => {
  const calls: Call[] = []
  const { el, done } = await mount(bridgeWith(calls))
  await click(button(el, 'Edit map'))
  expect(button(el, 'Save').disabled).toBe(true)
  await type(el.querySelector<HTMLInputElement>('input[aria-label="When"]')!, 'all green')
  await settle()
  const sent = TEXT.replace('when: done', 'when: all green')
  expect(calls.at(-1)).toEqual(['POST', '/v1/workspaces/1/crew/map/check', { text: sent }])
  expect(el.textContent).toContain('Looks good.')
  await click(button(el, 'Save'))
  expect(calls.at(-1)).toEqual(['PUT', '/v1/workspaces/1/crew/map', { text: sent }])
  expect(el.querySelector('.crew-map-edit')).toBeNull()
  await done()
})

test('a broken raw draft shows the error, blocks Save and the form', async () => {
  const calls: Call[] = []
  const { el, done } = await mount(bridgeWith(calls, (t) => (t.includes('nobody') ? 'stage `build` uses unknown role `nobody`' : null)))
  await click(button(el, 'Edit map'))
  await click(button(el, 'Raw file'))
  await type(el.querySelector<HTMLTextAreaElement>('textarea')!, TEXT.replace('role: eng', 'role: nobody'))
  await settle()
  expect(el.querySelector('.crew-map-error')!.textContent).toBe('stage `build` uses unknown role `nobody`')
  expect(button(el, 'Save').disabled).toBe(true)
  expect(button(el, 'Form').disabled).toBe(true)
  expect(calls.some(([m]) => m === 'PUT')).toBe(false)
  await done()
})

test('reset to default takes a second click', async () => {
  const calls: Call[] = []
  const { el, done } = await mount(bridgeWith(calls))
  await click(button(el, 'Reset to default'))
  expect(calls.some(([m]) => m === 'DELETE')).toBe(false)
  await click(button(el, 'Click again to reset'))
  expect(calls.at(-1)).toEqual(['DELETE', '/v1/workspaces/1/crew/map', undefined])
  expect(el.textContent).toContain('The default map: pm, eng, review.')
  await done()
})
