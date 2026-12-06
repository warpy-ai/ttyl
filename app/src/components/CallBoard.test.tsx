import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { Bridge } from '../lib/bridge.ts'
import type { CallMark, CallView } from '../lib/types.ts'
import { CallBoard } from './CallBoard.tsx'

// The whiteboard against a stand-in for ttyld's call room.

beforeAll(() => {
  GlobalRegistrator.register()
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})
afterAll(() => GlobalRegistrator.unregister())

let root: Root | null = null
afterEach(() => {
  act(() => root?.unmount())
  root = null
  document.body.innerHTML = ''
})

/** A board `w` by `h` on the page; `puts` has each mark sent to ttyld. */
async function board(w: number, h: number, marks: CallMark[] = []) {
  const puts: { id: string; body: { points?: { x: number; y: number }[] } }[] = []
  const room: CallView = { workspace: 2, started_at: 0, marks: [], pointers: [], feeds: [] }
  const bridge = {
    api: async (method: string, path: string, body: never) => {
      if (method === 'PUT') puts.push({ id: decodeURIComponent(path.split('/').pop()!), body })
      return room
    },
  } as unknown as Bridge
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  const render = (ms: CallMark[]) => act(async () => root!.render(<CallBoard bridge={bridge} workspace={2} marks={ms} pointers={[]} mates={[]} onRoom={() => {}} />))
  await render(marks)
  const el = host.querySelector<HTMLElement>('.call-board')!
  el.getBoundingClientRect = () => ({ left: 0, top: 0, width: w, height: h, right: w, bottom: h, x: 0, y: 0, toJSON() {} })
  el.setPointerCapture = () => {}
  const pick = (name: string) => act(async () => host.querySelector<HTMLButtonElement>(`[aria-label="${name}"]`)!.click())
  const fire = (target: Element, type: string, x: number, y: number) => target.dispatchEvent(new PointerEvent(type, { bubbles: true, button: 0, clientX: x, clientY: y, pointerId: 1 }))
  return { el, puts, pick, fire, render }
}

describe('the whiteboard', () => {
  test('a quick stroke, down, move and up before a render, is sent whole', async () => {
    const b = await board(1000, 1000)
    await b.pick('Draw')
    await act(async () => {
      b.fire(b.el, 'pointerdown', 100, 100)
      b.fire(b.el, 'pointermove', 200, 200)
      b.fire(b.el, 'pointerup', 200, 200)
    })
    expect(b.puts.map((p) => p.body.points)).toEqual([
      [
        { x: 0.1, y: 0.1 },
        { x: 0.2, y: 0.2 },
      ],
    ])
  })

  test('a long drawing keeps to the points ttyld takes', async () => {
    const b = await board(1000, 1000)
    await b.pick('Draw')
    await act(async () => {
      b.fire(b.el, 'pointerdown', 0, 0)
      for (let i = 1; i <= 6000; i++) b.fire(b.el, 'pointermove', (i * 37) % 1000, Math.floor(i / 6))
      b.fire(b.el, 'pointerup', 0, 0)
    })
    expect(b.puts[0]!.body.points!.length).toBe(4000)
  })

  test('a board with no size yet draws at its corner, not at no place', async () => {
    const b = await board(0, 0)
    await b.pick('Draw')
    await act(async () => {
      b.fire(b.el, 'pointerdown', 10, 10)
      b.fire(b.el, 'pointerup', 10, 10)
    })
    expect(b.puts[0]!.body.points).toEqual([{ x: 0, y: 0 }])
  })

  test('a note a mate removed while you drag it does not break the board', async () => {
    const note: CallMark = { id: 'n1', kind: 'note', at: { x: 0.5, y: 0.5 }, text: 'mine' }
    const b = await board(1000, 1000, [note])
    const n = b.el.querySelector('.call-note')!
    await act(async () => b.fire(n, 'pointerdown', 500, 500))
    await b.render([])
    await act(async () => b.fire(b.el, 'pointermove', 600, 600))
    await act(async () => b.fire(b.el, 'pointerup', 600, 600))
    expect(b.el.querySelector('.call-note')).toBeNull()
    expect(b.puts).toEqual([])
  })
})
