import { describe, expect, test } from 'bun:test'
import { MIN_W, SPACING, Tiling, type Rect } from './tiling.ts'

const AREA: Rect = { x: 172, y: 37, w: 1256, h: 700 }

for (const [style, { gap: GAP }] of Object.entries(SPACING)) describe(`tiling, ${style}`, () => {
  function make(): Tiling {
    const t = new Tiling()
    t.gap = GAP
    return t
  }

  function tiling(ids: string[]): Tiling {
    const t = make()
    for (const id of ids) t.insert(id, AREA)
    return t
  }

  test('one box fills the area', () => {
    expect(tiling(['a']).rects(AREA)).toEqual([['a', AREA]])
  })

  test('the browser panel takes the first column alone, the boxes share the rest', () => {
    const t = tiling(['a', 'browser:1', 'b'])
    const r = new Map(t.rects(AREA))
    expect(r.get('browser:1')).toMatchObject({ x: AREA.x, y: AREA.y, h: AREA.h })
    expect(r.get('a')!.x).toBe(r.get('b')!.x)
    expect(r.get('browser:1')!.w).toBeGreaterThan(r.get('a')!.w * 2.5)
    expect(tiling(['browser:1']).rects(AREA)).toEqual([['browser:1', AREA]])
  })

  /** Rows × columns, read from where the boxes land. */
  function shape(t: Tiling): [number, number] {
    const xs = t.rects(AREA).map(([, r]) => r.x)
    const cols = [...new Set(xs)]
    return [Math.max(...cols.map((x) => xs.filter((v) => v === x).length)), cols.length]
  }

  test('boxes open in a balanced grid', () => {
    const ids = 'abcdefghijkl'.split('')
    const want: [number, number][] = [[1, 1], [1, 2], [2, 2], [2, 2], [2, 3], [2, 3], [3, 3], [3, 3], [3, 3]]
    want.forEach((s, i) => expect(shape(tiling(ids.slice(0, i + 1)))).toEqual(s))
  })

  test('two boxes open side by side and share the width', () => {
    const r = tiling(['a', 'b']).rects(AREA)
    expect(Math.abs(r[0][1].w - r[1][1].w)).toBeLessThanOrEqual(1)
    expect(r[0][1].x).toBe(AREA.x)
    expect(r[1][1].x).toBe(r[0][1].x + r[0][1].w + GAP)
    expect(r[1][1].x + r[1][1].w).toBe(AREA.x + AREA.w)
    for (const [, x] of r) expect(x.h).toBe(AREA.h)
  })

  test('three boxes: c sits under a and b runs the full height', () => {
    const t = tiling(['a', 'b', 'c'])
    const a = t.rect('a', AREA)!
    const b = t.rect('b', AREA)!
    const c = t.rect('c', AREA)!
    expect(c.x).toBe(a.x)
    expect(c.y).toBe(a.y + a.h + GAP)
    expect(b.x).toBe(a.x + a.w + GAP)
    expect(b.h).toBe(AREA.h)
  })

  test('the grid fills in reading order', () => {
    const t = tiling(['a', 'b', 'c', 'd', 'e'])
    expect(t.ids()).toEqual(['a', 'b', 'c', 'd', 'e'])
    const y0 = t.rect('a', AREA)!.y
    for (const id of ['b', 'c']) expect(t.rect(id, AREA)!.y).toBe(y0)
    expect(t.rect('d', AREA)!.x).toBe(t.rect('a', AREA)!.x)
    expect(t.rect('e', AREA)!.x).toBe(t.rect('b', AREA)!.x)
    expect(t.rect('c', AREA)!.h).toBe(AREA.h)
  })

  test('no more columns than fit at the minimum width', () => {
    const area = { x: 0, y: 0, w: 2 * MIN_W + GAP, h: 900 }
    const t = make()
    for (const id of 'abcdefghij'.split('')) t.insert(id, area)
    for (const [, r] of t.rects(area)) expect(r.w).toBeGreaterThanOrEqual(MIN_W)
    expect(new Set(t.rects(area).map(([, r]) => r.x)).size).toBe(2)
  })

  test('closing a box reflows the grid', () => {
    const t = tiling(['a', 'b', 'c', 'd', 'e'])
    t.remove('c')
    expect(shape(t)).toEqual([2, 2])
    t.remove('a')
    t.remove('b')
    expect(shape(t)).toEqual([1, 2])
  })

  test('closing a box gives its space back', () => {
    const t = tiling(['a', 'b'])
    expect(t.remove('b')).toBe(true)
    expect(t.rects(AREA)).toEqual([['a', AREA]])
  })

  test('dropping one box on another swaps their places', () => {
    const t = tiling(['a', 'b', 'c'])
    const a = t.rect('a', AREA)
    const c = t.rect('c', AREA)
    expect(t.swap('a', 'c')).toBe(true)
    expect(t.rect('c', AREA)).toEqual(a)
    expect(t.rect('a', AREA)).toEqual(c)
  })

  test('dragging an edge moves the split, never below the minimum', () => {
    const t = tiling(['a', 'b'])
    expect(t.edges('a')).toEqual({ left: false, right: true, top: false, bottom: false })
    t.resize(AREA, 'a', 'right', AREA.x + 800, 0)
    const a = t.rect('a', AREA)!
    expect(Math.abs(a.x + a.w + GAP / 2 - (AREA.x + 800))).toBeLessThanOrEqual(1)
    t.resize(AREA, 'b', 'left', AREA.x + 5000, 0)
    expect(t.rect('b', AREA)!.w).toBe(MIN_W)
    expect(t.resize(AREA, 'a', 'left', 0, 0)).toBe(false)
  })

  test('a resize survives a box opening in its column', () => {
    const t = tiling(['a', 'b'])
    t.resize(AREA, 'a', 'right', AREA.x + 900, 0)
    const w = t.rect('a', AREA)!.w
    const gen = t.generation
    t.insert('c', AREA)
    expect(t.generation).toBe(gen)
    expect(t.rect('a', AREA)!.w).toBe(w)
    expect(t.rect('c', AREA)!.w).toBe(w)
  })

  test('a reflow that moves boxes between columns resets the widths', () => {
    const t = tiling(['a', 'b', 'c', 'd'])
    t.resize(AREA, 'a', 'right', AREA.x + 900, 0)
    const gen = t.generation
    t.insert('e', AREA)
    expect(t.generation).toBe(gen + 1)
    const ws = ['a', 'b', 'c'].map((id) => t.rect(id, AREA)!.w)
    for (const w of ws) expect(Math.abs(w - ws[0])).toBeLessThanOrEqual(1)
  })

  test('a side panel widens its column and gives the room back', () => {
    const area = { x: 0, y: 0, w: 1216, h: 800 }
    const t = make()
    for (const id of ['a', 'b', 'c', 'd', 'e']) t.insert(id, area)
    expect(t.widen('a', area, 360)).toBe(true)
    expect(t.rect('a', area)!.w).toBe(area.w - 2 * (MIN_W + GAP))
    expect(t.rect('b', area)!.w).toBe(MIN_W)
    expect(t.widen('a', area, -360)).toBe(true)
    expect(t.rect('a', area)!.w).toBe(320)
    const one = make()
    one.insert('a', area)
    expect(one.widen('a', area, 360)).toBe(false)
  })
})

test('switching the panel style keeps every box in its place and share', () => {
  const t = new Tiling()
  for (const id of ['a', 'b', 'c', 'd']) t.insert(id, AREA)
  t.resize(AREA, 'a', 'right', AREA.x + 800, 0)
  t.resize(AREA, 'b', 'bottom', 0, AREA.y + 250)
  const look = () => {
    const rs = new Map(t.rects(AREA))
    const share = (x: string, y: string, side: 'w' | 'h') => rs.get(x)![side] / (rs.get(x)![side] + rs.get(y)![side])
    return { ids: t.ids(), across: share('a', 'b', 'w'), down: share('b', 'd', 'h') }
  }
  const cards = look()
  t.gap = SPACING.seamless.gap
  const seamless = look()
  expect(seamless.ids).toEqual(cards.ids)
  expect(Math.abs(seamless.across - cards.across)).toBeLessThan(0.002)
  expect(Math.abs(seamless.down - cards.down)).toBeLessThan(0.002)
  t.gap = SPACING.cards.gap
  expect(look()).toEqual(cards)
})
