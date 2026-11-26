import { describe, expect, test } from 'bun:test'
import { GAP, MIN_W, Tiling, type Rect } from './tiling.ts'

// The same cases as the shell's tiling tests (app/src-tauri/src/tiling.rs).
const AREA: Rect = { x: 172, y: 37, w: 1256, h: 700 }

function tiling(ids: string[]): Tiling {
  const t = new Tiling()
  for (const id of ids) t.insert(id, AREA)
  return t
}

describe('tiling', () => {
  test('one box fills the area', () => {
    expect(tiling(['a']).rects(AREA)).toEqual([['a', AREA]])
  })

  test('new boxes open side by side and share the width', () => {
    const r = tiling(['a', 'b', 'c']).rects(AREA)
    const ws = r.map(([, x]) => x.w)
    for (const w of ws) expect(Math.abs(w - ws[0])).toBeLessThanOrEqual(1)
    expect(r[0][1].x).toBe(AREA.x)
    expect(r[2][1].x + r[2][1].w).toBe(AREA.x + AREA.w)
    expect(r[1][1].x).toBe(r[0][1].x + r[0][1].w + GAP)
  })

  test('past the minimum width, boxes stack in the emptiest column', () => {
    const t = tiling(['a', 'b', 'c', 'd', 'e'])
    expect(t.ids()).toEqual(['a', 'b', 'e', 'c', 'd'])
    const c = t.rect('c', AREA)!
    const d = t.rect('d', AREA)!
    expect(d.x).toBe(c.x)
    expect(d.y).toBe(c.y + c.h + GAP)
    expect(d.y + d.h).toBe(AREA.y + AREA.h)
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

  test('a new box takes an even share after a resize', () => {
    const t = tiling(['a', 'b'])
    t.resize(AREA, 'a', 'right', AREA.x + 900, 0)
    t.insert('c', AREA)
    expect(Math.abs(t.rect('c', AREA)!.w - (AREA.w - 2 * GAP) / 3)).toBeLessThan(2)
  })

  test('a side panel widens its column and gives the room back', () => {
    const area = { x: 0, y: 0, w: 1216, h: 800 }
    const t = new Tiling()
    for (const id of ['a', 'b', 'c']) t.insert(id, area)
    expect(t.widen('a', area, 360)).toBe(true)
    expect(t.rect('a', area)!.w).toBe(560)
    expect(t.rect('b', area)!.w).toBe(320)
    expect(t.widen('a', area, -360)).toBe(true)
    expect(t.rect('a', area)!.w).toBe(320)
    const one = new Tiling()
    one.insert('a', area)
    expect(one.widen('a', area, 360)).toBe(false)
  })
})
