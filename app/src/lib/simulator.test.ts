import { describe, expect, test } from 'bun:test'
import { usesSimulator } from './simulator.ts'
import type { TurnView } from './types.ts'

const turn = (...entries: TurnView['entries']): TurnView[] => [{ turn: 't', started_at: 0, entries }]

describe('usesSimulator', () => {
  test('a mate that ran simctl or xcodebuild uses it', () => {
    expect(usesSimulator(turn({ kind: 'tool', text: 'Bash xcrun simctl boot X', at: 1 }))).toBe(true)
    expect(usesSimulator(turn({ kind: 'tool', text: 'Bash build', input: 'xcodebuild -scheme Ttyl', at: 1 }))).toBe(true)
  })
  test('a mate with no such command, or only talking about it, does not', () => {
    expect(usesSimulator([])).toBe(false)
    expect(usesSimulator(turn({ kind: 'tool', text: 'Bash bun test', at: 1 }))).toBe(false)
    expect(usesSimulator(turn({ kind: 'text', text: 'I could use simctl here', at: 1 }))).toBe(false)
  })
})
