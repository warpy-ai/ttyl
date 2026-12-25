import { describe, expect, test } from 'bun:test'
import { boxArea, captainBase, CAPTAIN_MIN, routerLayout, routerWidth } from './Window.tsx'

const VIEW = { w: 1440, h: 900 }

describe('boxArea', () => {
  test('cards run to the bottom edge less their 6px margin: no input bar takes room (#683)', () => {
    expect(boxArea(VIEW, 6, 'cards')).toEqual({ x: 6, y: 48, w: 1428, h: 900 - 48 - 6 })
  })

  test('seamless panes touch the bottom edge', () => {
    const a = boxArea(VIEW, 0, 'seamless')
    expect(a.y + a.h).toBe(900)
    expect(a.y).toBe(49)
  })

  test('the router column moves the boxes right, never their bottom', () => {
    const a = boxArea(VIEW, 6 + 452 + 6, 'cards')
    expect(a.x).toBe(464)
    expect(a.y + a.h).toBe(894)
  })
})

describe('routerWidth', () => {
  test('the side panel widens the router only while the boxes keep their minimum beside it (#767)', () => {
    expect(routerWidth({ w: 1440 }, 6, 452, true, 6, 6)).toEqual({ w: 832, side: true, fits: true })
    // 1280 with the inbox open: 272 + 452 + 380 + 6 + 6 leaves 164 < MIN_W.
    expect(routerWidth({ w: 1280 }, 272, 452, true, 6, 6)).toEqual({ w: 452, side: false, fits: false })
    expect(routerWidth({ w: 1440 }, 6, 452, false, 6, 6)).toEqual({ w: 452, side: false, fits: true })
  })
})

describe('routerLayout: the router grows into the room the boxes leave (#915)', () => {
  const o = { base: 452, side: false, gap: 6, margin: 6, away: false }
  test('with one or two boxes open it keeps its 452px, side panel only when the boxes keep their room', () => {
    for (const boxes of [1, 2]) expect(routerLayout(VIEW, 6, { ...o, boxes })).toEqual({ w: 452, side: false, fits: true, alone: false })
    expect(routerLayout(VIEW, 6, { ...o, boxes: 2, side: true })).toMatchObject({ w: 832, side: true, alone: false })
    expect(routerLayout({ w: 900 }, 6, { ...o, boxes: 1, side: true })).toMatchObject({ w: 452, side: false, fits: false })
  })

  test('with none open it takes the window, and the side panel always fits; closing the last box does that, opening one goes back', () => {
    expect(routerLayout(VIEW, 6, { ...o, boxes: 0 })).toEqual({ w: 1428, side: false, fits: true, alone: true })
    expect(routerLayout({ w: 900 }, 6, { ...o, boxes: 0, side: true })).toMatchObject({ w: 888, side: true, fits: true, alone: true })
    expect(routerLayout(VIEW, 272, { ...o, boxes: 0 }).w).toBe(1440 - 272 - 6)
    expect(routerLayout(VIEW, 6, { ...o, boxes: 1 }).w).toBe(452)
  })

  test('a call or the Crew view keeps its own room beside the router', () => {
    expect(routerLayout(VIEW, 6, { ...o, boxes: 0, away: true })).toMatchObject({ w: 452, alone: false })
  })
})

describe("captainBase: the Captain's inner edge, dragged over the boxes", () => {
  test('never dragged, it keeps the brief\u2019s 452px, and 40% of a narrow window', () => {
    expect(captainBase({ w: 1440 }, 6, 0, 6, 6)).toBe(452)
    expect(captainBase({ w: 1000 }, 6, 0, 6, 6)).toBe(400)
  })
  test('a width the owner dragged to wins over the default, either way', () => {
    expect(captainBase({ w: 1440 }, 6, 700, 6, 6)).toBe(700)
    expect(captainBase({ w: 1440 }, 6, 320, 6, 6)).toBe(320)
  })
  test('it stops where a box keeps MIN_W, and never goes under its own minimum', () => {
    // 1440 - 6 - 6 - 6 = 1422 to split; a box keeps 320.
    expect(captainBase({ w: 1440 }, 6, 1400, 6, 6)).toBe(1102)
    expect(captainBase({ w: 1440 }, 6, 10, 6, 6)).toBe(CAPTAIN_MIN)
  })
})
