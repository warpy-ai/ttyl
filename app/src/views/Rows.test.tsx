import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { act, createRef } from 'react'
import { createRoot } from 'react-dom/client'
import type { MessageView } from '../lib/types.ts'

// A long conversation keeps a bounded number of rows in the page (#410).

beforeAll(() => {
  GlobalRegistrator.register()
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})
afterAll(() => GlobalRegistrator.unregister())

test('a long conversation renders the rows near the view, not all of them', async () => {
  const { Rows } = await import('./Box.tsx')
  const messages = Array.from({ length: 2000 }, (_, i) => ({ id: `m${i}`, role: i % 2 ? 'mate' : 'user', text: `message ${i}`, created_at: i }) as MessageView)
  const scroller = document.createElement('div')
  // happy-dom has no layout: a 600px box.
  Object.defineProperty(scroller, 'clientHeight', { get: () => 600 })
  Object.defineProperty(scroller, 'clientWidth', { get: () => 400 })
  Object.defineProperty(scroller, 'offsetHeight', { get: () => 600 })
  scroller.getBoundingClientRect = () => ({ x: 0, y: 0, top: 0, left: 0, right: 400, bottom: 600, width: 400, height: 600, toJSON() {} })
  // Every row renders 40px tall.
  const offset = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight')!
  Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
    configurable: true,
    get(this: HTMLElement) {
      return this.classList.contains('msg-row') ? 40 : offset.get!.call(this)
    },
  })
  document.body.append(scroller)
  const ref = { current: scroller }
  const handle = createRef<import('./Box.tsx').RowsHandle>()
  const root = createRoot(scroller)
  try {
    await act(async () => root.render(<Rows messages={messages} scroller={ref} handle={handle}>{(i) => <div className="msg">{messages[i]!.text}</div>}</Rows>))
    const rows = () => scroller.querySelectorAll('.msg-row').length
    expect(rows()).toBeGreaterThan(0)
    expect(rows()).toBeLessThan(40)
    expect(scroller.textContent).toContain('message 0')
    // Jumping to the end brings the newest in, still bounded.
    await act(async () => handle.current!.scrollToIndex(1999, { align: 'end' }))
    await act(async () => void (await new Promise((r) => setTimeout(r, 50))))
    expect(rows()).toBeLessThan(40)
  } finally {
    await act(async () => root.unmount())
    scroller.remove()
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', offset)
  }
})

test('a hidden box (every row 0px tall) renders a few of the newest rows', async () => {
  const { Rows } = await import('./Box.tsx')
  const messages = Array.from({ length: 2000 }, (_, i) => ({ id: `m${i}`, role: 'mate', text: `message ${i}`, created_at: i }) as MessageView)
  const scroller = document.createElement('div')
  document.body.append(scroller)
  const root = createRoot(scroller)
  await act(async () => root.render(<Rows messages={messages} scroller={{ current: scroller }} handle={createRef()}>{(i) => <div>{messages[i]!.text}</div>}</Rows>))
  expect(scroller.querySelectorAll('.msg-row').length).toBeLessThan(40)
  // It keeps the newest, where the box opens.
  expect(scroller.textContent).toContain('message 1999')
  await act(async () => root.unmount())
  scroller.remove()
})
