import { describe, expect, test } from 'bun:test'
import { boxArea } from './Window.tsx'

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
