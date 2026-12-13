import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import type { Shell } from '../lib/bridge.ts'

// The router chat: the owner's line shows at once with the router thinking,
// the answer replaces it; a failed call says why and gives the words back.

beforeAll(() => {
  GlobalRegistrator.register({ url: 'http://localhost:5173/' })
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})
afterAll(() => GlobalRegistrator.unregister())

const tick = () => act(async () => void (await new Promise((r) => setTimeout(r, 10))))

async function mount(bridge: Shell) {
  const { RouterChat } = await import('./RouterChat.tsx')
  const el = document.createElement('div')
  document.body.appendChild(el)
  const root = createRoot(el)
  await act(async () => root.render(createElement(RouterChat, { bridge, workspace: 2 })))
  await tick()
  return { el, done: () => act(async () => (root.unmount(), el.remove())) }
}

/** happy-dom fires no React onChange for a textarea: call the prop directly. */
function type(el: HTMLElement, value: string) {
  const ta = el.querySelector('textarea')!
  const key = Object.keys(ta).find((k) => k.startsWith('__reactProps$'))!
  act(() => (ta as unknown as Record<string, { onChange: (e: unknown) => void }>)[key].onChange({ target: { value } }))
}

const texts = (el: HTMLElement) => [...el.querySelectorAll('.router-line .router-text')].map((p) => p.textContent)

test('says a line: shows it at once, then the router answer', async () => {
  let answer!: (v: unknown) => void
  const calls: [string, string, unknown][] = []
  const bridge = {
    api: (m: string, path: string, body?: unknown) => {
      calls.push([m, path, body])
      if (m === 'GET') return Promise.resolve({ workspace: 2, messages: [] })
      return new Promise((r) => (answer = r))
    },
  } as unknown as Shell
  const { el, done } = await mount(bridge)
  expect(el.textContent).toContain('Ask the router for work')
  type(el, '  where is the dock fix? ')
  await act(async () => el.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
  expect(calls[1]).toEqual(['POST', '/v1/workspaces/2/router/chat', { text: 'where is the dock fix?' }])
  expect(texts(el)).toEqual(['where is the dock fix?'])
  expect(el.textContent).toContain('The router is thinking…')
  expect(el.querySelector('textarea')!.value).toBe('')
  await act(async () =>
    answer({
      workspace: 2,
      messages: [
        { id: 'a', role: 'owner', text: 'where is the dock fix?', tasks: [], created_at: 1 },
        { id: 'b', role: 'router', text: 'r_x is in review.', tasks: [], created_at: 2 },
      ],
    }),
  )
  await tick()
  expect(texts(el)).toEqual(['where is the dock fix?', 'r_x is in review.'])
  expect(el.textContent).not.toContain('thinking')
  await done()
})

test('a failed call shows the error and gives the words back', async () => {
  const bridge = {
    api: (m: string) => (m === 'GET' ? Promise.resolve({ workspace: 2, messages: [] }) : Promise.reject(new Error('workspace 2 has no crew'))),
  } as unknown as Shell
  const { el, done } = await mount(bridge)
  type(el, 'ship it')
  await act(async () => el.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
  await tick()
  expect(el.querySelector('.router-error')!.textContent).toBe('workspace 2 has no crew')
  expect(el.querySelector('textarea')!.value).toBe('ship it')
  expect(texts(el)).toEqual([])
  await done()
})

test('a slow first load does not overwrite a newer answer', async () => {
  let load!: (v: unknown) => void
  const bridge = {
    api: (m: string) =>
      m === 'GET'
        ? new Promise((r) => (load = r))
        : Promise.resolve({ workspace: 2, messages: [{ id: 'n', role: 'router', text: 'newer', tasks: [], created_at: 2 }] }),
  } as unknown as Shell
  const { el, done } = await mount(bridge)
  type(el, 'hi')
  await act(async () => el.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
  await tick()
  await act(async () => load({ workspace: 2, messages: [{ id: 'o', role: 'router', text: 'older', tasks: [], created_at: 1 }] }))
  await tick()
  expect(texts(el)).toEqual(['newer'])
  await done()
})
