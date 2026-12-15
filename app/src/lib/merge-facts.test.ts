import { describe, expect, test } from 'bun:test'
import { mergeStats, mergeStatus, mergeTitle } from './merge-facts.ts'
import type { MergeView } from './types.ts'

const card = (more: Partial<MergeView> = {}): MergeView => ({
  id: 'g1',
  mate_id: 'm1',
  repo: 'o/r',
  number: 7,
  url: 'https://github.com/o/r/pull/7',
  summary: 'Faster cold start\nWarms the pool first.',
  state: 'open',
  created_at: 0,
  ...more,
})

describe('the merge card facts (#733)', () => {
  test("the summary's first line is the title until GitHub's arrives", () => {
    expect(mergeTitle(card())).toEqual({ title: 'Faster cold start', rest: 'Warms the pool first.' })
    expect(mergeTitle(card({ title: 'Warm the worker pool' }))).toEqual({ title: 'Warm the worker pool', rest: 'Faster cold start\nWarms the pool first.' })
    // A summary that opens with the title doesn't repeat it.
    expect(mergeTitle(card({ title: 'Faster cold start' }))).toEqual({ title: 'Faster cold start', rest: 'Warms the pool first.' })
    expect(mergeTitle(card({ title: '  ' })).title).toBe('Faster cold start')
  })

  test('the header names what is known of the reviews and the checks', () => {
    expect(mergeStatus(card())).toBeNull()
    expect(mergeStatus(card({ review_state: 'approved', ci_state: 'green' }))).toBe('approved by review, CI green')
    expect(mergeStatus(card({ review_state: 'changes_requested', ci_state: 'red' }))).toBe('review asked for changes, CI red')
    expect(mergeStatus(card({ ci_state: 'pending' }))).toBe('CI pending')
    expect(mergeStatus(card({ review_state: 'approved' }))).toBe('approved by review')
  })

  test('the stats line says the size of the diff and the grade, each when known', () => {
    expect(mergeStats(card())).toBeNull()
    expect(mergeStats(card({ additions: 212, deletions: 40, files: 6, score: 0.88, scorer: 'eng-pr' }))).toBe('+212 −40 in 6 files · scored 0.88 on eng-pr')
    expect(mergeStats(card({ additions: 3, deletions: 0, files: 1 }))).toBe('+3 −0 in 1 file')
    expect(mergeStats(card({ additions: 3, deletions: 0, files: 1, score: 0.8 }))).toBe('+3 −0 in 1 file · scored 0.80')
    // A grade shows even when GitHub couldn't be read.
    expect(mergeStats(card({ score: 1, scorer: 'evals' }))).toBe('scored 1.00 on evals')
  })
})
