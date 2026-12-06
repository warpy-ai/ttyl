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
