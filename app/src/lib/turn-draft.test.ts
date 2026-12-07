import { describe, expect, test } from 'bun:test'
import { draftGap, mergeTurn } from './store.ts'
import type { StreamEvent, TurnView } from './types.ts'

type TurnEvent = Extract<StreamEvent, { type: 'turn' }>
const ev = (over: Partial<TurnEvent>): TurnEvent => ({ type: 'turn', mate_id: 'm', turn: 't', started_at: 1, ...over })
const draftOf = (list: TurnView[]) => list[0]?.draft

describe('the live draft', () => {
  test('grows by the words appended to it', () => {
    let list = mergeTurn([], ev({ draft: { kind: 'text', text: 'Hel', rev: 1 } }))
    list = mergeTurn(list, ev({ draft_append: { rev: 2, text: 'lo' } }))
    list = mergeTurn(list, ev({ draft_append: { rev: 3, text: ' there' } }))
    expect(draftOf(list)).toEqual({ kind: 'text', text: 'Hello there', rev: 3 })
  })

  test('skips an append after a missed one, until the next whole draft', () => {
    let list = mergeTurn([], ev({ draft: { kind: 'text', text: 'Hel', rev: 1 } }))
    list = mergeTurn(list, ev({ draft_append: { rev: 3, text: ' there' } }))
    expect(draftOf(list)?.text).toBe('Hel')
    list = mergeTurn(list, ev({ draft: { kind: 'text', text: 'Hello there', rev: 4 } }))
    list = mergeTurn(list, ev({ draft_append: { rev: 5, text: '!' } }))
    expect(draftOf(list)?.text).toBe('Hello there!')
  })

  test('an append with no draft to extend changes nothing', () => {
    const list = mergeTurn([], ev({ draft_append: { rev: 2, text: 'lo' } }))
    expect(draftOf(list)).toBeUndefined()
  })
})

describe("the turn's plan", () => {
  test('a sent plan replaces the last one, and an event without one keeps it', () => {
    let list = mergeTurn([], ev({ plan: [{ text: 'Fix the parser', state: 'running' }] }))
    const plan = [
      { text: 'Fix the parser', state: 'done' as const },
      { text: 'Run the suite', state: 'running' as const },
    ]
    list = mergeTurn(list, ev({ plan }))
    list = mergeTurn(list, ev({ draft: { kind: 'text', text: 'Done', rev: 1 }, ended_at: 9 }))
    expect(list[0]?.plan).toEqual(plan)
  })
})

describe('draft recovery', () => {
  test('a repeated append is not applied twice', () => {
    let list = mergeTurn([], ev({ draft: { kind: 'text', text: 'Hel', rev: 1 } }))
    list = mergeTurn(list, ev({ draft_append: { rev: 2, text: 'lo' } }))
    expect(draftGap(list, ev({ draft_append: { rev: 2, text: 'lo' } }))).toBe(false)
    list = mergeTurn(list, ev({ draft_append: { rev: 2, text: 'lo' } }))
    expect(draftOf(list)?.text).toBe('Hello')
  })

  test('a skipped rev is a gap; the next one in order is not', () => {
    const list = mergeTurn([], ev({ draft: { kind: 'text', text: 'Hel', rev: 1 } }))
    expect(draftGap(list, ev({ draft_append: { rev: 2, text: 'lo' } }))).toBe(false)
    expect(draftGap(list, ev({ draft_append: { rev: 3, text: '!' } }))).toBe(true)
  })

  test('an append with no draft to extend is a gap, unless the turn ended', () => {
    expect(draftGap([], ev({ draft_append: { rev: 2, text: 'lo' } }))).toBe(true)
    const ended = mergeTurn([], ev({ ended_at: 5 }))
    expect(draftGap(ended, ev({ draft_append: { rev: 2, text: 'lo' } }))).toBe(false)
  })

  test('a whole draft is never a gap', () => {
    expect(draftGap([], ev({ draft: { kind: 'text', text: 'x', rev: 7 } }))).toBe(false)
  })

  test('a replayed older whole draft does not roll back a newer one', () => {
    let list = mergeTurn([], ev({ draft: { kind: 'text', text: 'Hello there', rev: 5 } }))
    list = mergeTurn(list, ev({ draft: { kind: 'text', text: 'Hello', rev: 3 } }))
    expect(draftOf(list)).toEqual({ kind: 'text', text: 'Hello there', rev: 5 })
    list = mergeTurn(list, ev({ draft_append: { rev: 6, text: '!' } }))
    expect(draftOf(list)?.text).toBe('Hello there!')
  })

  test('after a gap, the read turns with later appends folded in carry on', () => {
    // What useTurns does on a gap: read the turns again, then fold what
    // came while reading.
    const read = mergeTurn([], ev({ draft: { kind: 'text', text: 'Hello the', rev: 4 } }))
    const held = [ev({ draft_append: { rev: 4, text: 're' } }), ev({ draft_append: { rev: 5, text: 're' } })]
    const list = held.reduce(mergeTurn, read)
    expect(draftOf(list)).toEqual({ kind: 'text', text: 'Hello there', rev: 5 })
  })
})
