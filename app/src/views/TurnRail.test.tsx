// The turn rail to the QuietTyping frame (#685): the card's lines, the
// dock-like dashes, and the dash for the turn in view.

import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { act, createElement, createRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { MessageView } from '../lib/types.ts'

const msg = (id: string, role: 'user' | 'mate', text: string) => ({ id, role, text, created_at: 0 }) as unknown as MessageView

describe('the turn rail', () => {
  let root: Root
  beforeAll(() => {
    GlobalRegistrator.register()
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    root = createRoot(document.body.appendChild(document.createElement('div')))
  })
  afterAll(() => (act(() => root.unmount()), GlobalRegistrator.unregister()))

  test("the card's lines: the prompt, then the answer flattened for three lines, else Working… while it runs", async () => {
    const { turnRail, cardLines } = await import('./TurnRail.tsx')
    const answer = 'Yes.\n\nWith "Wait until all are green" on, ttyl saves your pick.\n- Without the wait, nothing is saved.\n- Settings clears it.'
    const turns = turnRail([msg('1', 'user', 'Add a merge\n picker'), msg('2', 'mate', answer), msg('3', 'user', 'Ship it')])
    expect(turns.map((x) => x.title)).toEqual(['Add a merge picker', 'Ship it'])
    // Every line of the answer, not only the first: the card clamps it to three.
    expect(turns[0]!.summary).toBe('Yes. With "Wait until all are green" on, ttyl saves your pick. - Without the wait, nothing is saved. - Settings clears it.')
    expect(cardLines(turns[0]!, false)).toEqual({ title: 'Add a merge picker', body: turns[0]!.summary, working: false })
    expect(cardLines(turns[1]!, true)).toEqual({ title: 'Ship it', body: 'Working…', working: true })
    expect(cardLines(turns[1]!, false).body).toBeNull()
  })

  test('the dashes grow like the dock by distance from the pointer; at rest the turn in view is longer', async () => {
    const { dashWidth } = await import('./TurnRail.tsx')
    expect([0, 1, 2, 3, 4, 5, 6].map((i) => dashWidth(i, 3, 0))).toEqual([11, 15, 20, 26, 20, 15, 11])
    expect([0, 1, 2].map((i) => dashWidth(i, null, 1))).toEqual([11, 20, 11])
  })

  test('the active dash follows the scroll: the last prompt above a third of the view', async () => {
    const { inView, TurnRail } = await import('./TurnRail.tsx')
    const turns = ['a', 'b', 'c'].map((id, index) => ({ id: `m-${id}`, index, title: id, summary: '' }))
    const scroller = document.createElement('div')
    Object.defineProperty(scroller, 'clientHeight', { get: () => 300 })
    scroller.getBoundingClientRect = () => ({ top: 0 }) as DOMRect
    const tops: Record<string, number> = { 'm-a': -500, 'm-b': 50, 'm-c': 400 }
    for (const x of turns) {
      const el = document.body.appendChild(document.createElement('div'))
      el.id = x.id
      el.getBoundingClientRect = () => ({ top: tops[x.id]! }) as DOMRect
    }
    // 34% of 300px is 102px: b's heading is above it, c's below.
    expect(inView(turns, scroller)).toBe(1)
    tops['m-c'] = 90
    expect(inView(turns, scroller)).toBe(2)

    // The rail draws it, and hovering a dash opens its card, which a click on jumps to.
    tops['m-c'] = 400
    const ref = createRef<HTMLElement>()
    ;(ref as { current: HTMLElement }).current = scroller
    const jumps: string[] = []
    act(() => root.render(createElement(TurnRail, { turns, scroller: ref, onJump: (x) => void jumps.push(x.id), running: true })))
    await act(async () => void (await new Promise((r) => setTimeout(r, 40))))
    const dashes = () => [...document.querySelectorAll<HTMLElement>('.turn-dash')]
    expect(dashes().map((d) => d.getAttribute('aria-current'))).toEqual([null, 'true', null])
    await act(async () => void dashes()[2]!.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })))
    expect(dashes().map((d) => d.style.getPropertyValue('--dash-w'))).toEqual(['15px', '20px', '26px'])
    expect(document.querySelector('.turn-card-summary')!.textContent).toBe('Working…')
    await act(async () => void document.querySelector<HTMLElement>('.turn-card-holder')!.click())
    expect(jumps).toEqual(['m-c'])
  })
})
