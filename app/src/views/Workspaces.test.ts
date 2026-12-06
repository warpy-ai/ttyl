import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { OVERFLOW, foldTabs, moveTab, nudgeTab, tabOrder, tabWidth } from './Workspaces.tsx'

describe('a tab', () => {
  test('its stack stops at three tiles: more mates only add "+N"', () => {
    expect(tabWidth(1, 3, 'ttyl')).toBeGreaterThan(tabWidth(1, 1, 'ttyl'))
    expect(tabWidth(1, 9, 'ttyl') - tabWidth(1, 3, 'ttyl')).toBeLessThan(30)
    expect(tabWidth(1, 9, 'ttyl')).toBe(tabWidth(1, 4, 'ttyl'))
  })

  test('a long name truncates past 150 px', () => {
    expect(tabWidth(1, 2, 'x'.repeat(40))).toBe(tabWidth(1, 2, 'x'.repeat(400)))
  })
})

describe('the tab order', () => {
  test('placed tabs come first by place, the rest follow by number', () => {
    const pos = new Map([[4, 1], [2, 2]])
    expect(tabOrder([1, 2, 3, 4, 5], (n) => pos.get(n))).toEqual([4, 2, 1, 3, 5])
    expect(tabOrder([3, 1, 2], () => null)).toEqual([1, 2, 3])
  })

  test('a moved tab sits before the one it was dropped on, or last', () => {
    expect(moveTab([1, 2, 3, 4], 4, 2)).toEqual([1, 4, 2, 3])
    expect(moveTab([1, 2, 3, 4], 1, 4)).toEqual([2, 3, 1, 4])
    expect(moveTab([1, 2, 3, 4], 2, null)).toEqual([1, 3, 4, 2])
    expect(moveTab([1, 2, 3], 2, 3)).toEqual([1, 2, 3])
  })

  test('move left/right steps over shown tabs and stays ahead of folded ones', () => {
    // 1 2 3 shown, 4 5 folded into "…".
    const shown = [1, 2, 3]
    expect(nudgeTab([1, 2, 3, 4, 5], shown, 2, 1)).toEqual([1, 3, 2, 4, 5])
    expect(nudgeTab([1, 2, 3, 4, 5], shown, 2, -1)).toEqual([2, 1, 3, 4, 5])
    expect(nudgeTab([1, 2, 3, 4, 5], shown, 1, -1)).toBeNull()
    expect(nudgeTab([1, 2, 3, 4, 5], shown, 3, 1)).toBeNull()
    // A folded tab between shown ones is stepped over, not landed after.
    expect(nudgeTab([1, 4, 2, 3, 5], shown, 1, 1)).toEqual([4, 2, 1, 3, 5])
  })

  test('folding keeps the row order, not number order', () => {
    const tabs = [5, 1, 3].map((n) => ({ n, width: 100, mates: 0, needs: false }))
    expect(foldTabs(tabs, 0, 1000).shown).toEqual([5, 1, 3])
    // Among equals the ones last in the row fold first.
    expect(foldTabs(tabs, 0, 100 + 8 + 100 + OVERFLOW)).toEqual({ shown: [5, 1], folded: [3] })
  })
})

describe('more workspaces than fit', () => {
  // Thirty projects: no cap on workspaces.
  const thirty = Array.from({ length: 30 }, (_, i) => {
    const n = i + 1
    const mates = n % 7 === 0 ? 2 : 0
    return { n, mates, needs: false, width: tabWidth(n, mates, `project-${n}`) }
  })
  const width = (ns: number[]) => thirty.filter((x) => ns.includes(x.n)).reduce((s, x) => s + x.width + 3, -3)

  test('everything shows while it fits', () => {
    expect(foldTabs(thirty.slice(0, 3), 1, 2000)).toEqual({ shown: [1, 2, 3], folded: [] })
  })

  test('folds the rest into "…", keeping the current one, then those needing you, then those with mates', () => {
    const many = thirty.map((x) => (x.n === 25 ? { ...x, mates: 1, needs: true } : x))
    const { shown, folded } = foldTabs(many, 17, 600)
    expect(folded.length).toBeGreaterThan(0)
    expect(shown).toContain(17)
    expect(shown).toContain(25)
    // Number order, and nothing lost.
    expect(shown).toEqual([...shown].sort((a, b) => a - b))
    expect([...shown, ...folded].sort((a, b) => a - b)).toEqual(thirty.map((x) => x.n))
    // Every workspace with mates shows before any empty one.
    const withMates = many.filter((x) => x.mates > 0).map((x) => x.n)
    if (folded.some((n) => withMates.includes(n))) expect(shown.every((n) => n === 17 || withMates.includes(n))).toBe(true)
    // Among equals the highest numbers fold first.
    const emptyShown = shown.filter((n) => !withMates.includes(n) && n !== 17)
    const emptyFolded = folded.filter((n) => !withMates.includes(n))
    if (emptyShown.length && emptyFolded.length) expect(Math.max(...emptyShown)).toBeLessThan(Math.min(...emptyFolded))
  })

  test('what shows, plus "…", fits the room', () => {
    for (const room of [200, 600, 1200]) {
      const { shown } = foldTabs(thirty, 1, room)
      expect(width(shown) + OVERFLOW).toBeLessThanOrEqual(room)
    }
  })
})

