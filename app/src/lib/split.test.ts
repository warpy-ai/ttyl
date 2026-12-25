import { describe, expect, test } from 'bun:test'

// A plain store stands in for localStorage, so this runs with or without a DOM.
const store = new Map<string, string>()
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k), clear: () => store.clear() },
})
const { clampWidth, clearWidth, loadWidth, saveWidth, splitStep } = await import('./split.ts')

describe('clampWidth: a dragged divider leaves both columns their minimum', () => {
  test('a drag inside the room lands where it was dropped, rounded', () => {
    expect(clampWidth(500.4, 1200, 300, 320)).toBe(500)
  })
  test('dragged past its own minimum it stops there', () => {
    expect(clampWidth(80, 1200, 300, 320)).toBe(300)
  })
  test('dragged over the column beside it it stops where that keeps its minimum', () => {
    expect(clampWidth(1100, 1200, 300, 320)).toBe(880)
  })
  test('a window too narrow for both gives the minimum, not a negative width', () => {
    expect(clampWidth(400, 500, 300, 320)).toBe(300)
  })
})

test('splitStep: Shift moves the divider four times as far', () => {
  expect(splitStep(false)).toBe(16)
  expect(splitStep(true)).toBe(64)
})

describe('loadWidth', () => {
  test('a width kept comes back; one under the minimum, or none, falls back', () => {
    saveWidth('ttyl.test-width', 540)
    expect(loadWidth('ttyl.test-width', 360, 260)).toBe(540)
    saveWidth('ttyl.test-width', 40)
    expect(loadWidth('ttyl.test-width', 360, 260)).toBe(360)
    localStorage.removeItem('ttyl.test-width')
    expect(loadWidth('ttyl.test-width', 360, 260)).toBe(360)
  })
})

describe('clearWidth: a reset forgets the drag', () => {
  test('the width is gone, so the caller picks one for the window again', () => {
    saveWidth('ttyl.test-reset', 452)
    expect(loadWidth('ttyl.test-reset', 0, 300)).toBe(452)
    clearWidth('ttyl.test-reset')
    // 0 is what Window's captainBase reads as "never dragged", which is what
    // lets it fall back to the adaptive width rather than a pinned 452.
    expect(localStorage.getItem('ttyl.test-reset')).toBeNull()
    expect(loadWidth('ttyl.test-reset', 0, 300)).toBe(0)
  })
})
