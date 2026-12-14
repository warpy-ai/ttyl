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

  test('a long conversation keeps at most eight highlights, spread over the whole history, the newest last', async () => {
    const { turnRail, highlights, dashTops, MAX_DASHES, TRACK, ROW } = await import('./TurnRail.tsx')
    const messages: MessageView[] = []
    for (let i = 0; i < 100; i++) messages.push(msg(`u${i}`, 'user', `prompt ${i}`), msg(`a${i}`, 'mate', i === 37 ? 'x'.repeat(3000) : 'ok'))
    const turns = turnRail(messages)
    // The whole history is mapped, not the last 40.
    expect(turns.length).toBe(100)
    const picks = highlights(turns)
    expect(picks.length).toBe(MAX_DASHES)
    expect(picks.at(-1)).toBe(99)
    expect(picks[0]! < 13 && picks[3]! >= 37 && picks[3]! < 50).toBe(true)
    // The long answer is the heaviest of its stretch.
    expect(picks).toContain(37)
    expect([...picks].sort((a, b) => a - b)).toEqual(picks)
    // A short one keeps every turn.
    expect(highlights(turns.slice(0, 5))).toEqual([0, 1, 2, 3, 4])
    // On the track by position, a row apart, inside it.
    const tops = dashTops(picks, 100)
    expect(tops.every((y, k) => y >= 0 && y <= TRACK - ROW && (k === 0 || y - tops[k - 1]! >= ROW))).toBe(true)
    expect(dashTops([98, 99], 100)).toEqual([TRACK - 2 * ROW, TRACK - ROW])
  })

  test('the thumb follows the scroll and a pointer on the track maps back to it', async () => {
    const { thumbTop, scrubFraction, TRACK, THUMB } = await import('./TurnRail.tsx')
    expect([0, 0.5, 1, 2, -1].map(thumbTop)).toEqual([0, (TRACK - THUMB) / 2, TRACK - THUMB, TRACK - THUMB, 0])
    // The pointer holds the thumb by its middle: the track's ends are the ends.
    expect(scrubFraction(100 + THUMB / 2, 100)).toBe(0)
    expect(scrubFraction(100 + TRACK - THUMB / 2, 100)).toBe(1)
    expect(scrubFraction(100 + TRACK / 2, 100)).toBeCloseTo(0.5)
    expect(scrubFraction(0, 100)).toBe(0)
  })

  test('the rail draws the highlights; dragging the thumb scrolls the conversation and lets go of following', async () => {
    const { TurnRail } = await import('./TurnRail.tsx')
    const turns = Array.from({ length: 30 }, (_, index) => ({ id: `m-${index}`, index, title: `t${index}`, summary: '', weight: index }))
    const scroller = document.createElement('div')
    Object.defineProperty(scroller, 'clientHeight', { get: () => 400 })
    Object.defineProperty(scroller, 'scrollHeight', { get: () => 2400 })
    const ref = createRef<HTMLElement>()
    ;(ref as { current: HTMLElement }).current = scroller
    const jumps: string[] = []
    let scrubs = 0
    act(() => root.render(createElement(TurnRail, { turns, scroller: ref, onJump: (x) => void jumps.push(x.id), onScrub: () => void scrubs++ })))
    await act(async () => void (await new Promise((r) => setTimeout(r, 40))))
    const dashes = [...document.querySelectorAll<HTMLElement>('.turn-dash')]
    expect(dashes.length).toBe(8)
    // Unscrolled (scrollTop 0), the first highlight is the one in view.
    expect(dashes.map((d) => d.getAttribute('aria-current'))).toEqual(['true', ...Array(7).fill(null)])
    await act(async () => dashes[2]!.click())
    expect(jumps).toEqual([`m-${dashes[2]!.getAttribute('aria-label')!.slice(1)}`])
    const track = document.querySelector<HTMLElement>('.turn-track')!
    track.getBoundingClientRect = () => ({ top: 0 }) as DOMRect
    track.setPointerCapture = () => {}
    // Halfway down the track is halfway through the 2000px there is to scroll.
    await act(async () => void track.dispatchEvent(Object.assign(new MouseEvent('pointerdown', { bubbles: true, clientY: 66 }), { pointerId: 1 })))
    expect(scroller.scrollTop).toBeCloseTo(1000, -1)
    expect(scrubs).toBe(1)
    expect(document.querySelector('.turn-thumb')!.getAttribute('aria-valuenow')).toBe('50')
  })
})