describe("a tab's hover card", () => {
  // The whole window against the browser demo's `?tabs` seed, narrow enough to fold some tabs into "…".
  let root: import('react-dom/client').Root
  let act: typeof import('react').act
  const $ = (sel: string) => document.querySelector<HTMLElement>(sel)
  const tab = (n: number) => $(`.tab[data-ws="${n}"]`)!
  const fire = (el: Element, type: string, init: MouseEventInit = {}) =>
    act(async () => void el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, relatedTarget: document.body, ...init })))
  const card = () => $('.tab-card')?.querySelector('.head')?.textContent ?? null
  /** The pointer moves onto `to`, from `from` or from outside the window; React reads either as mouseenter. */
  const move = (to: Element, from?: Element) => (from ? fire(from, 'mouseout', { relatedTarget: to }) : fire(to, 'mouseover'))

  beforeAll(async () => {
    GlobalRegistrator.register({ url: 'http://localhost:5173/?tabs', width: 780 })
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    // happy-dom rejects a cancelled animation's `finished`, which nobody awaits.
    const animate = Element.prototype.animate
    Element.prototype.animate = function (...a: Parameters<typeof animate>) {
      const run = animate.apply(this, a)
      run.finished.catch(() => {})
      return run
    }
    const react = await import('react')
    act = react.act
    const { createRoot } = await import('react-dom/client')
    const { createDemoBridge } = await import('../lib/demo.ts')
    const { Window } = await import('./Window.tsx')
    const el = document.createElement('div')
    document.body.appendChild(el)
    root = createRoot(el)
    await act(async () => root.render(react.createElement(Window, { shell: createDemoBridge(), sheet: null })))
    await act(async () => void (await new Promise((r) => setTimeout(r, 300))))
  })

  afterAll(async () => {
    await act(async () => root.unmount())
    GlobalRegistrator.unregister()
  })

  test("hovering a tab opens its card; its menu or a mate's hides it, even over another tab", async () => {
    await move(tab(3))
    expect(card()).toContain('hollowcrown')

    await fire(tab(3).querySelector('.tab-name')!, 'contextmenu', { clientX: 40, clientY: 20 })
    expect($('.ws-num-menu')).not.toBeNull()
    expect(card()).toBeNull()
    await move(tab(1), tab(3))
    expect(card()).toBeNull()
    await act(async () => void window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })))
    expect($('.ws-num-menu')).toBeNull()

    await move(tab(3), tab(1))
    expect(card()).toContain('hollowcrown')
    await fire(tab(3).querySelector('.tile-btn')!, 'contextmenu', { clientX: 40, clientY: 20 })
    expect($('.menu[role="menu"]')).not.toBeNull()
    expect(card()).toBeNull()
    await act(async () => void window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })))
  })

  test('dragging a mate\'s tile closes its tab\'s card', async () => {
    await move(tab(3))
    expect(card()).toContain('hollowcrown')
    const tile = tab(3).querySelector('.tile-btn')!
    const at = (x: number) => ({ bubbles: true, clientX: x, clientY: 10, button: 0, pointerId: 1 })
    await act(async () => void tile.dispatchEvent(new PointerEvent('pointerdown', at(10))))
    await act(async () => void tile.dispatchEvent(new PointerEvent('pointermove', at(40))))
    expect(card()).toBeNull()
    await act(async () => void tile.dispatchEvent(new PointerEvent('pointerup', at(40))))
  })

  test('moving onto "…" closes the last tab\'s card', async () => {
    const more = $('.ws-overflow')!
    const last = more.previousElementSibling!
    await move(last)
    expect(card()).not.toBeNull()
    await move(more, last)
    expect(card()).toBeNull()
  })
})
