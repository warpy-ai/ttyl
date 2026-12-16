import { describe, expect, test } from 'bun:test'
import { activityTracker } from '../src/activity.ts'
import { editOf, MAX_EDITS, MAX_SIDE, MAX_TOTAL } from '../src/edit-diff.ts'
import type { Request } from '../src/protocol.ts'

describe('editOf', () => {
  test('an Edit is one old/new pair', () => {
    expect(editOf('Edit', { file_path: '/a.ts', old_string: 'a', new_string: 'b' })).toEqual({ edits: [{ old: 'a', new: 'b' }] })
  })
  test('a Write is its text with no old side, marked whole', () => {
    expect(editOf('Write', { file_path: '/a.ts', content: 'hi' })).toEqual({ write: true, edits: [{ old: '', new: 'hi' }] })
  })
  test('a MultiEdit keeps its edits in order, skipping malformed ones', () => {
    const e = editOf('MultiEdit', { file_path: '/a.ts', edits: [{ old_string: 'a', new_string: 'b' }, 7, { old_string: 'c', new_string: 'd' }] })
    expect(e?.edits).toEqual([{ old: 'a', new: 'b' }, { old: 'c', new: 'd' }])
  })
  test('other tools and empty input carry nothing', () => {
    expect(editOf('Bash', { command: 'ls' })).toBeUndefined()
    expect(editOf('Edit', {})).toBeUndefined()
    expect(editOf('Edit', null)).toBeUndefined()
  })
  test('a big rewrite is cut: per side, per call and in edits', () => {
    const big = editOf('Edit', { old_string: 'o'.repeat(MAX_SIDE * 2), new_string: 'n'.repeat(MAX_SIDE * 2) })!
    expect(big.cut).toBe(true)
    expect(big.edits[0]!.old.length).toBe(MAX_SIDE)
    const many = editOf('MultiEdit', { edits: Array.from({ length: MAX_EDITS + 5 }, () => ({ old_string: 'o'.repeat(5000), new_string: 'n'.repeat(5000) })) })!
    expect(many.cut).toBe(true)
    expect(many.edits.length).toBeLessThanOrEqual(MAX_EDITS)
    expect(many.edits.reduce((n, p) => n + p.old.length + p.new.length, 0)).toBeLessThanOrEqual(MAX_TOTAL)
  })
})

describe('the step of an edit call', () => {
  test('goes out with its change once the whole input landed', () => {
    const sent: Request[] = []
    const a = activityTracker((f) => void sent.push(f), () => 1, 0)
    a.begin('m_1')
    a.feed({
      type: 'assistant',
      parent_tool_use_id: null,
      message: { content: [{ type: 'tool_use', id: 't1', name: 'Edit', input: { file_path: '/a.ts', old_string: 'x', new_string: 'y' } }] },
    })
    const steps = sent.flatMap((f) => (f.type === 'activity' ? (f.entries ?? []) : []))
    expect(steps.find((s) => s.id === 't1')?.edit).toEqual({ edits: [{ old: 'x', new: 'y' }] })
  })
})
