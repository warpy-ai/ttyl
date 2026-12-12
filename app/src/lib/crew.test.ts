import { expect, test } from 'bun:test'
import { kindsIn, layoutGraph, matesIn, mergeEvents, newestFirst, stageRuns, type CrewEvent, type CrewStage } from './crew.ts'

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

const stage = (name: string, role: string, to: string[], extra: Partial<CrewStage> = {}): CrewStage => ({
  stage: name,
  role,
  mates: [],
  queued: 0,
  to: to.map((s) => ({ stage: s, when: `to ${s}`, guard: s === 'implement' ? 'ci' : null })),
  ...extra,
})

test('layoutGraph puts stages on rows by distance and sends rework back around the side', () => {
  const g = layoutGraph([stage('triage', 'pm', ['implement', 'end']), stage('implement', 'eng', ['review']), stage('review', 'review', ['implement', 'end'])])
  const y = Object.fromEntries(g.nodes.map((n) => [n.id, n.y]))
  expect(y.triage).toBeLessThan(y.implement)
  expect(y.implement).toBeLessThan(y.review)
  expect(y.review).toBeLessThan(y.end)
  const back = g.edges.filter((e) => e.back).map((e) => `${e.from}>${e.to}`)
  expect(back).toEqual(['review>implement'])
  // triage > end skips two rows: around the left, clear of the stages between.
  const skip = g.edges.find((e) => e.from === 'triage' && e.to === 'end')!
  expect(skip.d).toMatch(/^M[\d.]+,[\d.]+ H[\d.]+ V/)
  expect(g.edges.find((e) => e.from === 'review' && e.to === 'end')!.d).toContain(' C')
  expect(g.edges.find((e) => e.from === 'review' && e.to === 'implement')!.guard).toBe(true)
  expect(g.edges).toHaveLength(5)
  for (const n of g.nodes) expect(n.x + n.w).toBeLessThanOrEqual(g.width)
})

test('layoutGraph places stages nothing reaches after the rest, and no end when no rule names it', () => {
  const g = layoutGraph([stage('a', 'pm', ['b']), stage('b', 'eng', []), stage('lonely', 'evals', [])])
  const y = Object.fromEntries(g.nodes.map((n) => [n.id, n.y]))
  expect(y.lonely).toBeGreaterThan(y.b)
  expect(g.nodes.some((n) => n.id === 'end')).toBe(false)
  expect(layoutGraph([]).nodes).toEqual([])
})

test('stageRuns lists busy runs once, then the queue with rework marked', () => {
  const s = stage('review', 'review', [], {
    mates: [
      { mate_id: 'c_1', label: '#1', busy: true, run: 'r_a' },
      { mate_id: 'c_2', label: '#2', busy: true, run: 'r_a' },
      { mate_id: 'c_3', label: '#3', busy: false, run: 'r_old' },
    ],
  })
  const q = (run: string, kind: string, st = 'review') => ({ stage: st, role: 'review', kind, run, from: '#2', task: 't', enqueued_at: 1 })
  expect(stageRuns(s, [q('r_b', 'rework'), q('r_c', 'new'), q('r_d', 'new', 'implement')])).toEqual([
    { run: 'r_a', queued: false, rework: false },
    { run: 'r_b', queued: true, rework: true },
    { run: 'r_c', queued: true, rework: false },
  ])
})
