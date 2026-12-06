// The phone's voice wave (TtylKit's `VoiceWave`, ios/TtylKit/Sources/TtylKit/Voice.swift),
// dot for dot: a dot matrix where three sine strands cross and swell with
// the voice's level, tapering at both ends. Each dot takes one of two
// neighbouring gradient stops, picked by the 8×8 Bayer threshold at its
// place, so the gradient reads as dithered. wave.test.ts holds it to the
// phone's own output.

import { threshold } from '../components/WorkingShimmer.tsx'

/** The dot grid's pitch, in px. */
export const CELL = 3

export type Dot = {
  column: number
  row: number
  /** The index of its gradient stop. */
  stop: number
  /** How strongly it's lit, 0 to 1: its size and opacity. */
  strength: number
}

/** Each strand's frequency across the wave, speed, amplitude and phase. */
const STRANDS = [
  { frequency: 2.1, speed: 3.1, amplitude: 1, phase: 0 },
  { frequency: 3.4, speed: -2.3, amplitude: 0.75, phase: 1.7 },
  { frequency: 1.4, speed: 1.6, amplitude: 0.55, phase: 3.3 },
]

/**
 * The lit dots of a wave `columns` by `rows` at `time` seconds, for a voice
 * `level` from 0 (silence: the strands lie on the middle line) to 1,
 * coloured between `stops` gradient stops left to right.
 */
export function dots(columns: number, rows: number, time: number, level: number, stops: number): Dot[] {
  if (columns <= 1 || rows <= 0 || stops <= 0) return []
  const mid = (rows - 1) / 2
  const swell = 0.08 + 0.92 * Math.min(Math.max(level, 0), 1)
  const out: Dot[] = []
  for (let x = 0; x < columns; x++) {
    const u = x / (columns - 1)
    const taper = Math.pow(Math.sin(Math.PI * u), 1.4)
    const ys = STRANDS.map(
      (s) => mid + Math.sin(u * Math.PI * 2 * s.frequency + time * s.speed + s.phase) * s.amplitude * taper * swell * (mid - 1),
    )
    const along = u * (stops - 1)
    const k = Math.min(Math.max(stops - 2, 0), Math.trunc(along))
    const mix = along - k
    for (let y = 0; y < rows; y++) {
      const near = ys.reduce((m, c) => Math.max(m, Math.exp((-(y - c) * (y - c)) / 1.6)), 0)
      const h = Math.max(near * (0.35 + 0.65 * taper), 0.16 * taper * Math.exp((-(y - mid) * (y - mid)) / 20))
      if (h < 0.05) continue
      const stop = stops === 1 ? 0 : mix > threshold(x, y) ? k + 1 : k
      out.push({ column: x, row: y, stop, strength: Math.min(h, 1) })
    }
  }
  return out
}

/**
 * The level the wave shows next, `dt` seconds after it showed `shown`,
 * heading for `target`: it rises at once and falls in a fraction of a
 * second, so the wave bounces on each word (TtylKit's `VoiceMeter`).
 */
export function follow(shown: number, target: number, dt: number): number {
  const rate = target > shown ? 0.025 : 0.12
  return shown + (target - shown) * (1 - Math.exp(-Math.min(Math.max(dt, 0), 0.25) / rate))
}

/** The tint slot each slot's wave goes on to. */
const NEXT = [
  4, // sky → violet
  0, // mint → sky
  0, // amber → sky
  2, // rose → amber
  3, // violet → rose
  4, // teal → violet
  2, // coral → amber
  1, // lime → mint
  0, // sand → sky
]

/**
 * The tint slots a wave runs through, starting from `slot`'s own: mint,
 * sky, violet for a mint mate.
 */
export function stopsFrom(slot: number): number[] {
  const a = ((slot % 9) + 9) % 9
  const b = NEXT[a]!
  return [a, b, NEXT[b]!]
}
