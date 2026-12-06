import { useEffect, useRef } from 'react'
import { onRepaint } from '../lib/appearance.ts'
import { CELL, dots, follow, stopsFrom } from '../lib/wave.ts'

/** Dots are filled in this many steps of opacity, one path per step and colour, rather than one fill per dot. */
const STEPS = 8

const reducedMotion = () => typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches

/** A wave's stop colours: its slot's run of tints, or ink, grey, ink with no slot. */
function colorsOf(el: Element, slot: number | undefined): string[] {
  const css = getComputedStyle(el)
  const names = slot === undefined ? ['--text', '--text-dim', '--text'] : stopsFrom(slot).map((s) => `--tint-${s + 1}`)
  return names.map((n) => css.getPropertyValue(n).trim())
}

function draw(canvas: HTMLCanvasElement, colors: string[], time: number, level: number) {
  const w = canvas.clientWidth, h = canvas.clientHeight
  if (!w || !h) return
  const dpr = devicePixelRatio || 1
  const bw = Math.round(w * dpr), bh = Math.round(h * dpr)
  if (canvas.width !== bw || canvas.height !== bh) (canvas.width = bw), (canvas.height = bh)
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.clearRect(0, 0, w, h)
  const columns = Math.floor(w / CELL), rows = Math.floor(h / CELL)
  const ox = (w - columns * CELL) / 2, oy = (h - rows * CELL) / 2
  const paths = colors.map(() => Array.from({ length: STEPS }, () => new Path2D()))
  for (const d of dots(columns, rows, time, level, colors.length)) {
    const r = 0.45 + d.strength * 0.95
    const x = ox + (d.column + 0.5) * CELL, y = oy + (d.row + 0.5) * CELL
    const path = paths[d.stop]![Math.min(STEPS - 1, Math.floor(d.strength * STEPS))]!
    path.moveTo(x + r, y)
    path.arc(x, y, r, 0, 2 * Math.PI)
  }
  paths.forEach((byStep, stop) => {
    ctx.fillStyle = colors[stop]!
    byStep.forEach((path, step) => {
      ctx.globalAlpha = Math.min(1, 0.25 + (step + 0.5) / STEPS)
      ctx.fill(path)
    })
  })
  ctx.globalAlpha = 1
}

/**
 * The phone's voice wave on a canvas that fills its parent: dots on a 3 px
 * grid where three strands swell with `level.current` (0 to 1), coloured
 * from `slot`'s tint on, or in ink with no slot. The level is read each
 * frame, so a meter's ticks don't re-render its owner, and followed as the
 * phone's meter does (`follow`). A still frame under Reduce Motion.
 */
export function VoiceWave({ slot, level }: { slot?: number; level: { readonly current: number } }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const canvas = ref.current
    if (!canvas) return
    const still = reducedMotion()
    let colors = colorsOf(canvas, slot)
    let shown = 0
    let at = performance.now() / 1000
    const paint = () => {
      if (still) return draw(canvas, colors, 0.6, 0.6)
      const now = performance.now() / 1000
      shown = follow(shown, level.current, now - at)
      at = now
      draw(canvas, colors, now, shown)
    }
    const offRepaint = onRepaint(() => {
      colors = colorsOf(canvas, slot)
      if (still) paint()
    })
    if (still) {
      const resize = new ResizeObserver(paint)
      resize.observe(canvas)
      return () => (resize.disconnect(), offRepaint())
    }
    let frame = requestAnimationFrame(function tick() {
      paint()
      frame = requestAnimationFrame(tick)
    })
    return () => (cancelAnimationFrame(frame), offRepaint())
  }, [slot, level])
  return <canvas ref={ref} aria-hidden="true" style={{ display: 'block', width: '100%', height: '100%' }} />
}
