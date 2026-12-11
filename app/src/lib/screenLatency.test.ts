import { describe, expect, test } from 'bun:test'
import { screenMeter } from './screenLatency.ts'
import type { StreamEvent } from './types.ts'

const turn = (queued_at: number | undefined, extra: Partial<Extract<StreamEvent, { type: 'turn' }>> = {}): StreamEvent => ({
  type: 'turn',
  mate_id: 'm',
  turn: 't1',
  started_at: 0,
  ...(queued_at === undefined ? {} : { queued_at }),
  ...extra,
})

describe('screen latency', () => {
  test('logs one line per turn when it ends, from each event\'s stamp', () => {
    const lines: string[] = []
    let t = 0
    const note = screenMeter((l) => lines.push(l), () => t)
    for (let i = 0; i < 10; i++) {
      t = 1000 + i * 15 + 40 // each event arrives 40 ms after the worker had it
      note(turn(1000 + i * 15))
    }
    expect(lines).toEqual([])
    t = 2000
    note(turn(1960, { ended_at: 2000 }))
    expect(lines).toEqual(['screen latency: n=11 p50=40ms p95=40ms max=40ms budget=250ms'])
  })

  test('flags a turn whose p95 is over the budget', () => {
    const lines: string[] = []
    const note = screenMeter((l) => lines.push(l), () => 1000)
    for (let i = 0; i < 20; i++) note(turn(i < 18 ? 900 : 500))
    note(turn(undefined, { ended_at: 1 }))
    expect(lines[0]).toContain('OVER BUDGET')
  })

  test('events without a stamp, or from older ttyld, log nothing', () => {
    const lines: string[] = []
    const note = screenMeter((l) => lines.push(l), () => 1000)
    note(turn(undefined))
    note(turn(undefined, { ended_at: 5 }))
    expect(lines).toEqual([])
  })
})
