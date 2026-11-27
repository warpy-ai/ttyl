import { describe, expect, test } from 'bun:test'
import { setChoice, setMark } from './merge-set.ts'
import type { MergeView, SetPr } from './types.ts'

const card = (set: SetPr[], waiting = false): MergeView => ({
  id: 'pr_1',
  mate_id: 'm',
  repo: 'o/api',
  number: 1,
  url: 'https://github.com/o/api/pull/1',
  summary: 'ship',
  state: 'open',
  created_at: 0,
  set,
  waiting,
})
const pr = (number: number, green: boolean | undefined, state: SetPr['state'] = 'open'): SetPr => ({
  repo: 'o/r',
  number,
  url: '',
  state,
  green,
})

describe('setChoice', () => {
  test('a lone pull request merges as before', () => {
    expect(setChoice(card([]))).toBe('lone')
  })
  test('all green, some green, none green', () => {
    expect(setChoice(card([pr(1, true), pr(2, true)]))).toBe('ready')
    expect(setChoice(card([pr(1, true), pr(2, false)]))).toBe('mixed')
    expect(setChoice(card([pr(1, false), pr(2, undefined)]))).toBe('none')
  })
  test('merged ones do not count', () => {
    expect(setChoice(card([pr(1, undefined, 'merged'), pr(2, true)]))).toBe('ready')
  })
  test('waiting wins', () => {
    expect(setChoice(card([pr(1, true), pr(2, false)], true))).toBe('waiting')
  })
})

test('setMark', () => {
  expect(setMark(pr(1, true)).tone).toBe('ok')
  expect(setMark(pr(1, false)).tone).toBe('bad')
  expect(setMark(pr(1, undefined)).label).toBe('not checked yet')
  expect(setMark(pr(1, true, 'merged')).label).toBe('merged')
})
