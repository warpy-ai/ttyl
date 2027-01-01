import { beforeEach, describe, expect, test } from 'bun:test'
import {
  EMPTY_PANEL,
  PanelStore,
  addBehind,
  clampPanel,
  dropTabs,
  hidePanel,
  isSheet,
  moveTabs,
  othersOf,
  panelStore,
  rangeOf,
  removeTabs,
  renameTab,
  reopenTab,
  rightOf,
  selectTo,
  showTab,
  toggleWide,
  type PanelState,
} from './panel.ts'

const kept = new Map<string, string>()
;(globalThis as { localStorage?: unknown }).localStorage ??= {
  getItem: (k: string) => kept.get(k) ?? null,
  setItem: (k: string, v: string) => void kept.set(k, v),
  removeItem: (k: string) => void kept.delete(k),
  clear: () => kept.clear(),
}
beforeEach(() => localStorage.clear())

const on = (tabs: string[], active: string, more: Partial<PanelState> = {}): PanelState => ({ ...EMPTY_PANEL, open: true, tabs, active, ...more })

describe('closing tabs', () => {
  test('the tab now in its place comes up, or the last one', () => {
    expect(removeTabs(on(['a', 'b', 'c'], 'b'), ['b'])).toMatchObject({ tabs: ['a', 'c'], active: 'c', open: true })
    expect(removeTabs(on(['a', 'b', 'c'], 'c'), ['c'])).toMatchObject({ tabs: ['a', 'b'], active: 'b' })
    expect(removeTabs(on(['a', 'b', 'c'], 'a'), ['a'])).toMatchObject({ active: 'b' })
    expect(removeTabs(on(['a', 'b', 'c', 'd'], 'c'), ['a', 'c'])).toMatchObject({ tabs: ['b', 'd'], active: 'd' })
  })
  test('a tab behind closes without moving the one in front', () => {
    expect(removeTabs(on(['a', 'b', 'c'], 'c'), ['a'])).toMatchObject({ active: 'c' })
    const s = on(['a'], 'a')
    expect(removeTabs(s, ['gone'])).toBe(s)
  })
  test('the last one closes the panel, and it is no longer over the conversation', () => {
    expect(removeTabs(on(['a'], 'a', { wide: true }), ['a'])).toMatchObject({ tabs: [], active: null, open: false, wide: false, closed: ['a'] })
  })
  test('others, and to the right', () => {
    expect(othersOf(['a', 'b', 'c'], 'b')).toEqual(['a', 'c'])
    expect(rightOf(['a', 'b', 'c'], 'a')).toEqual(['b', 'c'])
    expect(rightOf(['a', 'b', 'c'], 'c')).toEqual([])
    expect(rightOf(['a'], 'gone')).toEqual([])
  })
  test('a closed tab comes back, newest first, skipping what cannot', () => {
    let s = removeTabs(removeTabs(on(['a', 'b', 'c'], 'a'), ['b']), ['c'])
    expect(s.closed).toEqual(['b', 'c'])
    s = reopenTab(s)
    expect(s).toMatchObject({ tabs: ['a', 'c'], active: 'c', closed: ['b'] })
    expect(reopenTab(s, (id) => id !== 'b')).toBe(s)
    // A shell that ended is not remembered.
    expect(dropTabs(on(['a', 't'], 't'), ['t']).closed).toEqual([])
  })
})

