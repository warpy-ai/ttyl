import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from 'bun:test'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { Bridge } from '../lib/bridge.ts'
import type { WorkspaceView } from '../lib/types.ts'
import { WorkspaceSettings } from './WorkspaceSettings.tsx'

// Settings › Workspaces › Crew map: the tab the Crew tab's link opens, the
// Crew on switch, and a link to the map in the Project home's Map tab (H6).

beforeAll(() => {
  GlobalRegistrator.register()
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})
afterAll(() => GlobalRegistrator.unregister())

const ws = (crew: boolean) => ({ n: 2, name: 'shop', dir: null, repos: [], context: '', env_keys: [], mates: [], crew }) as unknown as WorkspaceView
function fakeTtyld(crew: boolean) {
  const sent: [string, string, unknown][] = []
  const shown: string[] = []
  const bridge = {
    api: (method: string, path: string, body?: unknown) => {
      if (method === 'GET') {
        if (path === '/v1/workspaces') return Promise.resolve([ws(crew)])
        if (path === '/v1/mates' || path === '/v1/routines') return Promise.resolve([])
        return Promise.reject(new Error('not here'))
      }
      sent.push([method, path, body])
      return Promise.resolve({ workspace: ws((body as { crew: boolean }).crew), restarted: [], pending: [] })
    },
    onEvent: () => () => {},
    onConnection: () => () => {},
    showManage: async () => {},
    setWorkspace: async (n: number) => void shown.push(`workspace ${n}`),
    showCrew: async (run: string | null, tab: string) => void shown.push(`home ${run} ${tab}`),
    hideManage: async () => void shown.push('settings closed'),
  } as unknown as Bridge
  return { bridge, sent, shown }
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

test('a saved workspace has General, Crew map, Routines and Sessions tabs; General is first', async () => {
  const { bridge } = fakeTtyld(true)
  await act(async () => root.render(<WorkspaceSettings bridge={bridge} workspace={2} setWorkspace={() => {}} />))
  await settle()
  expect(tabs()).toEqual([
    ['General', 'true'],
    ['Crew map', 'false'],
    ['Routines', 'false'],
    ['Sessions', 'false'],
  ])
  expect(host.querySelector('input[aria-label="Name"]')).not.toBeNull()
  expect(host.querySelector('.crew-map')).toBeNull()
})

test("the Crew tab's link opens the Crew map tab, whose link opens the map in that workspace's home", async () => {
  const { bridge, shown } = fakeTtyld(true)
  await act(async () => root.render(<WorkspaceSettings bridge={bridge} workspace={2} setWorkspace={() => {}} section={{ name: 'crew', at: 1 }} />))
  await settle()
  expect(tabs()[1]).toEqual(['Crew map', 'true'])
  expect(host.querySelector('input[aria-label="Name"]')).toBeNull()
  expect(host.querySelector('[aria-label="Crew on"]')!.getAttribute('aria-checked')).toBe('true')
  // No copy of the map here: it lives in the home.
  expect(host.querySelector('.crew-map')).toBeNull()
  await act(async () => [...host.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === 'Open the crew map')!.click())
  await settle()
  expect(shown).toEqual(['workspace 2', 'home null map', 'settings closed'])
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
