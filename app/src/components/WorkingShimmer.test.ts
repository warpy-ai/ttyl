import { describe, expect, test } from 'bun:test'
import { PEAK, STRENGTH, bandAt, cells, phaseOf, threshold } from './WorkingShimmer.tsx'

describe('the working shimmer', () => {
  test('its thresholds are the Bayer matrix, all distinct, inside (0, 1)', () => {
    const all = new Set<number>()
    for (let j = 0; j < 8; j++) for (let i = 0; i < 8; i++) all.add(threshold(i, j))
    expect(all.size).toBe(64)
    expect(Math.min(...all)).toBeGreaterThan(0)
    expect(Math.max(...all)).toBeLessThan(1)
    expect(threshold(8, 0)).toBe(threshold(0, 0))
  })

  test('mid-sweep, a fair share of an 18 px tile lights; off the tile, none', () => {
    const mid = cells(18, 1.5, 0).length
    expect(mid).toBeGreaterThan(144 * 0.15)
    expect(mid).toBeLessThan(144 * 0.4)
    expect(cells(18, 1.5, 1.5)).toEqual([])
    expect(cells(18, 1.5, -1.5)).toEqual([])
  })

  test('at its peak the band lights at most PEAK of a cell row, so the glyph shows through', () => {
    for (const strength of [STRENGTH.dark, STRENGTH.light]) {
      const lit = cells(18, 1.5, 0, strength)
      expect(lit.length).toBeGreaterThan(0)
      // The 8x8 Bayer tile on the band's centre diagonal: at most PEAK of it lights.
      const block = lit.filter(([i, j]) => i < 8 && j >= 4 && j < 12).length
      expect(block).toBeLessThanOrEqual(Math.ceil(64 * PEAK))
    }
    expect(cells(18, 1.5, 0, STRENGTH.light).length).toBeLessThanOrEqual(cells(18, 1.5, 0, STRENGTH.dark).length)
  })

  test('the band crosses once per 1.4 s', () => {
    expect(bandAt(0, 0)).toBeCloseTo(-1.5)
    expect(bandAt(0.7, 0)).toBeCloseTo(0)
    expect(bandAt(1.4 + 0.7, 0)).toBeCloseTo(0)
  })

  test('neighbouring mates sweep out of step', () => {
    expect(Math.abs(phaseOf(3) - phaseOf(4))).toBeGreaterThan(0.2)
  })
})

describe("the shimmer's rim", () => {
  test('the corners stay dark, the middle may light', async () => {
    const { inside } = await import('./WorkingShimmer.tsx')
    expect(inside(0.75, 0.75, 18)).toBe(false)
    expect(inside(17.25, 17.25, 18)).toBe(false)
    expect(inside(9, 9, 18)).toBe(true)
    expect(inside(9, 1.5, 18)).toBe(true)
  })
})
