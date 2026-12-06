// The desktop wave against the phone's: wave.fixture.json is TtylKit's
// VoiceWave output, written by scripts/wave-fixture.swift.

import { describe, expect, test } from 'bun:test'
import phone from './wave.fixture.json'
import { dots, stopsFrom } from './wave.ts'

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
