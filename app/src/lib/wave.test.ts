// The desktop wave against the phone's: wave.fixture.json is TtylKit's
// VoiceWave output, written by scripts/wave-fixture.swift.

import { describe, expect, test } from 'bun:test'
import phone from './wave.fixture.json'
import { dots, follow, stopsFrom } from './wave.ts'

const SLOTS = [1, 4, 8]

describe('the voice wave matches the phone', () => {
  test('every slot runs through the same tints', () => {
    expect(Array.from({ length: 9 }, (_, slot) => stopsFrom(slot))).toEqual(phone.stops)
  })

  for (const { time, level, dots: theirs } of phone.phases)
    for (const slot of SLOTS)
      test(`slot ${slot} at ${time} s, level ${level}: the same dots in the same tints`, () => {
        const ours = dots(phone.columns, phone.rows, time, level, 3)
        const tint = (stop: number) => stopsFrom(slot)[stop]
        expect(ours.map((d) => [d.column, d.row, tint(d.stop)])).toEqual(
          theirs.map(([column, row, stop]) => [column, row, phone.stops[slot]![stop!]]),
        )
        ours.forEach((d, i) => expect(d.strength).toBeCloseTo(theirs[i]![3]!, 8))
      })
})

describe("the wave's level moves as the phone's meter does", () => {
  /** What the wave shows for `targets`, a tenth of a second each, drawn thirty times a second. */
  const shown = (targets: number[]) => {
    let level = 0
    return targets.flatMap((target) => Array.from({ length: 3 }, () => (level = follow(level, target, 1 / 30))))
  }

  test('it bounces on each word: up at once, down between words', () => {
    const word = [0.9, 0.9, 0.9], gap = [0, 0, 0]
    const levels = shown([...word, ...gap, ...word])
    expect(levels[2]).toBeGreaterThan(0.8)
    expect(Math.min(...levels.slice(15, 18))).toBeLessThan(0.25)
    expect(Math.max(...levels.slice(18))).toBeGreaterThan(0.8)
  })

  test('it falls slower than it rises', () => {
    expect(1 - follow(1, 0, 1 / 30)).toBeLessThan(follow(0, 1, 1 / 30))
  })

  test('a stalled frame moves it no further than a quarter second would, and time never runs back', () => {
    expect(follow(0, 1, 10)).toBe(follow(0, 1, 0.25))
    expect(follow(0.5, 1, -1)).toBe(0.5)
  })
})
