import { describe, expect, test } from 'bun:test'
import { meterOf, resetLabel } from './usage.ts'
import type { UsageWindow } from './types.ts'

const w = (kind: string, status: UsageWindow['status'], used?: number, resets_at?: number): UsageWindow => ({ kind, status, used, resets_at, updated_at: 0 })

describe('meterOf', () => {
  test('quiet until a window is half full', () => {
    expect(meterOf(null)).toBeNull()
    expect(meterOf({ windows: [] })).toBeNull()
    expect(meterOf({ windows: [w('five_hour', 'allowed', 20)] })).toBeNull()
    expect(meterOf({ windows: [w('five_hour', 'allowed', 20), w('seven_day', 'allowed', 64)] })?.used).toBe(64)
  })

  test('a hit limit wins over a fuller window', () => {
    const now = new Date(2026, 10, 26, 12, 0).getTime()
    const at = new Date(2026, 10, 26, 14, 30).getTime()
    const m = meterOf({ windows: [w('seven_day', 'allowed', 80), w('five_hour', 'limited', undefined, at)], limited_until: at }, now)!
    expect(m.level).toBe('limited')
    expect(m.window.kind).toBe('five_hour')
    expect(m.lines).toEqual(['Weekly: 80% used', '5-hour: limit hit, resets 14:30'])
  })

  test('getting close shows even below half', () => {
    expect(meterOf({ windows: [w('five_hour', 'warning', 30)] })?.level).toBe('warning')
  })
})

test('reset labels', () => {
  const now = new Date(2026, 10, 26, 22, 0).getTime()
  expect(resetLabel(new Date(2026, 10, 26, 23, 5).getTime(), now)).toBe('23:05')
  expect(resetLabel(new Date(2026, 10, 27, 9, 0).getTime(), now)).toBe('tomorrow 09:00')
  expect(resetLabel(new Date(2026, 10, 29, 9, 0).getTime(), now)).toBe('Sun 09:00')
})
