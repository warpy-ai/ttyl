// Tiling for the sessions in the one window (views/Window.tsx):
//
// - Every open box has a place. Boxes sit in columns side by side, each
//   column holding one or more boxes stacked top to bottom.
// - The boxes make a balanced grid, filled in reading order: 1 box is
//   1×1, 2 are 1 row × 2 columns, 3–4 are 2×2, 5–6 are 2×3, 7–9 are 3×3,
//   and so on (ceil(√n) columns, never more than fit at the minimum
//   width). A short last row leaves its gaps on the right, where the box
//   above stretches down to fill them: with 3 boxes, a and b share the
//   top row, c sits under a and b runs the full height.
// - The shared browser panel takes the first column alone, three times as
//   wide as the rest together; the boxes stack beside it, two rows to a
//   column before a new column opens.
// - Opening or closing a box reflows the grid. Sizes the person dragged
//   survive while every box stays in its column; otherwise they reset.
// - Dropping a box onto another swaps their places.
// - Dragging the edge between two neighbours moves the split.

import { browserTileOf } from './browser.ts'
import type { Appearance } from './theme.ts'

export interface Rect {
  x: number
  y: number
  w: number
  h: number
}

export type Edge = 'left' | 'right' | 'top' | 'bottom'
export type Edges = Record<Edge, boolean>

/**
 * Per panel style, the room between boxes and between the boxes and the
 * window's sides. Seamless draws its 1 px gap as the line between panes.
 */
export const SPACING: Record<Appearance['style'], { gap: number; margin: number }> = {
  cards: { gap: 6, margin: 6 },
  seamless: { gap: 1, margin: 0 },
}
export const MIN_W = 320
/** How much wider a box gets with its side panel open. */
export const PANEL_W = 360
export const MIN_H = 200

interface Cell {
  id: string
  weight: number
}
interface Column {
  weight: number
  cells: Cell[]
}

const noEdges: Edges = { left: false, right: false, top: false, bottom: false }

function split(start: number, total: number, weights: number[], gap: number): [number, number][] {
  const n = weights.length
  if (n === 0) return []
  const free = Math.max(0, total - gap * (n - 1))
  const sum = Math.max(Number.EPSILON, weights.reduce((a, b) => a + b, 0))
  const out: [number, number][] = []
  let at = start
  weights.forEach((w, i) => {
    const len = i + 1 === n ? start + total - at : Math.round((free * w) / sum)
    out.push([at, len])
    at += len + gap
  })
  return out
}

const mean = (ws: number[]) => (ws.length ? ws.reduce((a, b) => a + b, 0) / ws.length : 1)
const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi)

export class Tiling {
  /** The room between boxes. Changing it keeps every box's place and share. */
  gap = SPACING.cards.gap
  private cols: Column[] = []
  /** The boxes in reading order: left to right, then top to bottom. */
  private order: string[] = []
  /** The most columns that fit, from the last area seen. */
  private limit = Number.POSITIVE_INFINITY
  /**
   * Goes up whenever a reflow moves a box to another column and resets
   * the column widths, so callers can redo any widening (side panels).
   */
  generation = 0

  ids(): string[] {
    return [...this.order]
  }

  contains(id: string): boolean {
    return this.find(id) != null
  }

  private find(id: string): [number, number] | null {
    for (let ci = 0; ci < this.cols.length; ci++) {
      const ri = this.cols[ci].cells.findIndex((x) => x.id === id)
      if (ri >= 0) return [ci, ri]
    }
    return null
  }

  private maxCols(area: Rect): number {
    return Math.max(1, Math.floor((area.w + this.gap) / (MIN_W + this.gap)))
  }

  /** Gives a new box a place, the last one or the `first`. Does nothing if it already has one. */
  insert(id: string, area: Rect, first = false): void {
    this.limit = this.maxCols(area)
    if (this.contains(id)) return
    if (first) this.order.unshift(id)
    else this.order.push(id)
    this.reflow()
  }

  remove(id: string): boolean {
    const i = this.order.indexOf(id)
    if (i < 0) return false
    this.order.splice(i, 1)
    this.reflow()
    return true
  }

  /** Lays the boxes out in the balanced grid for their count. */
  private reflow(): void {
    const wide = this.limit > 1 && this.order.length > 1 ? this.order.find((id) => browserTileOf(id) != null) : undefined
    const rest = this.order.filter((id) => id !== wide)
    const n = rest.length
    const count = n ? Math.min(Math.ceil(Math.sqrt(wide ? n / 2 : n)), this.limit - (wide ? 1 : 0)) : 0
    const next: string[][] = Array.from({ length: count }, () => [])
    rest.forEach((id, i) => next[i % count].push(id))
    if (wide) next.unshift([wide])
    const was = new Map<string, number>()
    this.cols.forEach((c, ci) => c.cells.forEach((x) => was.set(x.id, ci)))
    const stays = this.cols.length === next.length && next.every((ids, ci) => ids.every((id) => (was.get(id) ?? ci) === ci))
    if (!stays) {
      this.cols = next.map((ids, ci) => ({ weight: wide && ci === 0 ? 3 * count : 1, cells: ids.map((id) => ({ id, weight: 1 })) }))
      this.generation++
      return
    }
    next.forEach((ids, ci) => {
      const col = this.cols[ci]
      const same = ids.length === col.cells.length && ids.every((id, ri) => col.cells[ri].id === id)
      if (!same) col.cells = ids.map((id) => ({ id, weight: 1 }))
    })
  }

