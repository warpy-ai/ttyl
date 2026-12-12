import { expect, test } from 'bun:test'
import { kindsIn, matesIn, mergeEvents, newestFirst, type CrewEvent } from './crew.ts'

const ev = (seq: number, kind = 'handoff', mate_id: string | null = 'c_1'): CrewEvent => ({ seq, at: seq * 1000, kind, mate_id, run: null, detail: `d${seq}` })

test('mergeEvents folds a page in by seq, oldest first, without duplicates', () => {
  const held = [ev(1), ev(2), ev(3)]
  const out = mergeEvents(held, [ev(3), ev(4), ev(5)])
  expect(out.map((e) => e.seq)).toEqual([1, 2, 3, 4, 5])
  expect(mergeEvents(held, [])).toBe(held)
})

test('mergeEvents keeps only the newest `keep`', () => {
  const out = mergeEvents([ev(1), ev(2)], [ev(3), ev(4)], 3)
  expect(out.map((e) => e.seq)).toEqual([2, 3, 4])
})

test('newestFirst reverses and narrows by mate and kind', () => {
  const all = [ev(1, 'handoff', 'c_1'), ev(2, 'ci', 'c_2'), ev(3, 'handoff', 'c_2'), ev(4, 'merge', null)]
  expect(newestFirst(all, { mate: null, kind: null }).map((e) => e.seq)).toEqual([4, 3, 2, 1])
  expect(newestFirst(all, { mate: 'c_2', kind: null }).map((e) => e.seq)).toEqual([3, 2])
  expect(newestFirst(all, { mate: 'c_2', kind: 'handoff' }).map((e) => e.seq)).toEqual([3])
  expect(all.map((e) => e.seq)).toEqual([1, 2, 3, 4])
})

test('matesIn and kindsIn list what the log has, kinds in the fixed order', () => {
  const all = [ev(1, 'merge', 'c_2'), ev(2, 'handoff', 'c_1'), ev(3, 'weird', null), ev(4, 'ask', 'c_2')]
  expect(matesIn(all)).toEqual(['c_2', 'c_1'])
  expect(kindsIn(all)).toEqual(['handoff', 'merge', 'ask', 'weird'])
})
