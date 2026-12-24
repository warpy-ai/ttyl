import { describe, expect, test } from 'bun:test'
import { captainWork, finishedLine, workDetail, workHeadline } from './captainWork.ts'
import type { CrewBoard } from './crew.ts'
import type { ApprovalView, MateView, MergeView } from './types.ts'

const NOW = 1_700_000_000_000
const mate = (id: string, name: string, x: Partial<MateView> = {}): MateView =>
  ({ id, number: 1, name, status: 'waiting', status_since: NOW, workspace: 1, ...x }) as MateView

const BOARD: CrewBoard = {
  crew: true,
  stages: [
    { stage: 'implement', role: 'eng', queued: 1, mates: [{ mate_id: 'c_code', label: 'code', busy: true, run: 'r_73' }] },
    { stage: 'review', role: 'review', queued: 0, mates: [{ mate_id: 'c_inbox', label: 'inbox', busy: false, run: null }], held: true },
  ],
  queue: [
    { stage: 'implement', role: 'eng', kind: 'new', run: 'r_80', run_tag: 'LIN-80', from: 'plan', task: 'Rate limit /share per token', enqueued_at: NOW - 14 * 60_000 },
    { stage: 'implement', role: 'eng', kind: 'rework', run: 'r_77', run_tag: 'LIN-77', from: 'review', task: 'Tidy the share sheet errors', enqueued_at: NOW - 4 * 60_000 },
  ],
  leases: [
    { stage: 'implement', run: 'r_73', run_tag: 'LIN-73', mate_id: 'c_code', task: 'Rate limit the share endpoint', claimed_at: NOW - 25 * 60_000 },
  ],
  tasks: [
    { id: 'k_73', run: 'r_73', stage: 'implement', state: 'claimed', needs: [], task: 'Rate limit the share endpoint' },
    { id: 'k_69', run: 'r_69', run_tag: 'LIN-69', stage: 'implement', state: 'blocked', needs: [], block_reason: 'Needs you: may it retry a POST?', task: 'Retry share uploads' },
  ],
  today: { since: NOW - 9 * 3600_000, routed: 6, returned: 2, merged: 4 },
  warnings: [],
}

describe('captainWork: the strip reads the crew board, not the chat', () => {
  test('a claim held is work in progress, with the mate the daemon names', () => {
    const work = captainWork({ board: BOARD, mates: [mate('c_code', 'code')] })
    expect(work.working).toHaveLength(1)
    expect(work.working[0]).toMatchObject({ who: 'code', run: 'LIN-73', task: 'Rate limit the share endpoint', stage: 'implement' })
    expect(workDetail(work.working[0]!, NOW)).toBe('LIN-73 · Rate limit the share endpoint · 25m')
  })

  test("a mate the board calls busy with no claim still shows, so the strip never says nobody is working", () => {
    const board: CrewBoard = { ...BOARD, leases: [] }
    const work = captainWork({ board, mates: [mate('c_code', 'code')] })
    expect(work.working.map((r) => [r.who, r.run])).toEqual([['code', '73']])
  })

  test("a mate missing from the daemon's list falls back to the stage's own label", () => {
    const work = captainWork({ board: BOARD, mates: [] })
    expect(work.working[0]!.who).toBe('code')
  })

  test('the queue is work waiting, oldest first, with rework marked', () => {
    const work = captainWork({ board: BOARD, mates: [] })
    expect(work.queued.map((q) => [q.run, q.rework])).toEqual([['LIN-80', false], ['LIN-77', true]])
  })

  test('a blocked task, a held stage, an ask, a merge and a mate in trouble all need the owner, once each', () => {
    const approvals = [{ id: 'ap1', mate_id: 'c_code', tool_name: 'Bash', description: '', input_preview: 'git push origin', created_at: NOW }] as ApprovalView[]
    const merges = [
      { id: 'm1', mate_id: 'c_code', repo: 'warpy-ai/ttyl', number: 1046, url: '', summary: '', state: 'open', created_at: NOW },
      { id: 'm2', mate_id: 'c_code', repo: 'warpy-ai/ttyl', number: 900, url: '', summary: '', state: 'merged', created_at: NOW },
    ] as MergeView[]
    const work = captainWork({
      board: BOARD,
      mates: [mate('c_code', 'code'), mate('c_inbox', 'inbox', { status: 'error', status_note: 'Agent signed out' })],
      approvals,
      merges,
    })
    expect(work.attention.map((a) => [a.kind, a.what])).toEqual([
      ['blocked', 'Needs you: may it retry a POST?'],
      ['held', 'You are holding review; it hands nothing out until you release it.'],
      ['ask', 'Asks to run git push'],
      ['merge', 'Asks you to merge warpy-ai/ttyl#1046'],
      ['problem', 'Agent signed out'],
    ])
    expect(work.attention[0]!.run).toBe('LIN-69')
  })

  test('no board at all: nothing to show, so the strip stays away', () => {
    const work = captainWork({ board: null, mates: [] })
    expect(work.any).toBe(false)
  })
})

describe('the words on the strip', () => {
  test('the headline counts what matters, in that order', () => {
    const work = captainWork({ board: BOARD, mates: [mate('c_code', 'code')] })
    expect(workHeadline(work)).toBe('1 working · 2 waiting · 2 need you')
  })

  test('a crew with nothing running but a day behind it reads as all clear', () => {
    const board: CrewBoard = { ...BOARD, stages: [], queue: [], leases: [], tasks: [] }
    expect(workHeadline(captainWork({ board, mates: [] }))).toBe('All clear')
  })

  test('a crew that has done nothing at all says so', () => {
    const board: CrewBoard = { crew: true, stages: [], queue: [], warnings: [] }
    expect(workHeadline(captainWork({ board, mates: [] }))).toBe('Nothing running')
  })

  test("what finished today, and nothing where ttyld doesn't send it", () => {
    expect(finishedLine(BOARD.today!)).toBe('4 merged · 2 came back for you · 6 started')
    expect(finishedLine(null)).toBe('')
    expect(finishedLine({ since: NOW, routed: 0, returned: 0, merged: 0 })).toBe('')
  })
})