describe('opening, hiding, moving', () => {
  test('hiding keeps the tabs and the one in front; a wide panel comes back at its size', () => {
    const s = hidePanel(on(['a', 'b'], 'b', { wide: true }))
    expect(s).toMatchObject({ open: false, wide: false, tabs: ['a', 'b'], active: 'b' })
    expect(toggleWide(s)).toMatchObject({ open: true, wide: true })
  })
  test('a tab that is open only comes forward', () => {
    expect(showTab(on(['a', 'b'], 'b', { fresh: ['a'] }), 'a')).toMatchObject({ tabs: ['a', 'b'], active: 'a', fresh: [] })
  })
  test('a tab added behind has a dot, unless the panel was empty', () => {
    expect(addBehind(on(['a'], 'a'), 'b')).toMatchObject({ tabs: ['a', 'b'], active: 'a', fresh: ['b'] })
    expect(addBehind(EMPTY_PANEL, 'b')).toMatchObject({ open: false, tabs: ['b'], active: 'b', fresh: [] })
  })
  test('a drag lands after a tab to the right and before one to the left, with its block together', () => {
    expect(moveTabs(['a', 'b', 'c'], ['a'], 'b')).toEqual(['b', 'a', 'c'])
    expect(moveTabs(['a', 'b', 'c'], ['c'], 'a')).toEqual(['c', 'a', 'b'])
    expect(moveTabs(['a', 'b', 'c', 'd'], ['b', 'a'], 'c')).toEqual(['c', 'a', 'b', 'd'])
    const same = ['a', 'b']
    expect(moveTabs(same, ['a'], 'a')).toBe(same)
    expect(moveTabs(same, ['a'], 'gone')).toBe(same)
  })
  test('Shift-click picks from the tab in front, either way', () => {
    expect(rangeOf(['a', 'b', 'c'], 'c', 'a')).toEqual(['a', 'b', 'c'])
    expect(selectTo(on(['a', 'b', 'c'], 'b'), 'c').selected).toEqual(['b', 'c'])
    expect(selectTo(on(['a', 'b'], 'b'), 'b').selected).toEqual([])
  })
  test('a draft becomes its artifact in place, or joins the tab it already has', () => {
    expect(renameTab(on(['a', 'draft', 'b'], 'draft'), 'draft', 'art')).toMatchObject({ tabs: ['a', 'art', 'b'], active: 'art' })
    expect(renameTab(on(['art', 'draft'], 'draft'), 'draft', 'art')).toMatchObject({ tabs: ['art'], active: 'art', open: true })
  })
})

test('the width leaves the conversation its room and never goes under its own', () => {
  expect(clampPanel(540, 1600)).toBe(540)
  expect(clampPanel(2000, 1600)).toBe(1120)
  expect(clampPanel(2000, 1000)).toBe(640)
  expect(clampPanel(100, 1600)).toBe(360)
  expect(clampPanel(540, 500)).toBe(360)
  expect([isSheet(0), isSheet(719), isSheet(720)]).toEqual([false, true, false])
})

describe('the store', () => {
  test('keeps what it can bring back, per scope, and whether it was open', () => {
    const a = new PanelStore('m1')
    a.act((s) => showTab(s, 'surface:files'))
    a.act((s) => showTab(s, 'task_1'))
    expect(new PanelStore('m1').get()).toMatchObject({ open: true, tabs: ['surface:files'], active: 'surface:files' })
    expect(new PanelStore('m2').get()).toMatchObject({ open: false, tabs: [] })
    a.act(hidePanel)
    expect(new PanelStore('m1').get().open).toBe(false)
  })
  test('one per window and scope', () => {
    const [w1, w2] = [{}, {}]
    expect(panelStore(w1, 'router.1')).toBe(panelStore(w1, 'router.1'))
    expect(panelStore(w1, 'router.1')).not.toBe(panelStore(w1, 'router.2'))
    expect(panelStore(w1, 'router.1')).not.toBe(panelStore(w2, 'router.1'))
  })
  test('an agent brings its tab forward, until the owner uses the panel in that turn', () => {
    const p = new PanelStore('m3')
    p.reveal('a')
    expect(p.get()).toMatchObject({ open: true, active: 'a' })
    p.act((s) => showTab(s, 'b'))
    p.reveal('c')
    expect(p.get()).toMatchObject({ active: 'b', tabs: ['a', 'b', 'c'], fresh: ['c'] })
    p.turnBegan()
    p.reveal('c')
    expect(p.get()).toMatchObject({ active: 'c', fresh: [] })
  })
})
