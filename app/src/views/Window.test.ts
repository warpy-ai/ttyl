import { describe, expect, test } from 'bun:test'
import { boxArea, routerWidth } from './Window.tsx'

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
