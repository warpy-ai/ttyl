import { afterAll, beforeEach, expect, test } from 'bun:test'
import { FIT_MIN, PANE_DEFAULT, RUNS_MIN, SIDE_MIN, clampRuns, clampSide, fitScale, loadPanes } from './crewPanes.ts'

const store = new Map<string, string>()
const had = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
beforeEach(() => {
  store.clear()
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) } })
})
afterAll(() => {
  if (had) Object.defineProperty(globalThis, 'localStorage', had)
  else delete (globalThis as { localStorage?: unknown }).localStorage
})

test('fitScale: the tighter of width and height, never above 1, never below the floor', () => {
  expect(fitScale({ w: 900, h: 600 }, { w: 800, h: 500 })).toBe(1)
  // Height is the tight side.
  expect(fitScale({ w: 900, h: 300 }, { w: 800, h: 500 })).toBeCloseTo(0.6)
  expect(fitScale({ w: 900, h: 450 }, { w: 800, h: 500 })).toBeCloseTo(0.9)
  // Width is the tight side.
  expect(fitScale({ w: 640, h: 900 }, { w: 800, h: 500 })).toBeCloseTo(0.8)
  // Both: the smaller wins.
  expect(fitScale({ w: 640, h: 450 }, { w: 800, h: 500 })).toBeCloseTo(0.8)
  expect(fitScale({ w: 720, h: 400 }, { w: 800, h: 500 })).toBeCloseTo(0.8)
  // Past the floor it stops shrinking (the box scrolls).
  expect(fitScale({ w: 900, h: 100 }, { w: 800, h: 500 })).toBe(FIT_MIN)
  // An unmeasured box leaves the graph alone.
  expect(fitScale({ w: 900, h: 0 }, { w: 800, h: 500 })).toBe(1)
})

test('clamps keep each pane above its minimum and the graph above its own', () => {
  expect(clampSide(10)).toBe(SIDE_MIN)
  expect(clampRuns(10)).toBe(RUNS_MIN)
  expect(clampSide(9999, 1000)).toBe(640)
  expect(clampRuns(9999, 700)).toBe(316)
  // A box too small for both leaves the pane its minimum.
  expect(clampSide(500, 300)).toBe(SIDE_MIN)
})

test('loadPanes: defaults, per workspace, clamped, and survives bad data', () => {
  expect(loadPanes(1)).toEqual(PANE_DEFAULT)
  store.set('ttyl.crew.panes.2', JSON.stringify({ side: 400, runs: 5, sideOpen: false, runsOpen: true }))
  expect(loadPanes(2)).toEqual({ side: 400, runs: RUNS_MIN, sideOpen: false, runsOpen: true })
  expect(loadPanes(1)).toEqual(PANE_DEFAULT)
  store.set('ttyl.crew.panes.3', '{nope')
  expect(loadPanes(3)).toEqual(PANE_DEFAULT)
})
