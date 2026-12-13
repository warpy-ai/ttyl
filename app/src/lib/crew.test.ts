import { expect, test } from 'bun:test'
import { buildLanes, feedPath, heldLabel, kindsIn, lanesCoverFrom, layoutGraph, matesIn, mateRuns, mergeEvents, newestFirst, scoreText, stageCounts, stageRuns, type CrewEvent, type CrewStage } from './crew.ts'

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

test('stageRuns shows a run busy and queued again at one stage as one dot', () => {
  const s = stage('review', 'review', [], { mates: [{ mate_id: 'c_1', label: '#1', busy: true, run: 'r_a' }] })
  const q = (run: string, kind: string) => ({ stage: 'review', role: 'review', kind, run, from: '#2', task: 't', enqueued_at: 1 })
  expect(stageRuns(s, [q('r_a', 'rework'), q('r_b', 'new'), q('r_b', 'new')])).toEqual([
    { run: 'r_a', queued: false, rework: false },
    { run: 'r_b', queued: true, rework: false },
  ])
})

test('layoutGraph keys edges uniquely and keeps many rework lanes inside the view', () => {
  const two = { ...stage('review', 'review', []), to: [{ stage: 'implement', when: 'red' }, { stage: 'implement', when: 'nits' }] }
  const g = layoutGraph([stage('implement', 'eng', ['review']), two])
  expect(new Set(g.edges.map((e) => e.key)).size).toBe(g.edges.length)
  const names = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']
  const many = names.map((n, i) => stage(n, 'eng', i === 0 ? ['b'] : [names[i + 1] ?? 'a', 'a']))
  const big = layoutGraph(many)
  for (const e of big.edges.filter((x) => x.back)) {
    for (const [, x] of e.d.matchAll(/H([\d.]+)/g)) expect(Number(x)).toBeLessThanOrEqual(big.width)
  }
  expect(big.edges.filter((e) => e.back).length).toBeGreaterThan(4)
})

const at = (seq: number, min: number, kind: string, detail: string, mate_id = 'c_1', run: string | null = null): CrewEvent => ({
  seq,
  at: min * 60_000,
  kind,
  mate_id,
  run,
  detail,
})

test('buildLanes turns statuses and claims into stretches, coloured by how they ended', () => {
  const events = [
    at(1, 10, 'status', 'Working: #610'),
    at(2, 20, 'status', 'Blocked: ask owner'),
    at(3, 30, 'status', 'Done: '),
    at(4, 40, 'claim', 'took stage review, epoch 1', 'c_1', 'r_x'),
    at(5, 45, 'ci', 'warpy-ai/ttyl#1 failing: test', 'c_1'),
    at(6, 50, 'claim_lost', 'lapsed', 'c_1', 'r_x'),
    at(7, 55, 'status', 'Working: #588 lanes'),
    at(8, 5, 'status', 'Working: old', 'c_2'),
  ]
  const [one, idle, two] = buildLanes(events, ['c_1', 'c_3'], 0, 60 * 60_000)
  expect(one.mate).toBe('c_1')
  expect(one.segs.map((s) => [s.from / 60_000, s.to / 60_000, s.state, s.label, s.run])).toEqual([
    [10, 20, 'done', '#610', null],
    [20, 30, 'waiting', 'ask owner', null],
    [40, 50, 'failed', 'r_x', 'r_x'],
    // Nobody claimed r_x again: parked until the lane's next stretch.
    [50, 55, 'parked', 'r_x', 'r_x'],
    [55, 60, 'running', '#588 lanes', null],
  ])
  expect(one.segs[2].epoch).toBe(1)
  expect(one.marks).toEqual([{ at: 45 * 60_000, kind: 'ci', detail: 'warpy-ai/ttyl#1 failing: test', failed: true }])
  // A mate on the roster with no events still gets its lane; others follow.
  expect(idle).toEqual({ mate: 'c_3', segs: [], marks: [] })
  expect(two.mate).toBe('c_2')
  // Clipped to the window.
  expect(buildLanes(events, [], 30 * 60_000, 60 * 60_000)[0].segs.map((s) => s.from / 60_000)).toEqual([30, 40, 50, 55])
})

test('buildLanes leaves a blocked stretch open as waiting', () => {
  const [l] = buildLanes([at(1, 10, 'status', 'Blocked: which DB?')], [], 0, 20 * 60_000)
  expect(l.segs).toEqual([{ from: 10 * 60_000, to: 20 * 60_000, state: 'waiting', label: 'which DB?', run: null, epoch: null }])
})

test('buildLanes ends an open Working stretch when the mate went idle without Done', () => {
  const events = [at(1, 10, 'status', 'Working: #633'), at(2, 15, 'status', 'Blocked: which DB?', 'c_2')]
  const idle = new Map([
    ['c_1', 25 * 60_000],
    ['c_2', 18 * 60_000],
  ])
  const [one, two] = buildLanes(events, ['c_1', 'c_2'], 0, 60 * 60_000, idle)
  expect(one.segs).toEqual([{ from: 10 * 60_000, to: 25 * 60_000, state: 'done', label: '#633', run: null, epoch: null }])
  // A wait stays open: it ends with the next status, not the turn.
  expect(two.segs[0]).toMatchObject({ to: 60 * 60_000, state: 'waiting' })
  // Idle since before the stretch opened (a stale view): left running.
  const [late] = buildLanes(events, ['c_1'], 0, 60 * 60_000, new Map([['c_1', 5 * 60_000]]))
  expect(late.segs[0]).toMatchObject({ to: 60 * 60_000, state: 'running' })
})

