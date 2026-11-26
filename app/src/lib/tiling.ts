// Tiling for mate boxes, for the browser demo. The app does this in the
// shell (app/src-tauri/src/tiling.rs); the rules are the same:
//
// - Every open box has a place. Boxes sit in columns side by side, each
//   column holding one or more boxes stacked top to bottom.
// - A new box takes a share: a column of its own while one fits at the
//   minimum width, otherwise it joins the column with the fewest boxes.
// - Dropping a box onto another swaps their places.
// - Dragging the edge between two neighbours moves the split.

export interface Rect {
  x: number
  y: number
  w: number
  h: number
}

export type Edge = 'left' | 'right' | 'top' | 'bottom'
export type Edges = Record<Edge, boolean>

/** What the shell tells a box about its place. */
export interface TileInfo {
  edges: Edges
  zoomed: boolean
  /** Attached above the input bar in focus mode (⌘⇧F). */
  focus?: boolean
}

export const GAP = 8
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

export const noEdges: Edges = { left: false, right: false, top: false, bottom: false }

function split(start: number, total: number, weights: number[]): [number, number][] {
  const n = weights.length
  if (n === 0) return []
  const free = Math.max(0, total - GAP * (n - 1))
  const sum = Math.max(Number.EPSILON, weights.reduce((a, b) => a + b, 0))
  const out: [number, number][] = []
  let at = start
  weights.forEach((w, i) => {
    const len = i + 1 === n ? start + total - at : Math.round((free * w) / sum)
    out.push([at, len])
    at += len + GAP
  })
  return out
}

const mean = (ws: number[]) => (ws.length ? ws.reduce((a, b) => a + b, 0) / ws.length : 1)
const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi)

export class Tiling {
  private cols: Column[] = []

  ids(): string[] {
    return this.cols.flatMap((c) => c.cells.map((x) => x.id))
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

  private static maxCols(area: Rect): number {
    return Math.max(1, Math.floor((area.w + GAP) / (MIN_W + GAP)))
  }

  /** Gives a new box a place. Does nothing if it already has one. */
  insert(id: string, area: Rect): void {
    if (this.contains(id)) return
    if (this.cols.length < Tiling.maxCols(area)) {
      this.cols.push({ weight: mean(this.cols.map((c) => c.weight)), cells: [{ id, weight: 1 }] })
      return
    }
    // The fewest boxes; the rightmost on a tie, away from the mate dock.
    let col = this.cols[this.cols.length - 1]
    for (let i = this.cols.length - 1; i >= 0; i--) if (this.cols[i].cells.length < col.cells.length) col = this.cols[i]
    col.cells.push({ id, weight: mean(col.cells.map((c) => c.weight)) })
  }

  remove(id: string): boolean {
    const at = this.find(id)
    if (!at) return false
    const [ci, ri] = at
    this.cols[ci].cells.splice(ri, 1)
    if (this.cols[ci].cells.length === 0) this.cols.splice(ci, 1)
    return true
  }

  /** Swaps two boxes' places; sizes stay with the places. */
  swap(a: string, b: string): boolean {
    const pa = this.find(a)
    const pb = this.find(b)
    if (!pa || !pb || a === b) return false
    this.cols[pa[0]].cells[pa[1]].id = b
    this.cols[pb[0]].cells[pb[1]].id = a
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
   * closing its side panel. Mirrors tiling.rs.
   */
  widen(id: string, area: Rect, dw: number): boolean {
    const at = this.find(id)
    if (!at) return false
    const ci = at[0]
    const widths = split(area.x, area.w, this.cols.map((c) => c.weight)).map((s) => s[1])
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
    const xs = split(area.x, area.w, this.cols.map((c) => c.weight))
    this.cols.forEach((col, ci) => {
      const [x, w] = xs[ci]
      const ys = split(area.y, area.h, col.cells.map((c) => c.weight))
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
    const spans = across ? split(area.x, area.w, items.map((c) => c.weight)) : split(area.y, area.h, items.map((c) => c.weight))
    const [start] = spans[a]
    const [bStart, bLen] = spans[a + 1]
    const pair = bStart + bLen - start - GAP
    const min = across ? MIN_W : MIN_H
    const first = clamp((across ? x : y) - GAP / 2 - start, Math.min(min, pair / 2), Math.max(pair - min, pair / 2))
    const total = items[a].weight + items[a + 1].weight
    const next = (total * first) / pair
    if (Math.abs(next - items[a].weight) < 1e-9) return false
    items[a].weight = next
    items[a + 1].weight = total - next
    return true
  }
}
