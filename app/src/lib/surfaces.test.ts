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

test('open tabs are remembered per panel, only the ones that can come back on their own', () => {
  savePanel('m1', { tabs: ['details', 'task_x', 'surface:browser', 'pr:a/b#4', 'artifact:z'], active: 'surface:browser', open: true })
  expect(loadPanel('m1')).toEqual({ tabs: ['details', 'surface:browser', 'pr:a/b#4'], last: 'surface:browser', open: true })
  expect(loadPanel('m2')).toEqual({ tabs: [], last: null, open: false })
  // Hidden: the tab in front is kept for the next time it opens.
  savePanel('m1', { tabs: ['surface:browser', 'details'], active: 'details', open: false })
  expect(loadPanel('m1')).toEqual({ tabs: ['surface:browser', 'details'], last: 'details', open: false })
  // Nothing it can bring back: it does not come back open on the launcher.
  savePanel('m1', { tabs: ['task_x'], active: 'task_x', open: true })
  expect(loadPanel('m1')).toEqual({ tabs: [], last: null, open: false })
})

test('older saves keep the tabs the owner opened, and drop the ones every panel had', () => {
  store.set('ttyl.panel-tabs.m1', JSON.stringify({ tabs: ['details', 'artifacts', 'crew', 'pr:a/b#4'], last: 'details' }))
  expect(loadPanel('m1')).toEqual({ tabs: ['pr:a/b#4'], last: null, open: false })
  store.set('ttyl.panel-tabs.m2', JSON.stringify({ v: 2, tabs: ['crew', 'surface:files'], last: 'crew' }))
  expect(loadPanel('m2')).toEqual({ tabs: ['crew', 'surface:files'], last: 'crew', open: false })
})
