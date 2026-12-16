import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from 'bun:test'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { Bridge } from '../lib/bridge.ts'
import type { WorkspaceView } from '../lib/types.ts'
import { WorkspaceSettings } from './WorkspaceSettings.tsx'

// Settings › Workspaces › Crew map (C8): the tab the Crew tab's link opens,
// the Crew on switch, and the map with its stages.

beforeAll(() => {
  GlobalRegistrator.register()
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})
afterAll(() => GlobalRegistrator.unregister())

const ws = (crew: boolean) => ({ n: 2, name: 'shop', dir: null, repos: [], context: '', env_keys: [], mates: [], crew }) as unknown as WorkspaceView
const MAP = {
  workspace: 2,
  text: 'x',
  stored: false,
  stages: [{ stage: 'review', role: 'review', in: null, out: null, to: [{ stage: 'end', when: null, guard: 'pr_open, ci_green' }], split: { subagent: null, helper: null, mate: null } }],
  error: null,
  warnings: [],
  roles: ['review'],
}

function fakeTtyld(crew: boolean) {
  const sent: [string, string, unknown][] = []
  const bridge = {
    api: (method: string, path: string, body?: unknown) => {
      if (method === 'GET') {
        if (path === '/v1/workspaces') return Promise.resolve([ws(crew)])
        if (path === '/v1/mates' || path === '/v1/routines') return Promise.resolve([])
        if (path === '/v1/workspaces/2/crew/map') return Promise.resolve(MAP)
        if (path.startsWith('/v1/crew/debug')) return Promise.resolve({ crew, stages: [], queue: [], warnings: [] })
        return Promise.reject(new Error('not here'))
      }
      // The map tab's read-only scan (#785) isn't a change.
      if (path.endsWith('/crew/map/scan')) return Promise.reject(new Error('not here'))
      sent.push([method, path, body])
      return Promise.resolve({ workspace: ws((body as { crew: boolean }).crew), restarted: [], pending: [] })
    },
    onEvent: () => () => {},
    onConnection: () => () => {},
    showManage: async () => {},
  } as unknown as Bridge
  return { bridge, sent }
}

let host: HTMLElement
let root: Root
beforeEach(() => {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
})
const settle = () => act(() => new Promise((r) => setTimeout(r, 20)))
const tabs = () => [...host.querySelectorAll('.set-ws-tabs [role="tab"]')].map((b) => [b.textContent, b.getAttribute('aria-selected')])

test('a saved workspace has General and Crew map tabs; General is first', async () => {
  const { bridge } = fakeTtyld(true)
  await act(async () => root.render(<WorkspaceSettings bridge={bridge} workspace={2} setWorkspace={() => {}} />))
  await settle()
  expect(tabs()).toEqual([
    ['General', 'true'],
    ['Crew map', 'false'],
    ['Routines', 'false'],
  ])
  expect(host.querySelector('input[aria-label="Name"]')).not.toBeNull()
  expect(host.querySelector('.crew-map')).toBeNull()
})

test("the Crew tab's link opens the Crew map tab, with the map and its guards", async () => {
  const { bridge } = fakeTtyld(true)
  await act(async () => root.render(<WorkspaceSettings bridge={bridge} workspace={2} setWorkspace={() => {}} section={{ name: 'crew', at: 1 }} />))
  await settle()
  expect(tabs()[1]).toEqual(['Crew map', 'true'])
  expect(host.querySelector('input[aria-label="Name"]')).toBeNull()
  expect(host.querySelector('[aria-label="Crew on"]')!.getAttribute('aria-checked')).toBe('true')
  const edge = host.querySelector('.crew-map-edges li')!
  expect([...edge.querySelectorAll('code')].map((c) => c.textContent)).toEqual(['pr_open', 'ci_green'])
  expect(edge.textContent).toContain('Done')
})

test('the Crew on switch turns Crew on for the workspace', async () => {
  const { bridge, sent } = fakeTtyld(false)
  await act(async () => root.render(<WorkspaceSettings bridge={bridge} workspace={2} setWorkspace={() => {}} section={{ name: 'crew', at: 1 }} />))
  await settle()
  expect(host.textContent).toContain('Crew is off here')
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Crew on"]')!.click())
  await settle()
  expect(sent).toEqual([['PUT', '/v1/workspaces/2', { crew: true }]])
  expect(host.querySelector('[aria-label="Crew on"]')!.getAttribute('aria-checked')).toBe('true')
})

test('the Routines tab lists this workspace\'s routines with a New routine button', async () => {
  const { bridge } = fakeTtyld(true)
  await act(async () => root.render(<WorkspaceSettings bridge={bridge} workspace={2} setWorkspace={() => {}} />))
  await settle()
  const tab = [...host.querySelectorAll<HTMLButtonElement>('.set-ws-tabs [role="tab"]')].find((b) => b.textContent === 'Routines')!
  await act(async () => tab.click())
  await settle()
  expect(tabs()[2]).toEqual(['Routines', 'true'])
  expect(host.querySelector('input[aria-label="Name"]')).toBeNull()
  expect(host.textContent).toContain('New routine')
})
