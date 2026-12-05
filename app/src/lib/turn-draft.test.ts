import { describe, expect, test } from 'bun:test'
import { mergeTurn } from './store.ts'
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