test('buildLanes parks a run whose claim was lost until any mate claims it again', () => {
  const events = [
    at(1, 10, 'claim', 'took stage implement, epoch 1', 'c_1', 'LIN-42'),
    at(2, 20, 'claim_lost', 'implement epoch 1: its session is gone', 'c_1', 'LIN-42'),
    at(3, 20, 'requeue', 'implement back in the queue as rework', 'c_1', 'LIN-42'),
    at(4, 32, 'claim', 'took stage implement, epoch 2', 'c_2', 'LIN-42'),
    at(5, 40, 'claim', 'took stage implement, epoch 3', 'c_1', 'LIN-51'),
  ]
  const [one, two] = buildLanes(events, ['c_1', 'c_2'], 0, 60 * 60_000)
  expect(one.segs.map((s) => [s.from / 60_000, s.to / 60_000, s.state, s.run, s.epoch])).toEqual([
    [10, 20, 'failed', 'LIN-42', 1],
    // eng-2 took it at 32: the parked stretch ends there, not at c_1's next claim.
    [20, 32, 'parked', 'LIN-42', null],
    [40, 60, 'running', 'LIN-51', 3],
  ])
  expect(two.segs.map((s) => [s.from / 60_000, s.state, s.epoch])).toEqual([[32, 'running', 2]])
  // A refused claim (a stale epoch) isn't parked: the run is still held.
  const [refused] = buildLanes([at(1, 10, 'claim', 'epoch 1', 'c_1', 'r'), at(2, 12, 'claim_refused', 'x', 'c_1', 'r')], [], 0, 20 * 60_000)
  expect(refused.segs.map((s) => s.state)).toEqual(['failed'])
})

test('lanesCoverFrom says where held events start when older ones were not loaded', () => {
  expect(lanesCoverFrom([at(301, 40, 'status', 'Done: ')], 0)).toBe(40 * 60_000)
  // The log's very first event: nothing older to load.
  expect(lanesCoverFrom([at(1, 40, 'status', 'Done: ')], 0)).toBeNull()
  // The window starts after the oldest held event: fully covered.
  expect(lanesCoverFrom([at(301, 40, 'status', 'Done: ')], 50 * 60_000)).toBeNull()
  expect(lanesCoverFrom([], 0)).toBeNull()
})

test('stageCounts counts runs per stage like the graph, rework marked, nothing when Crew is off', () => {
  const q = (run: string, kind: string, st: string) => ({ stage: st, role: 'r', kind, run, from: '#2', task: 't', enqueued_at: 1 })
  const board = {
    crew: true,
    stages: [
      stage('review', 'review', [], { mates: [{ mate_id: 'c_1', label: '#1', busy: true, run: 'r_a' }] }),
      stage('implement', 'eng', []),
    ],
    queue: [q('r_a', 'rework', 'review'), q('r_b', 'rework', 'implement'), q('r_c', 'new', 'implement')],
    warnings: [],
  }
  const c = stageCounts(board)
  expect(c.get('review')).toEqual({ running: ['r_a'], queued: [], rework: [], kinds: [] })
  expect(c.get('implement')).toEqual({
    running: [],
    queued: ['r_b', 'r_c'],
    rework: ['r_b'],
    kinds: [
      { run: 'r_b', kind: 'rework' },
      { run: 'r_c', kind: 'new' },
    ],
  })
  expect(stageCounts({ ...board, crew: false }).size).toBe(0)
  expect(stageCounts(null).size).toBe(0)
})

test('feedPath asks for one mate, a run and held items only when given', () => {
  expect(feedPath(1, 'c_2', null)).toBe('/v1/crew/feed?workspace=1&mate=c_2')
  expect(feedPath(3, 'c_2', 'LIN-42', 50)).toBe('/v1/crew/feed?workspace=3&mate=c_2&run=LIN-42&held=50')
})

test('scoreText prints two decimals, clamped to 0..1', () => {
  expect(scoreText(0.937)).toBe('0.94')
  expect(scoreText(1.2)).toBe('1.00')
  expect(scoreText(-1)).toBe('0.00')
})

test("mateRuns lists the runs a mate claimed, newest first, at most three", () => {
  const claim = (seq: number, mate: string, run: string | null): CrewEvent => ({ ...ev(seq, 'claim', mate), run })
  const all = [claim(1, 'c_2', 'A'), claim(2, 'c_1', 'X'), claim(3, 'c_2', 'B'), { ...ev(4, 'ci', 'c_2'), run: 'Z' }, claim(5, 'c_2', 'A'), claim(6, 'c_2', 'C'), claim(7, 'c_2', 'D'), claim(8, 'c_2', null)]
  expect(mateRuns(all, 'c_2')).toEqual(['D', 'C', 'A'])
  expect(mateRuns(all, 'c_2', 5)).toEqual(['D', 'C', 'A', 'B'])
  expect(mateRuns(all, 'c_9')).toEqual([])
})

test("heldLabel says filtered and slots itself and keeps ttyld's line for the rest", () => {
  expect(heldLabel({ code: 'filtered', count: 29, label: 'x' }, 5)).toBe('dropped by the free filter: not your run, stage or files')
  expect(heldLabel({ code: 'slots', count: 1, label: 'x' }, 4)).toBe("over the digest's 4 slots")
  expect(heldLabel({ code: 'low', count: 9, label: 'scored under 0.6, such as qa merged #611 (0.31)' }, 5)).toBe('scored under 0.6, such as qa merged #611 (0.31)')
})
