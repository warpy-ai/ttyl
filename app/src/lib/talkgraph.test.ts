import { expect, test } from 'bun:test'
import type { CrewBoard, CrewEvent } from './crew.ts'
import { handoffs, layout, offsets, strokeOf, talkGraph } from './talkgraph.ts'
import { isolate } from './testing.ts'
import type { LiveTalk, TalkView } from './types.ts'

// The Board's Talk (H7, B3): who talked to whom, from the log and the talks.

isolate()
const MIN = 60_000
const T = 1_000 * MIN
const board = {
  crew: true,
  warnings: [],
  queue: [],
  stages: [
    { stage: 'triage', role: 'pm', queued: 0, mates: [] },
    { stage: 'implement', role: 'eng', queued: 0, mates: [] },
    { stage: 'review', role: 'review', queued: 0, mates: [] },
  ],
} as CrewBoard
let seq = 0
const ev = (ago: number, kind: string, mate: string | null, run: string | null, detail: string): CrewEvent => ({ seq: ++seq, at: T - ago * MIN, kind, mate_id: mate, run, detail })
const events = [
  ev(50, 'handoff', null, 'r_1', 'router to stage triage, queued: Rate limit'),
  ev(49, 'claim', 'pm', 'r_1', 'took stage triage, epoch 1'),
  ev(40, 'handoff', 'pm', 'r_1', 'to stage implement, queued: Rate limit'),
  ev(39, 'claim', 'eng', 'r_1', 'took stage implement, epoch 1'),
  ev(30, 'handoff', 'eng', 'r_1', 'to stage review, queued: Rate limit'),
  ev(29, 'claim', 'rev', 'r_1', 'took stage review, epoch 2'),
  ev(20, 'handoff', 'rev', 'r_1', 'to stage implement, queued: Changes asked'),
  ev(19, 'claim', 'eng', 'r_1', 'took stage implement, epoch 3'),
  // Not yet taken: no line until a mate claims it.
  ev(5, 'handoff', 'eng', 'r_1', 'to stage review, queued: Again'),
  ev(4, 'ask', 'eng', 'r_1', 'approval_request: push'),
]
const talks: TalkView[] = [
  { id: 't1', kind: 'consult', from_id: 'eng', from_label: 'eng', to_id: 'rev', to_label: 'rev', summary: 'Back off on 429?', run: 'r_1', ok: true, at: T - 10 * MIN },
  { id: 't2', kind: 'read_box', from_id: 'rev', from_label: 'rev', to_id: 'eng', to_label: 'eng', summary: 'LIN-1', ok: true, at: T - 8 * MIN },
  { id: 't3', kind: 'recall', from_id: 'pm', from_label: 'pm', summary: 'limits', ok: true, at: T - 7 * MIN },
  { id: 't4', kind: 'consult', from_id: 'pm', from_label: 'pm', to_id: 'eng', to_label: 'eng', summary: 'Old', ok: true, at: T - 90 * MIN },
]
const live: LiveTalk[] = [{ id: 'l1', kind: 'consult', workspace: 1, from_id: 'eng', from_label: 'eng', to_id: 'rev', to_label: 'rev', summary: 'Enough?', run: 'r_1', started_at: T - MIN }]

test('a handoff joins the mate that gave it to the mate whose claim took it; going back up the map is a bounce', () => {
  expect(handoffs(board, events).map((x) => [x.from, x.to, x.kind])).toEqual([
    ['router', 'pm', 'handoff'],
    ['pm', 'eng', 'handoff'],
    ['eng', 'rev', 'handoff'],
    ['rev', 'eng', 'bounce'],
  ])
})

test('the last hour: one line per pair and kind, live while a talk is in flight, counted by kind', () => {
  const g = talkGraph(board, events, talks, live, T - 60 * MIN, 'all')
  expect(g.parties).toEqual(['router', 'eng', 'rev', 'pm'])
  expect(g.lines.map((l) => [l.id, l.n, l.live]).sort()).toEqual([
    ['eng pm handoff', 1, false],
    ['eng rev bounce', 1, false],
    ['eng rev consult', 2, true],
    ['eng rev handoff', 1, false],
    ['eng rev read_box', 1, false],
    ['pm router handoff', 1, false],
  ])
  expect(g.byKind).toEqual([
    ['handoff', 3],
    ['consult', 2],
    ['read_box', 1],
    ['recall', 1],
    ['bounce', 1],
    ['ask', 1],
  ])
})

test('the kinds switch and the window keep only theirs; a live talk shows in any window', () => {
  expect(talkGraph(board, events, talks, live, T - 60 * MIN, 'reading').lines.map((l) => l.id)).toEqual(['eng rev read_box'])
  expect(talkGraph(board, events, talks, live, T - 60 * MIN, 'handoffs').lines.map((l) => l.kind).sort()).toEqual(['bounce', 'handoff', 'handoff', 'handoff'])
  expect(talkGraph(board, events, talks, live, T - 2 * MIN, 'all').lines.map((l) => l.id)).toEqual(['eng rev consult'])
})

test('the Captain sits in the middle and five mates take the frame’s places; more go on a ring; side by side lines sit 7 apart', () => {
  const at = layout(['router', 'b', 'a'], (id) => (id === 'a' ? 1 : 2))
  expect([at.get('router'), at.get('a'), at.get('b')]).toEqual([
    { x: 470, y: 400 },
    { x: 190, y: 240 },
    { x: 470, y: 120 },
  ])
  expect(layout(['a', 'b', 'c', 'd', 'e', 'f'], () => 1).size).toBe(6)
  const g = talkGraph(board, events, talks, live, T - 60 * MIN, 'all')
  const off = offsets(g.lines)
  expect(['eng rev bounce', 'eng rev consult', 'eng rev handoff', 'eng rev read_box'].map((id) => off.get(id)).sort((a, b) => a! - b!)).toEqual([-10.5, -3.5, 3.5, 10.5])
  expect([strokeOf(1), strokeOf(3), strokeOf(9)]).toEqual([1.5, 2.5, 3.5])
})
