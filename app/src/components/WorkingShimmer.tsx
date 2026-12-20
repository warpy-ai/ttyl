import { useEffect, useRef } from 'react'

// A running mate's mark (docs/DESIGN.md, "Status"): a diagonal band of
// dither cells sweeping across its tile's face, in ink. The cells are
// thresholded against the phone's 8×8 Bayer matrix (ios/App/Dither.metal),
// on a grid fixed to the tile. Prototype: docs/designs/working-dither.html.

/** The phone's 8×8 Bayer matrix, row by row. */
const BAYER = [
  0, 32, 8, 40, 2, 34, 10, 42, 48, 16, 56, 24, 50, 18, 58, 26, 12, 44, 4, 36, 14, 46, 6, 38, 60, 28, 52, 20, 62, 30, 54, 22, 3, 35, 11, 43, 1, 33, 9,
  41, 51, 19, 59, 27, 49, 17, 57, 25, 15, 47, 7, 39, 13, 45, 5, 37, 63, 31, 55, 23, 61, 29, 53, 21,
]

/** The threshold a cell at column `i`, row `j` must beat to light, in (0, 1). */
export function threshold(i: number, j: number): number {
  return (BAYER[(((j % 8) + 8) % 8) * 8 + (((i % 8) + 8) % 8)]! + 0.5) / 64
}

/** One sweep across the tile, in seconds. */
export const PERIOD = 1.4

/**
 * The band's strength at a point of a `size` px tile, for a band centred at
 * `pos` along the diagonal (-1.5 before the top-left corner, 1.5 past the
 * bottom-right, 0 mid-tile). The prototype's 0.9 × 0.3 wide band was faint
 * at 18 px, so this one is fuller and a little wider.
 */
export function band(x: number, y: number, size: number, pos: number): number {
  const r = size / 2
  const u = (x - r + (y - r)) / size
  return Math.exp(-(((u - pos) / 0.42) ** 2))
}

/** Where the band is at time `t` (s) for a tile at `phase` (0..1). */
export function bandAt(t: number, phase: number): number {
  return (((t / PERIOD + phase) % 1) + 1) % 1 * 3 - 1.5
}

/**
 * Whether a point lies inside the tile's rounded square (corner radius 30%
 * of `size`, styles.css `.mate-tile`), kept 1 px in from its edge so no cell
 * pokes past the rim.
 */
export function inside(x: number, y: number, size: number): boolean {
  const r = size * 0.3
  const dx = Math.max(r - x, 0, x - (size - r))
  const dy = Math.max(r - y, 0, y - (size - r))
  return Math.hypot(dx, dy) <= r - 1 && x >= 1 && y >= 1 && x <= size - 1 && y <= size - 1
}

/**
 * The most of the tile the band may light at once, per scheme. Uncapped, its
 * middle lit ~70% of the cells in solid ink and hid the glyph for ~0.3 s a
 * sweep. Dark ink on a pale tile reads heavier than light ink on a dark one,
 * so light mode lights fewer.
 */
export const PEAK = { dark: 0.4, light: 0.25 } as const

/**
 * Which cells of a `size` px tile with `cell` px cells light for a band at
 * `pos`, capped at `peak` (0..1) of them.
 */
export function cells(size: number, cell: number, pos: number, peak: number = PEAK.dark): [number, number][] {
  const n = Math.round(size / cell)
  const lit: [number, number][] = []
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      const x = (i + 0.5) * cell, y = (j + 0.5) * cell
      if (!inside(x, y, size)) continue
      const a = Math.min(band(x, y, size, pos), peak)
      if (a > 0.02 && a > threshold(i, j)) lit.push([i, j])
    }
  return lit
}

/** A mate number's phase, so two working tiles sweep out of step. */
export const phaseOf = (n: number) => (n * 0.618034) % 1

/**
 * `lit` is the last frame's cells, so a frame that lights the same ones isn't
 * painted again. `tint` is set on a tinted shimmer: its canvas's own colour.
 */
type Layer = { canvas: HTMLCanvasElement; cell: number; phase: number; lit?: string; tint?: string }

// One requestAnimationFrame drives every shimmer. It runs only while one is
// mounted, which is only while some mate is running.
const layers = new Set<Layer>()
let frame = 0
/** Redraws at most this often: the cells step anyway, so 24 fps looks the same as 60. */
const FRAME_MS = 1000 / 24
let last = 0
/** The ink and the band's cap, read again at most once a second (a theme change shows within it). */
type Ink = { color: string; peak: number }
let paint: Ink = { color: '', peak: PEAK.dark }
let paintAt = -Infinity

const reducedMotion = () => typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches

function ink(): Ink {
  const root = document.documentElement
  const css = getComputedStyle(root)
  const color = css.getPropertyValue('--ring').trim() || css.getPropertyValue('--text').trim() || 'currentcolor'
  // lib/appearance.ts sets the scheme on <html>.
  return { color, peak: root.style.colorScheme === 'light' ? PEAK.light : PEAK.dark }
}

function draw(L: Layer, pos: number, { color, peak }: Ink) {
  const c = L.canvas
  const size = c.clientWidth
  if (!size) return
  const dpr = devicePixelRatio || 1
  const px = Math.round(size * dpr)
  const lit = cells(size, L.cell, pos, peak)
  const key = `${px} ${color} ${lit.join(' ')}`
  if (key === L.lit) return
  L.lit = key
  if (c.width !== px) (c.width = px), (c.height = px)
  const ctx = c.getContext('2d')
  if (!ctx) return
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.clearRect(0, 0, size, size)
  ctx.fillStyle = color
  for (const [i, j] of lit) ctx.fillRect(i * L.cell, j * L.cell, L.cell, L.cell)
}

const inkFor = (L: Layer, base: Ink): Ink => (L.tint ? { ...base, color: L.tint } : base)

function tick(ms: number) {
  frame = layers.size ? requestAnimationFrame(tick) : 0
  if (ms - last < FRAME_MS) return
  last = ms
  if (ms - paintAt > 1000) {
    paint = ink()
    paintAt = ms
    for (const L of layers) if (L.tint !== undefined) L.tint = getComputedStyle(L.canvas).color
  }
  for (const L of layers) draw(L, bandAt(ms / 1000, L.phase), inkFor(L, paint))
}

/**
 * The shimmer on its parent tile, under its glyph (styles.css), which must be positioned: a canvas the
 * tile's size, clipped to its rounded square. `cell` is the dither cell in
 * px (1.5 on an 18 px stack tile, 2 in a box header). A `tinted` shimmer
 * paints in the tile's CSS colour instead of the ring's. Under Reduce Motion
 * it holds one still frame with the band mid-tile.
 */
export function WorkingShimmer({ cell, phase = 0, tinted = false }: { cell: number; phase?: number; tinted?: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const canvas = ref.current
    if (!canvas) return
    const L: Layer = { canvas, cell, phase, tint: tinted ? getComputedStyle(canvas).color : undefined }
    if (reducedMotion()) {
      draw(L, 0, inkFor(L, ink()))
      return
    }
    layers.add(L)
    if (!frame) frame = requestAnimationFrame(tick)
    return () => {
      layers.delete(L)
      if (!layers.size && frame) cancelAnimationFrame(frame), (frame = 0)
    }
  }, [cell, phase, tinted])
  return <canvas ref={ref} className="working-shimmer" aria-hidden="true" />
}
