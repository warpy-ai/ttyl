import { expect, test } from 'bun:test'
import { FULL_GRAPH, axisTicks, laneLink, layoutLanes, laneTotals, laneClashes, packRows, buildLanes, feedPath, heldLabel, reasonLine, kindsIn, lanesCoverFrom, layoutGraph, matesIn, mateRuns, mergeEvents, newestFirst, pickableRuns, firstMatch, guardChecks, stepBranch, runJourney, type RunStep, runScores, scoreText, stageCounts, stageRuns, type CrewEvent, type CrewStage, type CrewBoard, CAPTAIN, YOU, STRIP_CELLS, crewFlows, graphEnds, liveLines, runStrip, crewMates, crewLanes, crewMoves, layoutFlow, END, type FlowLayout, type CrewLane, type LaneSeg } from './crew.ts'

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
  // review > end drops straight down the middle to Done, stopping a pixel short of it.
  expect(g.edges.find((e) => e.from === 'review' && e.to === 'end')!.d).toBe('M143,186 V211')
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
  expect(one.segs[2].slot).toBeNull()
  expect(one.marks).toEqual([{ at: 45 * 60_000, kind: 'ci', detail: 'warpy-ai/ttyl#1 failing: test', run: null, failed: true }])
  // A mate on the roster with no events still gets its lane; others follow.
  expect(idle).toEqual({ mate: 'c_3', segs: [], marks: [] })
  expect(two.mate).toBe('c_2')
  // Clipped to the window.
  expect(buildLanes(events, [], 30 * 60_000, 60 * 60_000)[0].segs.map((s) => s.from / 60_000)).toEqual([30, 40, 50, 55])
})

test('buildLanes leaves a blocked stretch open as waiting', () => {
  const [l] = buildLanes([at(1, 10, 'status', 'Blocked: which DB?')], [], 0, 20 * 60_000)
  expect(l.segs).toEqual([{ from: 10 * 60_000, to: 20 * 60_000, state: 'waiting', label: 'which DB?', run: null, epoch: null, slot: null, stage: null, rework: false, handed: null }])
})

test('buildLanes ends an open Working stretch when the mate went idle without Done', () => {
  const events = [at(1, 10, 'status', 'Working: #633'), at(2, 15, 'status', 'Blocked: which DB?', 'c_2')]
  const idle = new Map([
    ['c_1', 25 * 60_000],
    ['c_2', 18 * 60_000],
  ])
  const [one, two] = buildLanes(events, ['c_1', 'c_2'], 0, 60 * 60_000, idle)
  expect(one.segs).toEqual([{ from: 10 * 60_000, to: 25 * 60_000, state: 'done', label: '#633', run: null, epoch: null, slot: null, stage: null, rework: false, handed: null }])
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
  // eng-2 took implement a second time for LIN-42: rework.
  expect([one.segs[0]!.rework, two.segs[0]!.rework]).toEqual([false, true])
  // A refused claim (a stale epoch) isn't parked: the run is still held.
  const [refused] = buildLanes([at(1, 10, 'claim', 'epoch 1', 'c_1', 'r'), at(2, 12, 'claim_refused', 'x', 'c_1', 'r')], [], 0, 20 * 60_000)
  expect(refused.segs.map((s) => s.state)).toEqual(['failed'])
})

test('buildLanes keeps a mate\'s concurrent claims apart, and a handoff ends its run\'s stretch naming the stage it went to', () => {
  const events = [
    at(1, 10, 'claim', 'took stage implement, epoch 1', 'c_1', 'LIN-42'),
    at(2, 15, 'claim', 'took stage implement, epoch 1', 'c_1', 'LIN-48'),
    at(3, 30, 'handoff', 'to stage review, queued: Bar', 'c_1', 'LIN-42'),
    at(4, 31, 'claim', 'took stage review, epoch 2', 'c_2', 'LIN-42'),
    // ttyld's claim_done comes first: the handoff still names where it went.
    at(5, 40, 'claim_done', 'handed off', 'c_1', 'LIN-48'),
    at(6, 40, 'handoff', 'to stage triage, rework: too wide', 'c_1', 'LIN-48'),
  ]
  const [one, two] = buildLanes(events, ['c_1', 'c_2'], 0, 60 * 60_000)
  const seg = (s: LaneSeg) => [s.from / 60_000, s.to / 60_000, s.state, s.run, s.stage, s.handed]
  expect(one.segs.map(seg)).toEqual([
    [10, 30, 'done', 'LIN-42', 'implement', 'review'],
    [15, 40, 'done', 'LIN-48', 'implement', 'triage'],
  ])
  expect(packRows(one.segs)).toHaveLength(2)
  expect(two.segs.map(seg)).toEqual([[31, 60, 'running', 'LIN-42', 'review', null]])
})

test('layoutLanes draws C3: a card per mate with its lanes centred, a link per handoff, a dot for a run sent back that nobody took', () => {
  const events = [
    at(1, 10, 'claim', 'took stage implement, epoch 1', 'c_1', 'LIN-42'),
    at(2, 15, 'claim', 'took stage implement, epoch 1', 'c_1', 'LIN-48'),
    at(3, 30, 'handoff', 'to stage review, queued: Bar', 'c_1', 'LIN-42'),
    at(4, 31, 'claim', 'took stage review, epoch 2', 'c_2', 'LIN-42'),
    at(5, 40, 'handoff', 'to stage triage, rework: too wide', 'c_1', 'LIN-48'),
    at(6, 50, 'merge', 'merged: #42', 'c_2', 'LIN-42'),
  ]
  const blocks = buildLanes(events, ['c_1', 'c_2'], 0, 60 * 60_000).map((l) => ({ mate: l.mate, rows: packRows(l.segs), lanes: 1, marks: l.marks }))
  const g = layoutLanes(blocks, { since: 0, now: 60 * 60_000, width: 1380, order: ['triage', 'implement', 'review'] })
  // The axis runs from past the cards and lane names to 65.4 px short of the drawing's right edge, 12 px past its box.
  expect([g.width, g.x0, g.now, g.x(30 * 60_000)]).toEqual([1392, 300, 1326.6, 813.3])
  // Two lanes 46 px apart in an 86 px card, a one-lane card 64 px tall, 26 px between them.
  expect(g.cards.map((c) => [c.top, c.height, c.bar, c.ys])).toEqual([
    [47, 86, 52, [67, 113]],
    [159, 64, 46, [191]],
  ])
  expect(g.height).toBe(246)
  // LIN-42 went on to review: a handoff from where c_1 let it go to where c_2 took it.
  expect(g.links).toEqual([{ d: laneLink(813.3, 67, 830.4, 191), kind: 'handoff' }])
  // LIN-48 went back up the map to triage and nobody has taken it: an orange dot where it ended; the merge sits on c_2's LIN-42.
  expect(g.dots).toEqual([
    { x: 984.4, y: 113, tone: 'bounce' },
    { x: 1155.5, y: 191, tone: 'green' },
  ])
  // A run handed back to a stage already passed is a bounce.
  const back = layoutLanes(blocks, { since: 0, now: 60 * 60_000, width: 1380, order: ['review', 'implement', 'triage'] })
  expect(back.links.map((k) => k.kind)).toEqual(['bounce'])
})

