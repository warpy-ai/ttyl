import { expect, test } from 'bun:test'
import { boardThreads, doneThreads, inChannel, runPath } from './board.ts'
import { isolate } from './testing.ts'
import type { CrewBoard, CrewEvent } from './crew.ts'
import type { LiveTalk, TalkView } from './types.ts'

// The Board's Channels (H7, B1): threads from the board, the log and the talks.

isolate()
const MIN = 60_000
const T = 1_000 * MIN

const board: CrewBoard = {
  crew: true,
  warnings: [],
  stages: [
    { stage: 'triage', role: 'pm', queued: 0, mates: [], to: [{ stage: 'implement', when: 'small' }, { stage: 'end' }] },
    { stage: 'implement', role: 'eng', queued: 0, mates: [], to: [{ stage: 'review', guard: 'ci_green' }] },
    { stage: 'review', role: 'review', queued: 0, mates: [], to: [{ stage: 'implement', when: 'changes asked' }, { stage: 'qa' }] },
    { stage: 'qa', role: 'qa', queued: 0, mates: [], to: [{ stage: 'end' }] },
  ],
  queue: [{ stage: 'implement', role: 'eng', kind: 'rework', run: 'r_2', run_tag: 'LIN-2', from: 'review', task: 'Rework the errors', enqueued_at: T - 3 * MIN }],
  leases: [{ stage: 'implement', run: 'r_1', run_tag: 'LIN-1', mate_id: 'eng', epoch: 3, lease_until: T + 2 * MIN, task: 'Rate limit', claimed_at: T - 20 * MIN }],
  tasks: [
    { id: 'k_1', run: 'r_1', run_tag: 'LIN-1', stage: 'implement', state: 'claimed', needs: [], task: 'Rate limit' },
    { id: 'k_3', run: 'r_3', run_tag: 'LIN-3', stage: 'implement', state: 'waiting', needs: ['k_1'], task: 'Replay' },
    { id: 'k_4', run: 'r_4', run_tag: 'LIN-4', stage: 'implement', state: 'blocked', needs: [], block_kind: 'blocked', block_reason: 'May it retry a POST?', task: 'Retry uploads' },
    { id: 'k_5', run: 'r_5', run_tag: 'LIN-5', stage: 'implement', state: 'blocked', needs: [], block_kind: 'needs_failed', task: 'Wake handler' },
  ],
}

let seq = 0
const ev = (ago: number, kind: string, mate: string | null, run: string | null, detail: string): CrewEvent => ({ seq: ++seq, at: T - ago * MIN, kind, mate_id: mate, run, detail })
const events: CrewEvent[] = [
  ev(60, 'handoff', null, 'r_1', 'router to stage triage, queued: Rate limit'),
  ev(58, 'claim', 'pm', 'r_1', 'took stage triage, epoch 1'),
  ev(50, 'handoff', 'pm', 'r_1', 'to stage implement, queued: Rate limit'),
  ev(48, 'claim', 'eng', 'r_1', 'took stage implement, epoch 1'),
  ev(40, 'handoff', 'eng', 'r_1', 'to stage review, queued: Rate limit'),
  ev(38, 'claim', 'rev', 'r_1', 'took stage review, epoch 2'),
  ev(30, 'handoff', 'rev', 'r_1', 'to stage implement, queued: Changes asked'),
  ev(20, 'claim', 'eng', 'r_1', 'took stage implement, epoch 3'),
  // Run-less, as ttyld logs replies: eng holds r_1 alone now.
  ev(5, 'reply', 'eng', null, 'The bucket is in.'),
  ev(4, 'lane_clash', 'eng', null, "qa's lane also touches share.rs"),
  // pm holds no run: its line stays off every thread.
  ev(3, 'status', 'pm', null, 'writing notes'),
  ev(90, 'handoff', null, 'r_9', 'router to stage triage, queued: Old work'),
  ev(89, 'claim', 'pm', 'r_9', 'took stage triage, epoch 1'),
  ev(88, 'handoff', 'pm', 'r_9', 'to stage end, queued: Old work'),
]
const talks: TalkView[] = [{ id: 'tk1', kind: 'consult', from_id: 'eng', from_label: '#2 eng', to_id: 'rev', to_label: '#3 rev', summary: 'Back off on 429?', run: 'r_1', ok: true, at: T - 10 * MIN }]
const live: LiveTalk[] = [{ id: 'lt1', kind: 'consult', workspace: 1, from_id: 'eng', from_label: 'eng', to_id: 'rev', to_label: 'rev', summary: 'Is the test enough?', run: 'r_1', started_at: T - MIN }]

