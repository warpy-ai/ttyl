import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Bridge } from '../lib/bridge.ts'
import type { PageEvent, Pages, Rect } from '../lib/pages.ts'
import type { MateView } from '../lib/types.ts'
import { BrowserSurface } from './BrowserSurface.tsx'

// The surface against a stand-in for the app's native pages, its spot
// 400x500 points at 600,80 in the window.

beforeAll(() => {
  GlobalRegistrator.register()
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  localStorage.clear()
  const real = HTMLElement.prototype.getBoundingClientRect
  HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
    return this.classList.contains('bsurf-page') ? ({ left: 600, top: 80, right: 1000, bottom: 580, width: 400, height: 500, x: 600, y: 80 } as DOMRect) : real.call(this)
  }
  document.elementFromPoint = () => null
})
afterAll(() => GlobalRegistrator.unregister())

const frames = () => act(() => new Promise((r) => setTimeout(r, 60)))

function fakePages() {
  const calls: string[] = []
  let emit: (e: PageEvent) => void = () => {}
  const r = (x: Rect) => `${x.x},${x.y} ${x.w}x${x.h}`
  const pages: Pages = {
    open: async (id, url, x) => void calls.push(`open ${id} ${url} ${r(x)}`),
    place: async (id, x) => void calls.push(`place ${id} ${r(x)}`),
    hide: async (id) => void calls.push(`hide ${id}`),
    navigate: async (id, url) => void calls.push(`navigate ${id} ${url}`),
    go: async (id, to) => void calls.push(`go ${id} ${to}`),
    close: async (id) => void calls.push(`close ${id}`),
    screenshot: async (id) => void calls.push(`screenshot ${id}`),
    onEvent: (cb) => ((emit = cb), () => {}),
  }
  return { pages, calls, emit: (e: PageEvent) => emit(e) }
}

function type(input: HTMLInputElement, value: string) {
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  set.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
  input.dispatchEvent(new Event('change', { bubbles: true }))
}

test('a new tab waits for an address, then lays its page over the spot', async () => {
  const f = fakePages()
  const bridge = { pages: f.pages, openUrl: async () => {}, copyText: async () => {}, api: async () => ({ tabs: [] }) } as unknown as Bridge
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  await act(async () => root.render(<BrowserSurface bridge={bridge} mate="m1" tab="surface:browser" n={1} mates={[]} />))
  await frames()
  expect(f.calls).toEqual([])
  expect(host.textContent).toContain('Type an address above')

  const input = host.querySelector<HTMLInputElement>('.browser-address input')!
  await act(async () => type(input, 'localhost:3000'))
  await act(async () => void input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })))
  await frames()
  const id = f.calls[0]!.split(' ')[1]!
  expect(f.calls).toEqual([`navigate ${id} http://localhost:3000/`, `open ${id} http://localhost:3000/ 600,80 400x500`])

  await act(async () => f.emit({ kind: 'title', id, title: 'My app' }))
  expect(host.querySelector('.bsurf-tab.on .bsurf-name')!.textContent).toBe('My app')

  // A link that wanted a new window opens as the next tab, in front.
  await act(async () => f.emit({ kind: 'popup', id, url: 'https://example.com/' }))
  await frames()
  expect(host.querySelectorAll('.bsurf-tab').length).toBe(2)
  const second = f.calls.at(-1)!.split(' ')[1]!
  expect(f.calls.slice(-2)).toEqual([`hide ${id}`, `open ${second} https://example.com/ 600,80 400x500`])

  await act(async () => root.unmount())
  expect(f.calls.at(-1)).toBe(`hide ${second}`)
})

test('a mate\'s browser_open tab shows in the strip, and the screenshot button fires', async () => {
  const f = fakePages()
  const calls: string[] = []
  const bridge = {
    pages: f.pages,
    openUrl: async () => {},
    copyText: async () => {},
    api: async (method: string, path: string) => (calls.push(`${method} ${path}`), { tabs: [{ id: 'bt1', title: 'A shared page', url: 'https://example.com/shared', owner: '#1 eng', owner_id: 'm1' }] }),
  } as unknown as Bridge
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  const mates = [{ id: 'm1', name: 'Eng', slot: 2 } as unknown as MateView]
  await act(async () => root.render(<BrowserSurface bridge={bridge} mate="m2" tab="surface:browser" n={3} mates={mates} />))
  await frames()
  expect(calls).toEqual(['GET /v1/workspaces/3/browser/tabs'])
  const shared = host.querySelector<HTMLElement>('.bsurf-tab.shared')!
  expect(shared.textContent).toContain('A shared page')

  await act(async () => void shared.click())
  await frames()
  const id = f.calls.at(-1)!.split(' ')[1]!
  expect(f.calls.at(-1)).toBe(`open ${id} https://example.com/shared 600,80 400x500`)

  const shot = host.querySelector<HTMLButtonElement>('button[title="Screenshot"]')!
  expect(shot.disabled).toBe(false)
  await act(async () => void shot.click())
  await frames()
  expect(f.calls.at(-1)).toBe(`screenshot ${id}`)

  await act(async () => root.unmount())
})

test('the browser demo has no native pages and says so', async () => {
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  await act(async () => root.render(<BrowserSurface bridge={{ pages: null, api: async () => ({ tabs: [] }) } as unknown as Bridge} mate="m2" tab="surface:browser" n={1} mates={[]} />))
  expect(host.textContent).toContain('Pages open here in the ttyl app.')
  await act(async () => root.unmount())
})
