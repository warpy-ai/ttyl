import { describe, expect, test } from 'bun:test'
import { latestOptions, optionIndex, pendingAsk } from './asks.ts'
import type { ApprovalView, MergeView, MessageView } from './types.ts'

const msg = (role: 'user' | 'mate', options?: string[]): MessageView =>
  ({ id: Math.random().toString(), mate_id: 'm1', role, text: 'x', group: null, recipients: null, reply_to: null, options, file: null, created_at: 0 }) as MessageView

describe('latestOptions', () => {
  test('only while the mate question is the latest message', () => {
    expect(latestOptions([msg('user'), msg('mate', ['a', 'b'])])).toEqual(['a', 'b'])
    expect(latestOptions([msg('mate', ['a', 'b']), msg('user')])).toEqual([])
    expect(latestOptions([])).toEqual([])
  })
})

describe('pendingAsk', () => {
  const approval = { id: 'a1', mate_id: 'm1' } as ApprovalView
  const merge = { id: 'g1', mate_id: 'm1', state: 'open' } as MergeView
  const q = [msg('mate', ['yes', 'no'])]
  test('approval, then merge, then options', () => {
    expect(pendingAsk('m1', [approval], [merge], q)?.kind).toBe('approval')
    expect(pendingAsk('m1', [], [merge], q)?.kind).toBe('merge')
    expect(pendingAsk('m1', [], [{ ...merge, state: 'merged' }], q)).toEqual({ kind: 'options', options: ['yes', 'no'] })
    expect(pendingAsk('m2', [approval], [merge], [])).toBeNull()
  })

  test('a proposed memory pass comes after a merge and before options', () => {
    const pass = { id: 'mp1', workspace: 2, mate_id: 'm1', state: 'proposed', created_at: 0 } as const
    const ms = [{ ...msg('user'), memory_pass: pass }, ...q]
    expect(pendingAsk('m1', [], [merge], ms)?.kind).toBe('merge')
    expect(pendingAsk('m1', [], [], ms)).toEqual({ kind: 'memory_pass', pass })
    // Once answered, the options are next again.
    const answered = [{ ...msg('user'), memory_pass: { ...pass, state: 'accepted' as const } }, ...q]
    expect(pendingAsk('m1', [], [], answered)?.kind).toBe('options')
  })
})

describe('optionIndex', () => {
  test('maps digit keys to options that exist', () => {
    expect(optionIndex('Digit1', 3)).toBe(0)
    expect(optionIndex('Numpad3', 3)).toBe(2)
    expect(optionIndex('Digit4', 3)).toBeNull()
    expect(optionIndex('Digit0', 3)).toBeNull()
    expect(optionIndex('KeyA', 3)).toBeNull()
  })
})
