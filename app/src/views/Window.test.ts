import { describe, expect, test } from 'bun:test'
import { callPlace } from './Window.tsx'

const AREA = { x: 8, y: 44, w: 1424, h: 742 }
/** The input bar's top, measured from the window's bottom: 14px under it, then its height. */
const barTop = (barH: number) => 14 + barH

describe('callPlace', () => {
  test('the call ends above the input bar at rest, with the gap the boxes keep', () => {
    expect(callPlace(AREA, 90)).toEqual({ left: 8, top: 44, width: 1424, bottom: barTop(90) + 10 })
  })

  test('a taller bar (the call rail, a sent line, more lines) pushes the call up instead of covering its dock', () => {
    for (const barH of [120, 160, 240]) expect(callPlace(AREA, barH).bottom).toBe(barTop(barH) + 10)
  })

  test('before the bar is measured, the call keeps the room of a bar at rest', () => {
    expect(callPlace(AREA, 0).bottom).toBe(barTop(90) + 10)
  })
})