test('a claim, a queued run and each waiting or blocked task are threads, tagged as a person reads them', () => {
  const all = boardThreads(board, events, talks, live)
  expect(all.map((x) => [x.tag, x.state, x.flag])).toEqual([
    ['LIN-1', 'claimed', null],
    ['LIN-2', 'ready', { kind: 'rework' }],
    ['LIN-3', 'waiting', { kind: 'needs', tags: ['LIN-1'] }],
    ['LIN-4', 'blocked', { kind: 'ask' }],
    ['LIN-5', 'blocked', null],
  ])
  const claim = all[0]!
  expect([claim.holder, claim.unblocks]).toEqual(['eng', ['LIN-3']])
})

test('a thread’s posts: routed, handed on and back, claims, what its holder said while it held only that run, and talks', () => {
  const claim = boardThreads(board, events, talks, live)[0]!
  expect(claim.posts.map((p) => p.type)).toEqual(['routed', 'claim', 'handoff', 'claim', 'handoff', 'claim', 'handoff', 'claim', 'talk', 'said', 'clash', 'talk'])
  const back = claim.posts.filter((p) => p.type === 'handoff').map((p) => p.type === 'handoff' && [p.stage, p.back, p.edge?.n, p.edge?.of])
  expect(back).toEqual([
    ['implement', false, 1, 2],
    ['review', false, 1, 1],
    ['implement', true, 1, 2],
  ])
  const waited = claim.posts.flatMap((p) => (p.type === 'claim' ? [p.waited! / MIN] : []))
  expect(waited).toEqual([2, 2, 2, 10])
  expect(claim.posts.at(-1)).toMatchObject({ type: 'talk', live: true })
  expect(claim.faces).toEqual(['eng'])
})

test('the path reads along the map: done before, the stage it is in, the stages ahead with their guards', () => {
  const claim = boardThreads(board, events).find((x) => x.tag === 'LIN-1')!
  expect(runPath(claim, board, T).map((s) => [s.stage, s.state, s.by, s.ms === null ? null : s.ms / MIN, s.guard])).toEqual([
    ['triage', 'done', 'pm', 8, null],
    ['implement', 'now', 'eng', 20, null],
    ['review', 'next', null, null, 'ci_green'],
    ['qa', 'next', null, null, null],
  ])
})

test('channels: a stage’s threads, the owner’s asks, a mate’s, and what left the map under Done', () => {
  const open = boardThreads(board, events, talks)
  const done = doneThreads(board, events, talks)
  expect(done.map((x) => [x.tag, x.title])).toEqual([['r_9', 'Old work']])
  expect(inChannel({ kind: 'stage', stage: 'implement' }, open, done, 'open')).toHaveLength(5)
  expect(inChannel({ kind: 'asks' }, open, done, 'open').map((x) => x.tag)).toEqual(['LIN-4', 'LIN-5'])
  expect(inChannel({ kind: 'mate', id: 'rev' }, open, done, 'open').map((x) => x.tag)).toEqual(['LIN-1'])
  expect(inChannel({ kind: 'stage', stage: 'triage' }, open, done, 'done').map((x) => x.tag)).toEqual(['r_9'])
})
