import { describe, expect, test } from 'bun:test'
import { applyStepInput, editOf, editRows, editStat, type LiveEdit } from './stepEdit.ts'
import { changesTabId, parseChangesTab, totalsLine } from './changes.ts'

describe('editRows', () => {
  test('shared lines at the ends are context, the lines between are removed then added', () => {
    const rows = editRows({ old: 'a\nb\nc\nd\ne', new: 'a\nb\nX\nY\nd\ne' })
    expect(rows).toEqual([
      { t: 'ctx', text: 'a' },
      { t: 'ctx', text: 'b' },
      { t: 'del', text: 'c' },
      { t: 'add', text: 'X' },
      { t: 'add', text: 'Y' },
      { t: 'ctx', text: 'd' },
      { t: 'ctx', text: 'e' },
    ])
  })
  test('only two lines of context each side', () => {
    const rows = editRows({ old: '1\n2\n3\n4\nold\n5\n6\n7\n8', new: '1\n2\n3\n4\nnew\n5\n6\n7\n8' })
    expect(rows.filter((r) => r.t === 'ctx').map((r) => r.text)).toEqual(['3', '4', '5', '6'])
  })
  test('a whole write is all added, and the empty side is empty', () => {
    expect(editRows({ old: '', new: 'a\nb\n' })).toEqual([{ t: 'add', text: 'a' }, { t: 'add', text: 'b' }])
    expect(editStat(editRows({ old: 'a', new: '' }))).toEqual({ add: 0, del: 1 })
  })
  test('identical sides change nothing', () => {
    expect(editStat(editRows({ old: 'same', new: 'same' }, 0))).toEqual({ add: 0, del: 0 })
  })
})

describe('applyStepInput', () => {
  const ev = (field: string, append: string, path?: string) => ({ type: 'step_input' as const, mate_id: 'c_1', id: 't1', field, append, ...(path ? { path } : {}) })
  test('grows each side by what came, in order', () => {
    let l: Record<string, LiveEdit> = {}
    l = applyStepInput(l, ev('old_string', 'foo', '/a.ts'))
    l = applyStepInput(l, ev('new_string', 'ba'))
    l = applyStepInput(l, ev('new_string', 'r'))
    expect(l.t1).toEqual({ path: '/a.ts', old: 'foo', new: 'bar' })
  })
  test('Write content is the new side', () => {
    expect(applyStepInput({}, ev('content', 'hi', '/a.ts')).t1).toEqual({ path: '/a.ts', old: '', new: 'hi' })
  })
  test('keeps the latest calls only', () => {
    let l: Record<string, LiveEdit> = {}
    for (let i = 0; i < 40; i++) l = applyStepInput(l, { ...ev('content', 'x'), id: `t${i}` })
    expect(Object.keys(l).length).toBe(24)
    expect(l.t39).toBeDefined()
    expect(l.t0).toBeUndefined()
  })
  test('the step shows its own change once whole, else what streamed', () => {
    const whole = { edits: [{ old: 'a', new: 'b' }] }
    expect(editOf(whole, { old: 'x', new: 'y' })).toBe(whole)
    expect(editOf(undefined, { old: 'x', new: 'y' })).toEqual({ write: false, edits: [{ old: 'x', new: 'y' }], cut: false })
    expect(editOf(undefined, { old: '', new: '' })).toBeUndefined()
  })
})

describe('changes tab', () => {
  test('the id round-trips and other tabs are not it', () => {
    expect(parseChangesTab(changesTabId('m_12'))).toBe('m_12')
    expect(parseChangesTab('pr:a/b#1')).toBeNull()
    expect(parseChangesTab('changes:')).toBeNull()
  })
  test('the totals line', () => {
    expect(totalsLine(1, 4, 0)).toBe('1 file +4 −0')
    expect(totalsLine(3, 40, 12)).toBe('3 files +40 −12')
  })
})
