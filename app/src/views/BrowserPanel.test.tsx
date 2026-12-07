import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Bridge } from '../lib/bridge.ts'
import type { BrowserIn, BrowserOut } from '../lib/browser.ts'
import { BrowserPanel } from './BrowserPanel.tsx'

// The panel against a stand-in for ttyld's browser view, in a page area
// 900x600 pixels.

beforeAll(() => {
  GlobalRegistrator.register()
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  globalThis.ResizeObserver = class {
    constructor(private cb: ResizeObserverCallback) {}
    observe(el: Element) {
      Object.defineProperty(el, 'clientWidth', { value: 900 })
      Object.defineProperty(el, 'clientHeight', { value: 600 })
      this.cb([], this as unknown as ResizeObserver)
    }
    unobserve() {}
    disconnect() {}
  }
})
afterAll(() => GlobalRegistrator.unregister())

test('the panel sends its size with no page open, once ttyld answers', async () => {
  let deliver: (m: BrowserOut | null) => void = () => {}
  const sent: BrowserIn[] = []
  const bridge = {
    browserAttach: (_ws: number, on: (m: BrowserOut | null) => void) => ((deliver = on), () => {}),
    browserSend: (_ws: number, m: BrowserIn) => void sent.push(m),
  } as unknown as Bridge
  const root = createRoot(document.body.appendChild(document.createElement('div')))
  await act(async () => root.render(<BrowserPanel bridge={bridge} n={1} ringed={false} mates={[]} />))
  await act(() => new Promise((r) => setTimeout(r, 200)))
  expect(sent).toEqual([])

  await act(async () => deliver({ kind: 'page', tab: null, tabs: [] }))
  await act(() => new Promise((r) => setTimeout(r, 200)))
  expect(sent).toEqual([{ kind: 'size', w: 900, h: 600 }])
  act(() => root.unmount())
})

/** The panel on a page at localhost:3000, and what it sent ttyld. */
async function onAPage() {
  let deliver: (m: BrowserOut | null) => void = () => {}
  const sent: BrowserIn[] = []
  const bridge = {
    browserAttach: (_ws: number, on: (m: BrowserOut | null) => void) => ((deliver = on), () => {}),
    browserSend: (_ws: number, m: BrowserIn) => void sent.push(m),
  } as unknown as Bridge
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  await act(async () => root.render(<BrowserPanel bridge={bridge} n={1} ringed={false} mates={[]} />))
  await act(async () => deliver({ kind: 'page', tab: 't1', tabs: [{ id: 't1', title: 'App', url: 'http://localhost:3000/a' }], url: 'http://localhost:3000/a', title: 'App' } as BrowserOut))
  return { host, sent, done: () => act(() => root.unmount()) }
}

test('one click on the address puts the caret in it', async () => {
  const { host, done } = await onAPage()
  await act(async () => (host.querySelector('.browser-url') as HTMLButtonElement).click())
  const input = host.querySelector('.browser-address input')
  expect(input).not.toBeNull()
  expect(document.activeElement).toBe(input)
  done()
})

test('a button let go outside the page still lets go in the browser', async () => {
  const { host, sent, done } = await onAPage()
  const img = host.querySelector('img.browser-frame')!
  await act(async () => void img.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, clientX: 10, clientY: 10 })))
  await act(async () => void document.body.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0, clientX: 2000, clientY: 10 })))
  const mouse = sent.filter((m) => m.kind === 'mouse').map((m) => (m as { action: string }).action)
  expect(mouse).toEqual(['down', 'up'])

  // A click elsewhere in the app sends nothing.
  await act(async () => void document.body.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0 })))
  expect(sent.filter((m) => m.kind === 'mouse').length).toBe(2)
  done()
})

test('the wheel scrolls the page once one arrives after the panel opens, and after its tab closes and another opens', async () => {
  let deliver: (m: BrowserOut | null) => void = () => {}
  const sent: BrowserIn[] = []
  const bridge = {
    browserAttach: (_ws: number, on: (m: BrowserOut | null) => void) => ((deliver = on), () => {}),
    browserSend: (_ws: number, m: BrowserIn) => void sent.push(m),
  } as unknown as Bridge
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  await act(async () => root.render(<BrowserPanel bridge={bridge} n={1} ringed={false} mates={[]} />))
  const page = (tab: string | null) =>
    act(async () =>
      deliver(
        (tab
          ? { kind: 'page', tab, tabs: [{ id: tab, title: 'App', url: 'http://localhost:3000/a' }], url: 'http://localhost:3000/a', title: 'App' }
          : { kind: 'page', tab: null, tabs: [] }) as BrowserOut,
      ),
    )
  const scroll = () => act(() => void host.querySelector('img.browser-frame')!.dispatchEvent(new WheelEvent('wheel', { deltaY: 120, bubbles: true, cancelable: true })))
  const wheels = () => sent.filter((m) => m.kind === 'wheel').length

  await page('t1')
  await scroll()
  expect(wheels()).toBe(1)

  await page(null)
  await page('t2')
  await scroll()
  expect(wheels()).toBe(2)
  act(() => root.unmount())
})