  /** Swaps two boxes' places; sizes stay with the places. */
  swap(a: string, b: string): boolean {
    const pa = this.find(a)
    const pb = this.find(b)
    if (!pa || !pb || a === b) return false
    this.cols[pa[0]].cells[pa[1]].id = b
    this.cols[pb[0]].cells[pb[1]].id = a
    const ia = this.order.indexOf(a)
    const ib = this.order.indexOf(b)
    this.order[ia] = b
    this.order[ib] = a
    return true
  }

  balance(): void {
    for (const c of this.cols) {
      c.weight = 1
      for (const x of c.cells) x.weight = 1
    }
  }

  /**
   * Makes `id`'s column `dw` wider (narrower when negative), taking the
   * room from the other columns; none goes under MIN_W. A box opening or
   * closing its side panel.
   */
  widen(id: string, area: Rect, dw: number): boolean {
    const at = this.find(id)
    if (!at) return false
    const ci = at[0]
    const widths = split(area.x, area.w, this.cols.map((c) => c.weight), this.gap).map((s) => s[1])
    if (widths.length < 2) return false
    const others = widths.reduce((a, w, i) => (i === ci ? a : a + w), 0)
    const spare = widths.reduce((a, w, i) => (i === ci ? a : a + Math.max(0, w - MIN_W)), 0)
    const d = dw >= 0 ? Math.min(dw, spare) : Math.max(dw, MIN_W - widths[ci])
    if (Math.abs(d) < 1) return false
    const next = widths.map((w, i) => {
      if (i === ci) return w + d
      if (d > 0) return w - (spare > 0 ? (d * Math.max(0, w - MIN_W)) / spare : 0)
      return w - (d * w) / Math.max(others, Number.EPSILON)
    })
    this.cols.forEach((c, i) => (c.weight = Math.max(1, next[i])))
    return true
  }

  rects(area: Rect): [string, Rect][] {
    const out: [string, Rect][] = []
    const xs = split(area.x, area.w, this.cols.map((c) => c.weight), this.gap)
    this.cols.forEach((col, ci) => {
      const [x, w] = xs[ci]
      const ys = split(area.y, area.h, col.cells.map((c) => c.weight), this.gap)
      col.cells.forEach((cell, ri) => out.push([cell.id, { x, y: ys[ri][0], w, h: ys[ri][1] }]))
    })
    return out
  }

  rect(id: string, area: Rect): Rect | undefined {
    return this.rects(area).find(([i]) => i === id)?.[1]
  }

  /** The box whose place holds the point, other than `except`. */
  hit(area: Rect, x: number, y: number, except: string): string | undefined {
    return this.rects(area).find(([id, r]) => id !== except && x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h)?.[0]
  }

  edges(id: string): Edges {
    const at = this.find(id)
    if (!at) return noEdges
    const [ci, ri] = at
    return { left: ci > 0, right: ci + 1 < this.cols.length, top: ri > 0, bottom: ri + 1 < this.cols[ci].cells.length }
  }

  /** Moves the split on `edge` of `id`'s place to the point. */
  resize(area: Rect, id: string, edge: Edge, x: number, y: number): boolean {
    const at = this.find(id)
    if (!at) return false
    const [ci, ri] = at
    const across = edge === 'left' || edge === 'right'
    const items: { weight: number }[] = across ? this.cols : this.cols[ci].cells
    const a = edge === 'left' ? ci - 1 : edge === 'top' ? ri - 1 : across ? ci : ri
    if (a < 0 || a + 1 >= items.length) return false
    const weights = items.map((c) => c.weight)
    const spans = across ? split(area.x, area.w, weights, this.gap) : split(area.y, area.h, weights, this.gap)
    const [start] = spans[a]
    const [bStart, bLen] = spans[a + 1]
    const pair = bStart + bLen - start - this.gap
    const min = across ? MIN_W : MIN_H
    const first = clamp((across ? x : y) - this.gap / 2 - start, Math.min(min, pair / 2), Math.max(pair - min, pair / 2))
    const total = items[a].weight + items[a + 1].weight
    const next = (total * first) / pair
    if (Math.abs(next - items[a].weight) < 1e-9) return false
    items[a].weight = next
    items[a + 1].weight = total - next
    return true
  }
}
