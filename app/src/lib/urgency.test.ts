import { describe, expect, test } from 'bun:test'
import type { Status } from './types.ts'
import { mostUrgent, needsYou } from './urgency.ts'

const mates = (...s: Status[]) => s.map((status) => ({ status }))

describe("a workspace's outline", () => {
  test('ask beats error, error beats stalled', () => {
    expect(mostUrgent(mates('error', 'running', 'ask', 'stalled'))).toBe('ask')
    expect(mostUrgent(mates('stalled', 'running', 'error'))).toBe('error')
    expect(mostUrgent(mates('waiting', 'stalled', 'running'))).toBe('stalled')
    expect(mostUrgent(mates('waiting', 'stalled'))).toBe('stalled')
  })

  test('running draws no outline: its tile shimmers instead', () => {
    expect(mostUrgent(mates('running', 'waiting'))).toBeNull()
  })

  test('the order the mates come in does not matter', () => {
    expect(mostUrgent(mates('ask', 'error'))).toBe('ask')
    expect(mostUrgent(mates('error', 'ask'))).toBe('ask')
  })

  test('mates that are all waiting, or none at all, draw no outline', () => {
    expect(mostUrgent(mates('waiting', 'waiting'))).toBeNull()
    expect(mostUrgent([])).toBeNull()
  })
})

describe('needs you', () => {
  test('a mate in ask or error needs you', () => {
    expect(needsYou(mates('waiting', 'ask'))).toBe(true)
    expect(needsYou(mates('running', 'error'))).toBe(true)
  })

  test('running, stalled and waiting mates do not', () => {
    expect(needsYou(mates('running', 'stalled', 'waiting'))).toBe(false)
    expect(needsYou([])).toBe(false)
  })
})
