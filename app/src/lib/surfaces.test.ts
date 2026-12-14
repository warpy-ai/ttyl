import { beforeEach, expect, test } from 'bun:test'

// A plain store stands in for localStorage, so this runs with or without a DOM.
const store = new Map<string, string>()
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k), clear: () => store.clear() },
})
const { loadPanel, nextSurfaceTab, parseSurfaceTab, savePanel, surfaceTabId } = await import('./surfaces.ts')

beforeEach(() => store.clear())

test('surface tab ids round-trip, and a second tab of a kind gets a number', () => {
  expect(surfaceTabId('browser')).toBe('surface:browser')
  expect(surfaceTabId('browser', 2)).toBe('surface:browser:2')
  expect(parseSurfaceTab('surface:browser:2')).toEqual({ kind: 'browser', n: 2 })
  expect(parseSurfaceTab('surface:browser')).toEqual({ kind: 'browser', n: 1 })
  expect(parseSurfaceTab('surface:nope')).toBeNull()
  expect(parseSurfaceTab('details')).toBeNull()
  expect(nextSurfaceTab(['details'], 'browser')).toBe('surface:browser')
  expect(nextSurfaceTab(['surface:browser', 'surface:browser:3'], 'browser')).toBe('surface:browser:2')
})

test('open tabs are remembered per mate, only the ones that can come back on their own', () => {
  savePanel('m1', ['details', 'task_x', 'surface:browser', 'pr:a/b#4', 'artifact:z'], 'surface:browser', null)
  expect(loadPanel('m1')).toEqual({ tabs: ['details', 'surface:browser', 'pr:a/b#4'], last: 'surface:browser' })
  expect(loadPanel('m2')).toEqual({ tabs: [], last: null })
  // Shut (no active tab): the tab it left is kept.
  savePanel('m1', ['details', 'surface:browser'], null, 'details')
  expect(loadPanel('m1').last).toBe('details')
})
