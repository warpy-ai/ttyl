import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, expect, test } from 'bun:test'
import type { Bridge } from '../lib/bridge.ts'
import type { HomeTab } from '../lib/home.ts'
import { setPlatformForTests } from '../lib/keys.ts'
import type { DaemonState } from '../lib/store.ts'
import type { WorkspaceView } from '../lib/types.ts'

// The Project home (H0): the header with the Captain line, six tabs that ⌥1–6
// and ⌃Tab reach, Esc back to the boxes, and a resting home that keeps no keys.

// The DOM comes up before React loads, so react-dom wires the field's input events.
GlobalRegistrator.register({ url: 'http://localhost:5173/' })
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
setPlatformForTests('mac')
const { act, createElement } = await import('react')
const { createRoot } = await import('react-dom/client')
const { ProjectHome } = await import('./ProjectHome.tsx')
afterAll(() => GlobalRegistrator.unregister())

const state = {
  mates: [
    { id: 'pm', number: 1, name: 'pm', workspace: 1, model: 'opus', status: 'waiting' },
    { id: 'eng', number: 2, name: 'eng', workspace: 1, model: 'codex', status: 'working' },
    { id: 'other', number: 1, name: 'site', workspace: 2, model: 'opus', status: 'waiting' },
  ],
  helpers: [],
} as unknown as DaemonState
const ws = { n: 1, name: 'ttyl', dir: '~/ttyl', dirs: ['~/ttyl'], worktrees: true, crew: true, repos: [], context: '', env_keys: [], mates: ['pm', 'eng'] } as WorkspaceView

async function mount(tab: HomeTab, opts: { resting?: boolean } = {}) {
  const calls: string[] = []
  const bridge = {
    api: async (m: string, path: string, body?: { text?: string }) => {
      if (m === 'POST') calls.push(`POST ${path} ${body?.text}`)
      if (path.startsWith('/v1/crew/debug')) return { crew: true, events: [], last_seq: 0, warnings: [], stages: [], queue: [] }
      return {}
    },
    showCrew: async (run: string | null, to?: HomeTab) => void calls.push(`home ${run} ${to}`),
    hideCrew: async () => void calls.push('hide'),
    focusBar: async () => void calls.push('bar'),
    showRouter: () => void calls.push('captain'),
    showProject: async () => void calls.push('project'),
    openBox: async (id: string) => void calls.push(`open ${id}`),
    onEvent: () => () => {},
  } as unknown as Bridge
  const el = document.createElement('div')
  document.body.append(el)
  const root = createRoot(el)
  await act(async () => root.render(createElement(ProjectHome, { bridge, state, workspace: 1, ws, name: 'ttyl', tab, resting: opts.resting })))
  return { el, calls, done: () => act(() => root.unmount()) }
}

const key = (target: EventTarget, init: KeyboardEventInit) => act(async () => void target.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })))

test('the header: the name, this project’s mates only, where it runs, and the six tabs', async () => {
  const { el, done } = await mount('threads')
  expect(el.querySelector('h1')!.textContent).toBe('ttyl')
  expect(el.querySelectorAll('.home-face')).toHaveLength(2)
  expect(el.querySelector('.home-meta')!.textContent).toBe('~/ttylWorktreesCrew on')
  expect([...el.querySelectorAll('.home-tabs [role=tab]')].map((b) => b.textContent)).toEqual(['Activity', 'Threads', 'Graph', 'Lanes', 'Board', 'Map'])
  expect(el.querySelector('[aria-selected=true]')!.textContent).toBe('Threads')
  expect(el.querySelector('.home-next')!.textContent).toContain('Coming next')
  done()
})

test('⌥3 and ⌃Tab move between tabs; Esc goes back to the boxes', async () => {
  const { el, calls, done } = await mount('threads')
  const home = el.querySelector('.project-home')!
  await key(home, { key: '3', code: 'Digit3', altKey: true })
  await key(window, { key: 'Tab', code: 'Tab', ctrlKey: true })
  await key(window, { key: 'Tab', code: 'Tab', ctrlKey: true, shiftKey: true })
  await key(window, { key: 'Escape', code: 'Escape' })
  expect(calls).toEqual(['home null graph', 'home null graph', 'home null activity', 'hide', 'bar'])
  done()
})

test('a resting home leaves Esc to the bar', async () => {
  const { calls, done } = await mount('graph', { resting: true })
  await key(window, { key: 'Escape', code: 'Escape' })
  expect(calls).toEqual([])
  done()
})

test('the Captain line says it in the Captain’s chat and opens it', async () => {
  const { el, calls, done } = await mount('threads')
  const field = el.querySelector<HTMLInputElement>('.home-ask input')!
  await act(async () => {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    set.call(field, 'ship the share limit')
    field.dispatchEvent(new Event('input', { bubbles: true }))
    field.dispatchEvent(new Event('change', { bubbles: true }))
  })
  expect(field.value).toBe('ship the share limit')
  await act(async () => void el.querySelector<HTMLFormElement>('.home-ask')!.requestSubmit())
  expect(calls).toEqual(['POST /v1/workspaces/1/router/chat ship the share limit', 'captain'])
  done()
})

test('Threads points at the roster, backlog and sessions until its tab lands', async () => {
  const { el, calls, done } = await mount('threads')
  await act(async () => void el.querySelector<HTMLButtonElement>('.home-next .btn')!.click())
  expect(calls).toEqual(['project'])
  done()
})