test('laneLink turns once halfway between close lanes, else drops by its own lane and runs along the other', () => {
  expect(laneLink(100, 10, 120, 50)).toBe('M100 10L105 10Q110 10 110 18L110 42Q110 50 115 50L120 50')
  expect(laneLink(100, 10, 300, 100)).toBe('M100 10L105 10Q110 10 110 18L110 76Q110 84 118 84L282 84Q290 84 290 92Q290 100 295 100L300 100')
  // Up the drawing, the run comes in under the lane it goes to.
  expect(laneLink(100, 100, 300, 10)).toBe('M100 100L105 100Q110 100 110 92L110 34Q110 26 118 26L282 26Q290 26 290 18Q290 10 295 10L300 10')
})

test('layoutLanes glows the two stretches of a clash and joins them with a dotted line where it began', () => {
  const events = [at(1, 10, 'status', 'Working: #612 composer', 'c_1'), at(2, 20, 'status', 'Working: #588 lanes', 'c_2')]
  const blocks = buildLanes(events, ['c_1', 'c_2'], 0, 60 * 60_000).map((l) => ({ mate: l.mate, rows: packRows(l.segs), lanes: 1, marks: [] }))
  const clash = { file: 'Bar.tsx', at: 40 * 60_000, mates: ['c_1', 'c_2'], own: false, runs: new Map([['c_1', new Set<string>()], ['c_2', new Set<string>()]]) }
  const g = layoutLanes(blocks, { since: 0, now: 60 * 60_000, width: 1380, clashes: [clash] })
  expect(g.runs.map((u) => u.clash)).toEqual([0, 0])
  expect(g.clashes).toEqual([{ clash: 0, x: 984.4, y1: 85, y2: 163, tag: 124 }])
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

// ---- Run detail (C6) and the full view (C2) ----

const tm = (min: number) => Date.UTC(2026, 11, 13, 13, min)
let seq = 0
const rev = (min: number, kind: string, mate_id: string | null, run: string | null, detail: string): CrewEvent => ({ seq: ++seq, at: tm(min), kind, mate_id, run, detail })

/** LIN-48 as C6 tells it: triage, implement, a guard refusal, review sends it back, a lost lease, a second eng, review, qa, merged. */
const lin48 = (): CrewEvent[] => [
  rev(0, 'handoff', null, 'LIN-48', 'router to stage triage, queued: Copy link from the share sheet'),
  rev(2, 'claim', 'pm', 'LIN-48', 'took stage triage, epoch 1'),
  rev(6, 'handoff', 'pm', 'LIN-48', 'to stage implement, queued: Copy link from the share sheet'),
  rev(7, 'claim', 'eng', 'LIN-48', 'took stage implement, epoch 1'),
  rev(20, 'ci', 'eng', null, 'acme/app#611 running'),
  rev(38, 'guard_failed', 'eng', 'LIN-48', 'to stage review: ci_green failed: 2 failing in share.test.ts'),
  rev(39, 'ci', 'eng', null, 'acme/app#611 passing'),
  rev(41, 'handoff', 'eng', 'LIN-48', 'to stage review, queued: ready'),
  rev(42, 'claim', 'rev', 'LIN-48', 'took stage review, epoch 1'),
  rev(50, 'handoff', 'rev', 'LIN-48', 'to stage implement, queued: the copied toast never goes away'),
  rev(51, 'claim', 'eng', 'LIN-48', 'took stage implement, epoch 2'),
  rev(62, 'claim_lost', 'eng', 'LIN-48', 'implement epoch 2: the worker stopped'),
  rev(62, 'requeue', 'eng', 'LIN-48', 'implement back in the queue as rework, not offered to eng for 10 min'),
  rev(63, 'claim', 'eng2', 'LIN-48', 'took stage implement, epoch 3'),
  rev(72, 'handoff', 'eng2', 'LIN-48', 'to stage review, queued: fixed'),
  // Another run's noise, and a CI line of eng's from after its claim ended.
  rev(73, 'claim', 'pm', 'LIN-60', 'took stage triage, epoch 1'),
  rev(73, 'ci', 'eng', null, 'acme/app#700 failing: lint'),
  rev(74, 'claim', 'rev', 'LIN-48', 'took stage review, epoch 4'),
  rev(78, 'handoff', 'rev', 'LIN-48', 'to stage qa, queued: approved'),
  rev(79, 'claim', 'qa', 'LIN-48', 'took stage qa, epoch 5'),
  rev(93, 'merge', 'qa', null, 'merged: acme/app#611'),
  rev(94, 'claim_done', 'qa', 'LIN-48', 'merged'),
]
const ORDER = ['triage', 'plan', 'implement', 'review', 'qa']

test('runJourney reads a run from its first claim to merge, with bounces, a lost lease and the checks on each step', () => {
  const j = runJourney(lin48(), 'LIN-48', ORDER)!
  expect(j.task).toBe('Copy link from the share sheet')
  expect(j.steps.map((s) => [s.stage, s.mate, s.epoch, s.end, s.next])).toEqual([
    ['triage', 'pm', 1, 'handed', 'implement'],
    ['implement', 'eng', 1, 'handed', 'review'],
    ['review', 'rev', 1, 'back', 'implement'],
    ['implement', 'eng', 2, 'lost', null],
    ['implement', 'eng2', 3, 'handed', 'review'],
    ['review', 'rev', 4, 'handed', 'qa'],
    ['qa', 'qa', 5, 'done', null],
  ])
  expect(j.steps[3]!.rework).toBe(true)
  expect(j.steps[4]!.rework).toBe(false)
  expect({ handoffs: j.handoffs, bounces: j.bounces, epochs: j.epochs, refused: j.refused, merged: j.merged, waiting: j.waiting }).toEqual({ handoffs: 6, bounces: 1, epochs: 7, refused: 1, merged: true, waiting: null })
  // The guard refusal and eng's CI lines land on its first implement step; the CI line after its claim ended does not.
  expect(j.steps[1]!.notes.map((n) => [n.tone, n.what, n.text])).toEqual([
    ['info', 'acme/app#611', 'running'],
    ['fail', 'ci_green', '2 failing in share.test.ts'],
    ['ok', 'acme/app#611', 'passing'],
  ])
  expect(j.steps[3]!.notes.map((n) => n.tone)).toEqual(['fail', 'rework'])
  expect(j.prs).toEqual(['acme/app#611'])
  expect([...j.path].sort()).toEqual(['implement>review', 'review>implement', 'review>qa', 'triage>implement'])
  expect(j.start).toBe(tm(0))
  expect(j.last).toBe(tm(94))
  expect(runJourney(lin48(), 'LIN-99', ORDER)).toBeNull()
})

test('runJourney: a run handed on and not yet claimed waits at that stage', () => {
  const j = runJourney(lin48().slice(0, 3), 'LIN-48', ORDER)!
  expect(j.steps.map((s) => s.end)).toEqual(['handed'])
  expect(j.waiting).toBe('implement')
  const live = runJourney(lin48().slice(0, 4), 'LIN-48', ORDER)!
  expect(live.steps.at(-1)).toMatchObject({ stage: 'implement', end: 'running', to: null })
  expect(live.waiting).toBeNull()
})

test("pickableRuns lists the board's live runs first, then the log's newest", () => {
  const board = { crew: true, warnings: [], stages: [{ stage: 'implement', role: 'eng', queued: 1, mates: [{ mate_id: 'eng', label: 'eng', busy: true, run: 'LIN-42' }] }], queue: [{ stage: 'implement', role: 'eng', kind: 'rework', run: 'LIN-7', from: 'rev', task: 'x', enqueued_at: 0 }] }
  expect(pickableRuns(board, lin48())).toEqual(['LIN-42', 'LIN-7', 'LIN-48', 'LIN-60'])
  expect(pickableRuns(null, lin48(), 1)).toEqual(['LIN-48'])
})

test("runScores keeps the run's own grades and its PRs'", () => {
  const s = (subject: string) => ({ subject, scorer: 'evals', mate_id: null, score: 4, reason: '', at: 0 })
  expect(runScores([s('LIN-48'), s('pr:611'), s('acme/app#611'), s('pr:700'), s('LIN-60')], 'LIN-48', ['acme/app#611']).map((x) => x.subject)).toEqual(['LIN-48', 'pr:611', 'acme/app#611'])
  // With two repos a bare pr:611 could be the other one's: only the full name counts.
  expect(runScores([s('pr:611'), s('acme/app#611'), s('acme/api#611')], 'LIN-48', ['acme/app#611'], 2).map((x) => x.subject)).toEqual(['acme/app#611'])
})

test('layoutGraph at the full size leaves room for rules on both sides and writes each beside its edge', () => {
  const stages = [stage('triage', 'pm', ['plan', 'end']), stage('plan', 'pm', ['implement']), stage('implement', 'eng', ['review']), stage('review', 'review', ['implement', 'end'])]
  const side = layoutGraph(stages)
  const full = layoutGraph(stages, FULL_GRAPH)
  expect(full.width).toBe(FULL_GRAPH.width)
  expect(Math.min(...full.nodes.map((n) => n.x))).toBeGreaterThan(FULL_GRAPH.left)
  expect(Math.max(...full.nodes.map((n) => n.x + n.w))).toBeLessThan(FULL_GRAPH.width - FULL_GRAPH.right)
  expect(full.nodes.find((n) => n.id === 'triage')!.w).toBeGreaterThan(side.nodes.find((n) => n.id === 'triage')!.w)
  const e = (from: string, to: string) => full.edges.find((x) => x.from === from && x.to === to)!
  // Down a row: right of the curve. Skipping a row: left of its lane. Back up: right of its lane.
  expect(e('triage', 'plan').label.anchor).toBe('start')
  expect(e('triage', 'end').label).toMatchObject({ anchor: 'end' })
  expect(e('triage', 'end').label.x).toBeLessThan(Math.min(...full.nodes.map((n) => n.x)))
  expect(e('review', 'implement').back).toBe(true)
  expect(e('review', 'implement').label.x).toBeGreaterThan(Math.max(...full.nodes.map((n) => n.x + n.w)))
  expect(e('plan', 'implement')).toMatchObject({ guard: true, guardName: 'ci', when: 'to implement' })
  // The side tab's layout is C10's.
  expect(side.width).toBe(296)
})

test("layoutGraph's side tab is C10's: cards on 64 px rows, skips around the left, rework around the right", () => {
  const g = layoutGraph([
    stage('triage', 'pm', ['plan', 'implement', 'end']),
    stage('plan', 'pm', ['implement']),
    stage('implement', 'eng', ['review']),
    stage('review', 'review', ['qa', 'implement']),
    stage('qa', 'qa', ['end', 'implement']),
  ])
  expect([g.width, g.height]).toEqual([296, 376])
  expect(g.nodes.map((n) => [n.id, n.x, n.y, n.w, n.h])).toEqual([
    ['triage', 24, 8, 238, 50],
    ['plan', 24, 72, 238, 50],
    ['implement', 24, 136, 238, 50],
    ['review', 24, 200, 238, 50],
    ['qa', 24, 264, 238, 50],
    ['end', 105, 340, 76, 26],
  ])
  const d = Object.fromEntries(g.edges.map((e) => [`${e.from}>${e.to}`, e.d]))
  expect(d).toEqual({
    'triage>plan': 'M143,58 V71',
    // The shorter skip takes the inner lane and the upper port.
    'triage>implement': 'M24,27 H16 V161 H23',
    'triage>end': 'M24,39 H8 V353 H104',
    'plan>implement': 'M143,122 V135',
    'implement>review': 'M143,186 V199',
    'review>qa': 'M143,250 V263',
    'review>implement': 'M262,225 H270 V155 H263',
    'qa>end': 'M143,314 V339',
    'qa>implement': 'M262,289 H278 V167 H263',
  })
})

test('a handoff back into the same stage is a reassign, not a bounce', () => {
  const j = runJourney(
    [rev(0, 'claim', 'eng', 'LIN-9', 'took stage implement, epoch 1'), rev(5, 'handoff', 'eng', 'LIN-9', 'to stage implement, queued: needs a second pair'), rev(6, 'claim', 'eng2', 'LIN-9', 'took stage implement, epoch 2')],
    'LIN-9',
    ORDER,
  )!
  expect({ handoffs: j.handoffs, bounces: j.bounces }).toEqual({ handoffs: 1, bounces: 0 })
  expect(j.steps[0]!.end).toBe('handed')
})

test('reasonLine and heldLabel build the line from codes, and fall back to ttyld\'s English', () => {
  expect(reasonLine({ reason: 'x', reason_code: 'ref_in_task', reason_args: ['LIN-42'] })).toBe('LIN-42 is in your task')
  // The item's own line names the file; the why names the run, by its tag.
  expect(reasonLine({ reason: 'x', reason_code: 'file_clash', reason_args: ['r_9', 'Bar.tsx'] }, (r) => (r === 'r_9' ? 'LIN-9' : r))).toBe('a file clash with your lane on LIN-9')
  expect(reasonLine({ reason: 'a file clash with your lane (Bar.tsx)', reason_code: 'file_clash', reason_args: ['', 'Bar.tsx'] })).toBe('a file clash with your lane')
  expect(reasonLine({ reason: 'x', reason_code: 'needs_ready', run: 'r_42' }, () => 'LIN-42')).toBe('LIN-42 needs it')
  expect(reasonLine({ reason: 'x', reason_code: 'needs_ready' })).toBe('a task your run needs is ready')
  expect(reasonLine({ reason: 'old row' })).toBe('old row')
  expect(reasonLine({ reason: 'future', reason_code: 'new_code' })).toBe('future')
  expect(heldLabel({ code: 'low', count: 3, label: 'en', args: ['0.6', 'qa merged #611', '0.31'] }, 5)).toBe('scored under 0.6, such as qa merged #611 (0.31)')
  expect(heldLabel({ code: 'folded', count: 9, label: 'en', args: ['10', 'ci', '#614', '2'] }, 5)).toBe('folded: 10 CI updates on #614 became 1 line (and 2 more)')
  expect(heldLabel({ code: 'folded', count: 9, label: 'en' }, 5)).toBe('en')
})

test('minuteGroups shows each minute once, and tagOf colours by what happened', async () => {
  const { minuteGroups, tagOf, runsIn, newestFirst, kindsIn } = await import('./crew.ts')
  const e = (seq: number, at: number, kind: string, detail = '', run: string | null = null) => ({ seq, at, kind, mate_id: 'c_1', run, detail })
  const m = 60_000
  const rows = [e(4, 3 * m + 5, 'ci'), e(3, 3 * m, 'ci'), e(2, 2 * m + 59_000, 'ci'), e(1, m, 'ci')]
  expect(minuteGroups(rows).map((g) => g.events.map((x) => x.seq))).toEqual([[4, 3], [2], [1]])
  expect(tagOf(e(1, 0, 'ci', 'o/r#7 failing: a.test.ts'))).toEqual({ word: 'CI', tone: 'error' })
  expect(tagOf(e(1, 0, 'ci', 'o/r#7 passing'))).toEqual({ word: 'CI', tone: 'done' })
  expect(tagOf(e(1, 0, 'ci', 'o/r#7 running'))).toEqual({ word: 'CI', tone: 'dim' })
  expect(tagOf(e(1, 0, 'claim_lost'))).toEqual({ word: 'Claim', tone: 'error' })
  expect(tagOf(e(1, 0, 'claim'))).toEqual({ word: 'Claim', tone: 'dim' })
  expect(tagOf(e(1, 0, 'requeue'))).toEqual({ word: 'Rework', tone: 'bounce' })
  expect(tagOf(e(1, 0, 'ask'))).toEqual({ word: 'Ask', tone: 'ask' })
  expect(tagOf(e(1, 0, 'merge', 'merged: o/r#7'))).toEqual({ word: 'Merged', tone: 'done' })
  expect(tagOf(e(1, 0, 'merge', 'merge_declined: o/r#7'))).toEqual({ word: 'Merged', tone: 'dim' })
  expect(tagOf(e(1, 0, 'reply'))).toEqual({ word: 'Reply', tone: 'body' })
  expect(tagOf(e(1, 0, 'pr'))).toEqual({ word: 'PR', tone: 'route' })
  expect(tagOf(e(1, 0, 'lane_clash'))).toEqual({ word: 'Clash', tone: 'ask' })
  // A handoff: the Captain's route, a mate's handoff on, and one sent back up the map.
  expect(tagOf({ ...e(1, 0, 'handoff'), mate_id: null })).toEqual({ word: 'Handoff', tone: 'route' })
  expect(tagOf(e(1, 0, 'handoff'))).toEqual({ word: 'Handoff', tone: 'handoff' })
  expect(tagOf(e(1, 0, 'handoff'), true)).toEqual({ word: 'Handoff', tone: 'bounce' })
  const log = [e(1, 0, 'claim', '', 'A'), e(2, 1, 'claim_lost', '', 'B'), e(3, 2, 'ci', '', 'A')]
  expect(runsIn(log)).toEqual(['A', 'B'])
  expect(kindsIn(log)).toEqual(['claim', 'ci'])
  expect(newestFirst(log, { mate: null, kind: 'claim', run: null }).map((x) => x.seq)).toEqual([2, 1])
  expect(newestFirst(log, { mate: null, kind: null, run: 'A' }).map((x) => x.seq)).toEqual([3, 1])
})

test('streamMoves points a handoff at the mate that took it there, and marks one sent back', async () => {
  const { streamMoves } = await import('./crew.ts')
  const e = (seq: number, kind: string, mate: string | null, detail: string, run: string | null = 'A') => ({ seq, at: seq, kind, mate_id: mate, run, detail })
  const log = [
    e(1, 'claim', 'eng', 'took stage implement, epoch 1'),
    e(2, 'handoff', 'eng', 'to stage review, queued: A'),
    e(3, 'claim', 'rev', 'took stage review, epoch 2'),
    // Sent back: implement held the run before, so it goes back to eng, who has not claimed it yet.
    e(4, 'handoff', 'rev', 'to stage implement, queued: Rework: A'),
    // Still queued, and the run never was at qa: no one to point at.
    e(5, 'handoff', 'eng', 'to stage qa, queued: B', 'B'),
    e(6, 'handoff', null, 'router to stage triage, queued: C', 'C'),
  ]
  const moves = streamMoves(log)
  expect(moves.get(2)).toEqual({ to: 'rev', back: false })
  expect(moves.get(4)).toEqual({ to: 'eng', back: true })
  expect(moves.get(5)).toEqual({ to: null, back: false })
  expect(moves.has(6)).toBe(false)
})

test('stageRuns lists every run a mate holds in a stage: the last handoff and each claim', () => {
  const stage = { stage: 'implement', role: 'eng', queued: 0, mates: [{ mate_id: 'c_1', label: 'eng', busy: true, run: 'LIN-42' }, { mate_id: 'c_2', label: 'eng-2', busy: false, run: null }] }
  const leases = [
    { stage: 'implement', run: 'LIN-42', mate_id: 'c_1' },
    { stage: 'implement', run: 'LIN-51', mate_id: 'c_1' },
    { stage: 'review', run: 'LIN-9', mate_id: 'c_1' },
  ]
  expect(stageRuns(stage, [], leases).map((d) => d.run)).toEqual(['LIN-42', 'LIN-51'])
  expect(stageRuns(stage, []).map((d) => d.run)).toEqual(['LIN-42'])
})

test('layoutGraph puts a stage below every stage that feeds it, so a shortcut skips a row on the left', () => {
  const m = (stage: string, to: string[]) => ({ stage, role: 'r', mates: [], queued: 0, to: to.map((s) => ({ stage: s })) })
  const g = layoutGraph([m('triage', ['plan', 'implement']), m('plan', ['implement']), m('implement', [])])
  const y = (id: string) => g.nodes.find((n) => n.id === id)!.y
  expect(y('plan')).toBeLessThan(y('implement'))
  expect(y('triage')).toBeLessThan(y('plan'))
})

test('packRows puts overlapping stretches on separate lanes and reuses a freed one', () => {
  const seg = (from: number, to: number) => ({ from, to, state: 'done' as const, label: '', run: null, epoch: null, slot: null, stage: null, rework: false, handed: null })
  const rows = packRows([seg(0, 10), seg(5, 15), seg(10, 20), seg(16, 30)])
  expect(rows.map((r) => r.map((s) => [s.from, s.to]))).toEqual([
    [[0, 10], [10, 20]],
    [[5, 15], [16, 30]],
  ])
  expect(packRows([])).toEqual([])
})

test('laneClashes folds the two events of a pair into one per file, newest first', () => {
  const ev = (seq: number, at: number, mate: string, detail: string) => ({ seq, at, kind: 'lane_clash', mate_id: mate, run: mate === 'b' ? 'LIN-9' : null, detail })
  const got = laneClashes([
    ev(1, 100, 'a', "b's lane also touches Bar.tsx"),
    ev(2, 100, 'b', "a's lane also touches Bar.tsx"),
    ev(3, 200, 'a', 'two of your lanes both touch x.rs'),
  ])
  expect(got).toEqual([
    { file: 'x.rs', at: 200, mates: ['a'], own: true, runs: new Map([['a', new Set()]]) },
    { file: 'Bar.tsx', at: 100, mates: ['a', 'b'], own: false, runs: new Map([['a', new Set()], ['b', new Set(['LIN-9'])]]) },
  ])
})

test('axisTicks rounds to the quarter hour for a two-hour window', () => {
  const now = new Date(2026, 11, 18, 14, 40).getTime()
  const ticks = axisTicks(now - 120 * 60_000, now)
  expect(ticks.map((x) => new Date(x).getMinutes() % 15)).toEqual(ticks.map(() => 0))
  expect(ticks.length).toBe(8)
})

test('laneTotals counts staged mates once: ttyld lanes, else one each; mates off the map are not summed', () => {
  const m = (mate_id: string, busy: boolean, lanes?: { open: number; busy: number }) => ({ mate_id, label: mate_id, busy, run: null, lanes })
  const board = { crew: true, warnings: [], queue: [], stages: [{ stage: 'implement', role: 'eng', queued: 0, mates: [m('eng', true, { open: 2, busy: 1 }), m('eng-2', false)] }] }
  const r = laneTotals([], ['eng', 'eng-2', 'perf'], board, new Map(), 1_000_000)
  expect([r.total, r.running]).toEqual([3, 1])
  expect(r.by.get('perf')?.staged).toBe(false)
})

test('firstMatch names the rule that took the run and the rules listed before it that did not', () => {
  const edges = [{ stage: 'plan', when: 'touches 2+ services' }, { stage: 'implement', when: 'small, well understood' }, { stage: 'end' }]
  expect(firstMatch(edges, 'implement')).toEqual({ when: 'small, well understood', skipped: [edges[0]] })
  expect(firstMatch(edges, 'plan')).toEqual({ when: 'touches 2+ services', skipped: [] })
  // A guard-only edge has no rule to quote; an unknown stage matches nothing.
  expect(firstMatch(edges, 'end')).toBeNull()
  expect(firstMatch(edges, 'qa')).toBeNull()
  expect(firstMatch(undefined, 'plan')).toBeNull()
})

test('stepBranch picks the branch its mate worked on while it held the step', () => {
  const step = { stage: 'implement', mate: 'eng', epoch: 1, from: 100, to: 200, end: 'handed', next: 'review', rework: false, slot: null, reason: null, notes: [] } as RunStep
  const t = (mate_id: string, name: string, first_at: number, last_at: number, count = 1) => ({ session: 's', mate_id, kind: 'branch', name, first_at, last_at, count })
  expect(stepBranch([t('eng', 'ttyl/a', 120, 150), t('eng', 'ttyl/b', 130, 140, 5), t('rev', 'ttyl/c', 120, 150), t('eng', 'ttyl/d', 300, 400)], step)).toBe('ttyl/b')
  expect(stepBranch([], step)).toBeNull()
})

test('layoutGraph puts the labels of two rules between the same stages one above the other', () => {
  const two = stage('review', 'review', ['implement', 'implement'])
  two.to = [{ stage: 'implement', when: 'changes asked' }, { stage: 'implement', when: 'checks fail' }]
  const g = layoutGraph([stage('implement', 'eng', ['review']), two], FULL_GRAPH)
  const back = g.edges.filter((e) => e.back)
  expect(back.length).toBe(2)
  expect(back[1]!.label.y - back[0]!.label.y).toBeGreaterThanOrEqual(14)
})

test('layoutGraph draws a qa rule back to implement past the review card, reaching down to qa', () => {
  const review = stage('review', 'review', ['qa', 'implement'])
  review.to = [{ stage: 'qa' }, { stage: 'implement', when: 'changes asked' }]
  const qa = stage('qa', 'qa', ['implement'])
  qa.to = [{ stage: 'implement', when: 'checks fail' }]
  const g = layoutGraph([stage('implement', 'eng', ['review']), review, qa], FULL_GRAPH)
  const back = g.edges.filter((e) => e.back)
  expect(back.map((e) => e.from)).toEqual(['review', 'qa'])
  const qaNode = g.nodes.find((n) => n.id === 'qa')!
  const loop = back.find((e) => e.from === 'qa')!
  expect(loop.to).toBe('implement')
  // It leaves qa's own row, not review's.
  expect(Number(loop.d.match(/^M[\d.]+,([\d.]+)/)![1])).toBeGreaterThan(qaNode.y)
})

test('a merge attaches to the run whose step held the claim, not to another run the same mate took since', () => {
  let seq = 0
  const ev = (at: number, kind: string, mate_id: string | null, run: string | null, detail: string) => ({ seq: ++seq, at: at * 60_000, kind, mate_id, run, detail })
  const events = [
    ev(1, 'claim', 'rev', 'LIN-48', 'took stage review, epoch 1'),
    ev(5, 'handoff', 'rev', 'LIN-48', 'to stage qa, queued: approved'),
    ev(6, 'claim', 'rev', 'LIN-50', 'took stage review, epoch 1'),
    ev(10, 'merge', 'rev', null, 'merged: acme/app#650'),
  ]
  expect(runJourney(events, 'LIN-48', ['review', 'qa'])!.merge).toBeNull()
  expect(runJourney(events, 'LIN-50', ['review', 'qa'])!.merge).toEqual({ asked: null, at: 600_000, ref: '#650' })
  // With no later claim, the merge that settles after the hand-on is still the run's.
  expect(runJourney(events.slice(0, 2).concat(ev(8, 'merge', 'rev', null, 'merged: acme/app#611')), 'LIN-48', ['review', 'qa'])!.merge?.ref).toBe('#611')
})

test('two runs on one mate: a claim made the instant the first run was handed on keeps the merge off the first run', () => {
  let seq = 0
  const ev = (at: number, kind: string, mate_id: string | null, run: string | null, detail: string) => ({ seq: ++seq, at: at * 60_000, kind, mate_id, run, detail })
  const events = [
    ev(1, 'claim', 'rev', 'LIN-48', 'took stage review, epoch 1'),
    ev(5, 'handoff', 'rev', 'LIN-48', 'to stage qa, queued: approved'),
    ev(5, 'claim', 'rev', 'LIN-50', 'took stage review, epoch 1'),
    ev(8, 'merge', 'rev', null, 'merged: acme/app#650'),
  ]
  const a = runJourney(events, 'LIN-48', ['review', 'qa'])!
  const b = runJourney(events, 'LIN-50', ['review', 'qa'])!
  expect(a.merged).toBe(false)
  expect(a.prs).toEqual([])
  expect(b.merge).toEqual({ asked: null, at: 480_000, ref: '#650' })
})

test('C6: the merge card starts when ttyld raised it for the same PR, and a refused guard is marked on its step', () => {
  let seq = 0
  const ev = (at: number, kind: string, mate_id: string | null, run: string | null, detail: string) => ({ seq: ++seq, at: at * 60_000, kind, mate_id, run, detail })
  const events = [
    ev(1, 'claim', 'eng', 'LIN-48', 'took stage implement, epoch 1'),
    ev(3, 'guard_failed', 'eng', 'LIN-48', 'to stage review: ci_green failed: 2 failing'),
    ev(4, 'handoff', 'eng', 'LIN-48', 'to stage review, queued: ready'),
    ev(5, 'claim', 'rev', 'LIN-48', 'took stage review, epoch 2'),
    ev(6, 'merge', 'rev', null, 'merge_request: acme/app#640'),
    ev(7, 'merge', 'rev', null, 'merge_request: acme/app#611'),
    ev(9, 'handoff', 'rev', 'LIN-48', 'to stage end, queued: approved'),
    ev(10, 'merge', 'rev', null, 'merged: acme/app#611'),
  ]
  const j = runJourney(events, 'LIN-48', ['implement', 'review'])!
  expect(j.merge).toEqual({ asked: 420_000, at: 600_000, ref: '#611' })
  expect(j.steps[0]!.notes).toEqual([{ at: 180_000, tone: 'fail', what: 'ci_green', text: '2 failing', refused: true }])
})

test('guardChecks names the checks a guard holds, as ttyld reads it', () => {
  expect(guardChecks('pr_open, ci_green')).toEqual(['pr_open', 'ci_green'])
  expect(guardChecks(' needs_done, needs_done ')).toEqual(['needs_done'])
  expect(guardChecks('pr_open, cmd: make check, fast')).toEqual(['pr_open', 'cmd: make check, fast'])
  expect(guardChecks('the spec names the files')).toEqual([])
  expect(guardChecks('ci_green pr_open')).toEqual([])
  expect(guardChecks(null)).toEqual([])
})

test('a claim line that names a slot puts it on the stretch', () => {
  const l = buildLanes([at(1, 10, 'claim', 'took stage implement, epoch 2, slot B', 'c_1', 'LIN-42')], ['c_1'], 0, 60 * 60_000)[0]!
  expect(l.segs[0]).toMatchObject({ run: 'LIN-42', epoch: 2, slot: 'B' })
})

test('a late lease labels the matching claim in lanes and the run journey', () => {
  const events = [
    at(1, 10, 'claim', 'took stage implement, epoch 1', 'c_1', 'LIN-42'),
    at(2, 20, 'claim_done', 'moved on to new work', 'c_1', 'LIN-42'),
    at(3, 21, 'claim', 'took stage review, epoch 2', 'c_1', 'LIN-42'),
    at(4, 22, 'claim', 'took stage implement, epoch 1', 'c_2', 'LIN-43'),
    at(5, 23, 'claim_slot', 'epoch 1, slot B', 'c_1', 'LIN-42'),
  ]
  const lanes = buildLanes(events, ['c_1', 'c_2'], 0, 60 * 60_000)
  expect(lanes[0]!.segs.map(s => s.slot)).toEqual(['B', null])
  expect(lanes[1]!.segs.map(s => s.slot)).toEqual([null])
  const journey = runJourney(events, 'LIN-42', ['implement', 'review'])!
  expect(journey.steps.map(s => [s.epoch, s.slot])).toEqual([[1, 'B'], [2, null]])
})

// ---- H4: the Captain and You on the graph, the lines' flows, the runs strip ----

const flowMap = (): CrewBoard => ({
  crew: true,
  warnings: [],
  queue: [{ stage: 'implement', role: 'eng', kind: 'rework', run: 'r_b', run_tag: 'LIN-9', from: 'review', task: 'fix', enqueued_at: 0 }],
  leases: [{ stage: 'review', run: 'r_a', run_tag: '#613', mate_id: 'rev', claimed_at: 50 * 60_000 }],
  stages: [
    { stage: 'triage', role: 'pm', mates: [{ mate_id: 'pm', label: 'pm', busy: false, run: null }], queued: 0, to: [{ stage: 'implement' }] },
    { stage: 'implement', role: 'eng', mates: [{ mate_id: 'eng', label: 'eng', busy: false, run: null }], queued: 1, to: [{ stage: 'review' }] },
    { stage: 'review', role: 'review', mates: [{ mate_id: 'rev', label: 'review', busy: true, run: 'r_a' }], queued: 0, to: [{ stage: 'implement', when: 'changes' }, { stage: 'end' }] },
  ],
})
const fe = (seq: number, min: number, kind: string, mate_id: string | null, run: string, detail: string): CrewEvent => ({ seq, at: min * 60_000, kind, mate_id, run, detail })

test('crewFlows reads routes, handoffs, bounces back up the map and results; a direct session ending is no result', () => {
  const events = [
    fe(1, 0, 'handoff', null, 'r_a', 'router to stage triage, queued: a'),
    fe(2, 1, 'claim', 'pm', 'r_a', 'took stage triage, epoch 1'),
    fe(3, 5, 'handoff', 'pm', 'r_a', 'to stage implement, queued: a'),
    fe(4, 6, 'claim', 'eng', 'r_a', 'took stage implement, epoch 1'),
    fe(5, 20, 'handoff', 'eng', 'r_a', 'to stage review, queued: a'),
    fe(6, 21, 'claim', 'rev', 'r_a', 'took stage review, epoch 1'),
    fe(7, 30, 'handoff', 'rev', 'r_a', 'to stage implement, queued: changes'),
    fe(8, 40, 'claim_done', 'eng', 'r_a', 'completed'),
    fe(9, 41, 'claim_done', 'eng', 'r_c', 'direct handoff ended with its session'),
  ]
  const flows = crewFlows(events, flowMap())
  expect(flows.map((f) => `${f.kind} ${f.from}>${f.to}`)).toEqual([
    `route ${CAPTAIN}>triage`,
    'handoff triage>implement',
    'handoff implement>review',
    'bounce review>implement',
    // The result leaves the stage the run was last claimed at, not where its mate is listed.
    `result review>${CAPTAIN}`,
  ])
  // Lines pulse for ten minutes after something moved (the bounce at 30 min no longer does at 45), and an ask while it waits.
  const ends = graphEnds(flowMap(), flows, ['eng'])
  expect(ends).toEqual({ routes: ['triage', 'triage'], results: ['review'], asks: ['implement'] })
  expect([...liveLines(flows, ends, 45 * 60_000)].sort()).toEqual([`ask:implement>${YOU}`, `result:review>${CAPTAIN}`])
  expect(liveLines(flows, ends, 35 * 60_000).has('bounce:review>implement')).toBe(true)
})

test('layoutGraph puts the Captain and You on a row above the stages, routes into the first, results up the left, asks up the right', () => {
  const g = layoutGraph(flowMap().stages, undefined, { routes: ['triage', 'review'], results: ['review'], asks: ['implement'] })
  const at = new Map(g.nodes.map((n) => [n.id, n]))
  const cap = at.get(CAPTAIN)!
  const you = at.get(YOU)!
  expect(cap.y).toBe(you.y)
  expect(cap.x).toBeLessThan(you.x)
  expect(at.get('triage')!.y).toBeGreaterThan(cap.y + cap.h)
  // Done is a card now, as tall as a stage, with room for today's merges.
  expect(at.get('end')!.h).toBe(at.get('triage')!.h)
  const kinds = g.edges.map((e) => `${e.kind} ${e.from}>${e.to}`)
  expect(kinds).toEqual(['handoff triage>implement', 'handoff implement>review', 'bounce review>implement', 'handoff review>end', `route ${CAPTAIN}>triage`, `route ${CAPTAIN}>review`, `result review>${CAPTAIN}`, `ask implement>${YOU}`])
  const d = (k: string) => g.edges.find((e) => `${e.kind} ${e.from}>${e.to}` === k)!.d
  // The first row's route is a curve from the Captain's foot; a deeper one goes round the left, as does the result.
  expect(d(`route ${CAPTAIN}>triage`)).toStartWith(`M${cap.x + cap.w / 2},${cap.y + cap.h} C`)
  expect(d(`result review>${CAPTAIN}`)).toEndWith(`H${cap.x}`)
  // The ask lands on You's right side.
  expect(d(`ask implement>${YOU}`)).toEndWith(`H${you.x + you.w}`)
  // Without ends, the map is as before: no Captain, a small Done.
  const plain = layoutGraph(flowMap().stages)
  expect(plain.nodes.some((n) => n.id === CAPTAIN)).toBe(false)
  expect(plain.nodes.find((n) => n.id === 'end')!.h).toBe(26)
})

test('runStrip: open runs, claimed first, two minutes a cell from their start, waits between stages, the rest later', () => {
  const events = [
    fe(1, 0, 'handoff', null, 'r_a', 'router to stage triage, queued: a'),
    fe(2, 0, 'claim', 'pm', 'r_a', 'took stage triage, epoch 1'),
    fe(3, 10, 'handoff', 'pm', 'r_a', 'to stage implement, queued: a'),
    fe(4, 14, 'claim', 'eng', 'r_a', 'took stage implement, epoch 1'),
    fe(5, 30, 'handoff', 'eng', 'r_a', 'to stage review, queued: a'),
    fe(6, 30, 'claim', 'rev', 'r_a', 'took stage review, epoch 1'),
  ]
  const rows = runStrip(flowMap(), events, 40 * 60_000)
  expect(rows.map((r) => [r.tag, r.stage, r.place, r.of, r.waiting])).toEqual([
    ['#613', 'review', 3, 3, false],
    ['LIN-9', 'implement', 2, 3, true],
  ])
  const cells = rows[0]!.cells
  expect(cells).toHaveLength(STRIP_CELLS)
  // 0-10 min triage (5 cells), 10-14 waiting (2), 14-30 implement (8), 30-40 review (5), then later.
  expect(cells.slice(0, 21).map((c) => (c.state === 'work' ? c.stage![0] : c.state[0])).join('')).toBe('tttttwwiiiiiiiirrrrrl')
  // Stages alternate their shade so a change shows.
  expect([cells[0]!.shade, cells[8]!.shade, cells[16]!.shade]).toEqual([0, 1, 0])
  // A queued run the log doesn't know yet waits from when it was queued.
  expect(rows[1]!.cells.slice(0, 3).map((c) => c.state)).toEqual(['wait', 'wait', 'wait'])
})

// ---- H7 / C1: the mates graph ----

/** Two eng mates on implement, one holding LIN-9's rework offer; a review bounce and a result in the log. */
const mateMap = (): CrewBoard => ({
  ...flowMap(),
  stages: [
    flowMap().stages[0]!,
    { ...flowMap().stages[1]!, mates: [{ mate_id: 'eng', label: 'eng', busy: true, run: 'r_c' }, { mate_id: 'eng2', label: 'eng-2', busy: false, run: null }] },
    flowMap().stages[2]!,
  ],
  queue: [{ stage: 'implement', role: 'eng', kind: 'rework', run: 'r_b', run_tag: 'LIN-9', from: 'review', task: 'fix', enqueued_at: 0, prefer: 'eng2' }],
  leases: [
    { stage: 'review', run: 'r_a', run_tag: '#613', mate_id: 'rev', claimed_at: 21 * 60_000 },
    { stage: 'implement', run: 'r_c', run_tag: 'LIN-7', mate_id: 'eng', claimed_at: 2 * 60_000 },
  ],
})
const mateEvents = [
  fe(1, 0, 'handoff', null, 'r_a', 'router to stage triage, queued: a'),
  fe(2, 1, 'claim', 'pm', 'r_a', 'took stage triage, epoch 1'),
  fe(3, 5, 'handoff', 'pm', 'r_a', 'to stage implement, queued: a'),
  fe(4, 6, 'claim', 'eng', 'r_a', 'took stage implement, epoch 1'),
  fe(5, 20, 'handoff', 'eng', 'r_a', 'to stage review, queued: a'),
  fe(6, 21, 'claim', 'rev', 'r_a', 'took stage review, epoch 1'),
  fe(7, 25, 'handoff', 'rev', 'r_b', 'to stage implement, queued: changes'),
  fe(8, 26, 'claim_done', 'rev', 'r_d', 'completed'),
]

test('crewFlows notes who took each run where it went: the claim after it, else the lease', () => {
  const flows = crewFlows(mateEvents, mateMap())
  expect(flows.map((f) => `${f.kind} ${f.run} ${f.mate ?? '-'}>${f.by ?? '?'}`)).toEqual([
    'route r_a ->pm',
    'handoff r_a pm>eng',
    'handoff r_a eng>rev',
    // LIN-9 waits in implement's queue: nobody took it yet.
    'bounce r_b rev>?',
    `result r_d rev>?`,
  ])
})

test('crewMates lists each mate once in map order, with its stage, the runs it holds as tags, and whether it waits on you', () => {
  expect(crewMates(mateMap(), ['eng2'])).toEqual([
    { id: 'pm', stage: 'triage', runs: [], state: 'idle' },
    { id: 'eng', stage: 'implement', runs: ['LIN-7'], state: 'busy' },
    { id: 'eng2', stage: 'implement', runs: [], state: 'asking' },
    { id: 'rev', stage: 'review', runs: ['#613'], state: 'busy' },
  ])
})

test('crewLanes: a lane from the Captain to each open run\'s mate, results back, handoffs between mates, the Captain\'s lines to You and Done', () => {
  const board = mateMap()
  const mates = crewMates(board, [])
  const now = 30 * 60_000
  const lanes = crewLanes(board, crewFlows(mateEvents, board), mates, [], now)
  const line = (l: CrewLane) => `${l.kind} ${l.from}>${l.to}${l.run ? ` ${l.run}` : ''}${l.live ? ' live' : ''}`
  expect(lanes.map(line)).toEqual([
    `ask ${CAPTAIN}>${YOU}`,
    // pm holds nothing, but the Captain queues new runs at its stage.
    `route ${CAPTAIN}>pm`,
    `route ${CAPTAIN}>eng r_c`,
    // LIN-9 waits for the mate it is offered to; it bounced five minutes ago, so its line is live.
    `route ${CAPTAIN}>eng2 r_b live`,
    `route ${CAPTAIN}>rev r_a live`,
    `result rev>${CAPTAIN} r_d live`,
    'handoff pm>eng',
    'handoff eng>rev',
    `result ${CAPTAIN}>${END}`,
  ])
  const kinds = (ls: CrewLane[]) => Object.fromEntries(['route', 'handoff', 'result', 'bounce', 'ask'].map((k) => [k, ls.filter((l) => l.kind === k).length]))
  expect(kinds(lanes)).toEqual({ route: 4, handoff: 2, result: 2, bounce: 0, ask: 1 })
  // The bounce's taker is unknown with two mates on implement: left out of the lanes, counted on the pill.
  expect(crewMoves(board, crewFlows(mateEvents, board), now)).toEqual({ handoffs: 2, bounces: 1 })
  // Someone waiting on you lights the Captain's line to You; no Done line when the map has no end.
  const asked = crewLanes(board, [], mates, ['eng2'], now, false)
  expect(asked[0]).toMatchObject({ kind: 'ask', live: true })
  expect(asked.some((l) => l.to === END)).toBe(false)
})

/** Whether two boxes overlap. */
const overlap = (a: { x: number; y: number; w: number; h: number }, b: typeof a) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h

function checkFlow(g: FlowLayout, width: number) {
  for (const [i, a] of g.nodes.entries()) {
    expect(a.x).toBeGreaterThanOrEqual(0)
    expect(a.x + a.w).toBeLessThanOrEqual(width)
    expect(a.y + a.h).toBeLessThanOrEqual(g.height)
    for (const b of g.nodes.slice(i + 1)) expect(overlap(a, b)).toBe(false)
  }
}

test('layoutFlow, wide (H7): the Captain left, You and Done in the middle, the mates in a column on the right, nothing overlapping', () => {
  const board = mateMap()
  const mates = crewMates(board, [])
  const lanes = crewLanes(board, crewFlows(mateEvents, board), mates, [], 30 * 60_000)
  const g = layoutFlow(mates, lanes, 1000, { moves: true })
  expect(g.wide).toBe(true)
  expect(g.width).toBe(1000)
  checkFlow(g, 1000)
  const at = new Map(g.nodes.map((n) => [n.id, n]))
  const cap = at.get(CAPTAIN)!
  const you = at.get(YOU)!
  const done = at.get(END)!
  expect(g.nodes.filter((n) => n.kind === 'mate').map((n) => n.id)).toEqual(['pm', 'eng', 'eng2', 'rev'])
  // Left to right: the Captain, then You over Done, then the mates top to bottom.
  expect(cap.x + cap.w).toBeLessThan(you.x)
  expect(you.x).toBe(done.x)
  expect(you.y).toBeLessThan(done.y)
  const col = g.nodes.filter((n) => n.kind === 'mate')
  for (const m of col) expect(m.x).toBeGreaterThan(you.x + you.w)
  for (const [i, m] of col.slice(1).entries()) expect(m.y).toBeGreaterThan(col[i]!.y)
  // Every Captain lane leaves its right side; handoffs leave and land on the mates' right side.
  for (const l of g.lines.filter((x) => x.from === CAPTAIN || x.to === CAPTAIN)) expect(l.d).toStartWith(`M${cap.x + cap.w},`)
  const mateR = col[0]!.x + col[0]!.w
  for (const l of g.lines.filter((x) => x.kind === 'handoff')) {
    expect(l.d).toStartWith(`M${mateR},`)
    expect(l.d).toEndWith(`H${mateR}`)
  }
  // A result runs back to the Captain; the pill between the mates sits in the gap under the second.
  expect(g.lines.find((l) => l.kind === 'result' && l.to === CAPTAIN)!.rev).toBe(true)
  expect(g.moves!.y).toBeGreaterThan(at.get('eng')!.y + at.get('eng')!.h)
  expect(g.moves!.y + 22).toBeLessThan(at.get('eng2')!.y)
})

test('layoutFlow, narrow (C1): one column of You, the mates and Done right of the Captain, at the drawer\'s width', () => {
  const board = mateMap()
  const mates = crewMates(board, [])
  const lanes = crewLanes(board, crewFlows(mateEvents, board), mates, [], 30 * 60_000)
  const g = layoutFlow(mates, lanes, 376)
  expect(g.wide).toBe(false)
  checkFlow(g, 376)
  expect(g.nodes.map((n) => n.id)).toEqual([CAPTAIN, YOU, 'pm', 'eng', 'eng2', 'rev', END])
  const col = g.nodes.slice(1)
  for (const n of col) expect(n.x).toBe(col[0]!.x)
  // The Captain's line to You is straight; the rest drop down its left and turn into their node.
  expect(g.lines.find((l) => l.to === YOU)!.d).not.toContain('V')
  for (const l of g.lines.filter((x) => x.from === CAPTAIN && x.to !== YOU)) expect(l.d).toStartWith('M')
  // Laid out for the width it gets, never shrunk: a wider drawer gives a wider column.
  const wider = layoutFlow(mates, lanes, 520)
  expect(wider.nodes[1]!.w).toBeGreaterThan(col[0]!.w)
})

test('layoutFlow ties the lanes as H7 does: the bundle upright, the turns up and down, and the lanes round the right', () => {
  const board = mateMap()
  const mates = crewMates(board, [])
  const lanes = crewLanes(board, crewFlows(mateEvents, board), mates, [], 30 * 60_000)
  const g = layoutFlow(mates, lanes, 1000, { moves: true })
  const [bundle, ...rest] = g.ties
  // The bundle's tie stands across the Captain's lanes, the runs pill 46 px over the bundle's top, on the tie.
  expect(bundle!.along).toBe(true)
  expect(bundle!.w).toBe(8)
  expect(g.runs.x).toBe(bundle!.x + 4)
  expect(g.runs.y).toBe(bundle!.y + 8 - 46)
  for (const k of rest) expect(k.along).toBe(false)
  // You and Done take the mates' width; the You lane turns 80 px before them.
  const at = new Map(g.nodes.map((n) => [n.id, n]))
  expect(at.get(YOU)!.w).toBe(at.get('pm')!.w)
  expect(g.lines.find((l) => l.to === YOU)!.d).toContain(`Q${at.get(YOU)!.x - 80},`)
})

test('layoutFlow keeps every card\'s own text whole: the narrow Captain widens to fit, and the wide layout gives way when it cannot', () => {
  const board = mateMap()
  const mates = crewMates(board, [])
  const lanes = crewLanes(board, crewFlows(mateEvents, board), mates, [], 30 * 60_000)
  const fit = (id: string) => (id === CAPTAIN ? 190 : 100)
  const narrow = layoutFlow(mates, lanes, 376, { fit })
  const cap = narrow.nodes.find((n) => n.id === CAPTAIN)!
  expect(cap.w).toBe(190)
  // The column gives way, never under the Captain.
  const col = narrow.nodes.find((n) => n.id === YOU)!
  expect(col.x).toBeGreaterThanOrEqual(cap.x + cap.w + 12)
  // A Captain too wide for H7's cards draws C1's column instead.
  expect(layoutFlow(mates, lanes, 1000, { fit: (id) => (id === CAPTAIN ? 260 : 100) }).wide).toBe(false)
  expect(layoutFlow(mates, lanes, 1000, { fit }).wide).toBe(true)
})

test('the open lane takes its title from the matching active claim epoch', () => {
  const events = [
    at(1, 1, 'status', 'Working: Review #1027', 'reviewer'),
    at(2, 2, 'claim', 'took stage direct, epoch 3', 'reviewer', 'run'),
    at(3, 3, 'claim', 'took stage review, epoch 4', 'reviewer', 'run'),
    at(4, 4, 'claim_done', 'epoch 3: the merge card is asked', 'reviewer', 'run'),
  ]
  const leases = [{ mate_id: 'reviewer', run: 'run', stage: 'review', epoch: 4, task: 'Review #1028\nContext' }]
  const [lane] = buildLanes(events, ['reviewer'], 0, 5 * 60_000, undefined, leases)
  expect(lane?.segs.map(({ epoch, label, state }) => [epoch, label, state])).toEqual([
    [3, 'Review #1027', 'done'],
    [4, 'Review #1028', 'running'],
  ])
})
