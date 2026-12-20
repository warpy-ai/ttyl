import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { act } from 'react'
import { createRoot, isolate } from '../lib/testing.ts'
import type { Bridge } from '../lib/bridge.ts'
import type { WorkspaceView } from '../lib/types.ts'
import { WorkspaceSettings } from './WorkspaceSettings.tsx'

// Settings › Workspaces as QSetWorkspaces and R6 draw it: the tabs head the
// card they switch.

beforeAll(() => {
  GlobalRegistrator.register()
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})
afterAll(() => GlobalRegistrator.unregister())
isolate()

const ws = { n: 2, name: 'shop', dir: '~/code/shop', repos: [], context: '', env_keys: [], mates: [], crew: true } as unknown as WorkspaceView
const bridge = {
  api: (method: string, path: string) => {
    if (method !== 'GET') return Promise.reject(new Error('read only'))
    if (path === '/v1/workspaces') return Promise.resolve([ws])
    if (path === '/v1/mates' || path === '/v1/routines') return Promise.resolve([])
    return Promise.reject(new Error('not here'))
  },
  onEvent: () => () => {},
  onConnection: () => () => {},
} as unknown as Bridge

const settle = () => act(() => new Promise((r) => setTimeout(r, 20)))

test('on every tab the tabs sit at the top of the card they switch', async () => {
  const host = document.body.appendChild(document.createElement('div'))
  await act(async () => createRoot(host).render(<WorkspaceSettings bridge={bridge} workspace={2} setWorkspace={() => {}} />))
  await settle()
  const card = () => host.querySelector('[role="tablist"]')!.closest('.set-card')!
  expect(card().querySelector('input[aria-label="Name"]')).not.toBeNull()
  for (const [tab, inside] of [
    ['Crew map', 'Open the crew map'],
    ['Routines', 'New routine'],
  ]) {
    await act(async () => [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((b) => b.textContent === tab)!.click())
    await settle()
    expect(card().firstElementChild!.contains(host.querySelector('[role="tablist"]'))).toBe(true)
    expect(card().textContent).toContain(inside)
  }
})
