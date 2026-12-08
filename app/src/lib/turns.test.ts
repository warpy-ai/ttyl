import { expect, test } from 'bun:test'
import { mergeTurn } from './store.ts'
import type { TurnView } from './types.ts'

const running: TurnView = {
  turn: 'm_1',
  started_at: 1,
  entries: [
    { kind: 'tool', text: 'Bash ls', at: 2, id: 'toolu_1', status: 'done' },
    { kind: 'tool', text: 'Bash cargo test', at: 3, id: 'toolu_2', status: 'running' },
  ],
}

test('a turn event updates its earlier steps by id and adds new ones', () => {
  const [next] = mergeTurn([running], {
    type: 'turn',
    mate_id: 'c_1',
    turn: 'm_1',
    started_at: 1,
    updates: [{ id: 'toolu_2', status: 'failed', exit_code: 101, ended_at: 9 }],
    entries: [{ kind: 'text', text: 'Two tests fail.', at: 10 }],
  })
  expect(next.entries.map((e) => [e.text, e.status, e.exit_code])).toEqual([
    ['Bash ls', 'done', undefined],
    ['Bash cargo test', 'failed', 101],
    ['Two tests fail.', undefined, undefined],
  ])
  expect(next.entries[1].ended_at).toBe(9)
})

test("a command's output lands on its step when the call ends, and a later update keeps it", () => {
  const ended = mergeTurn([running], {
    type: 'turn',
    mate_id: 'c_1',
    turn: 'm_1',
    started_at: 1,
    updates: [{ id: 'toolu_2', status: 'failed', exit_code: 101, ended_at: 9, output: 'test a ... FAILED\n2 failed' }],
  })
  const [next] = mergeTurn(ended, { type: 'turn', mate_id: 'c_1', turn: 'm_1', started_at: 1, updates: [{ id: 'toolu_2', ended_at: 10 }] })
  expect(next.entries[1]).toMatchObject({ text: 'Bash cargo test', status: 'failed', exit_code: 101, output: 'test a ... FAILED\n2 failed', ended_at: 10 })
  expect(next.entries[0].output).toBeUndefined()
})

test('an update reaches a step added in the same event, and only the newest step with its id', () => {
  const [next] = mergeTurn([running], {
    type: 'turn',
    mate_id: 'c_1',
    turn: 'm_1',
    started_at: 1,
    entries: [{ kind: 'tool', text: 'Bash ls', at: 11, id: 'toolu_1', status: 'running' }],
    updates: [{ id: 'toolu_1', status: 'done', exit_code: 0 }],
  })
  expect(next.entries.map((e) => [e.at, e.status])).toEqual([
    [2, 'done'],
    [3, 'running'],
    [11, 'done'],
  ])
  expect(next.entries[0]).toBe(running.entries[0])
})

test("a turn keeps its marks until an event brings them, the new turn's first included", () => {
  const ev = (turn: string, marks?: TurnView['marks']) => ({ type: 'turn' as const, mate_id: 'c_1', turn, started_at: 1, ...(marks && { marks }) })
  const [fresh] = mergeTurn([], ev('m_2', { sent_at: 1, delivered_at: 2 }))
  expect(fresh.marks).toEqual({ sent_at: 1, delivered_at: 2 })
  const [quiet] = mergeTurn([fresh], ev('m_2'))
  expect(quiet.marks).toEqual({ sent_at: 1, delivered_at: 2 })
  const [replied] = mergeTurn([quiet], ev('m_2', { sent_at: 1, delivered_at: 2, first_output_at: 4, replied_at: 9 }))
  expect(replied.marks).toEqual({ sent_at: 1, delivered_at: 2, first_output_at: 4, replied_at: 9 })
})

test('a step that started as its tool name takes its line and command from an update, and stays running', () => {
  const early: TurnView = { turn: 'm_1', started_at: 1, entries: [{ kind: 'tool', text: 'Bash', at: 2, id: 'toolu_9', status: 'running' }] }
  const [next] = mergeTurn([early], {
    type: 'turn',
    mate_id: 'c_1',
    turn: 'm_1',
    started_at: 1,
    updates: [{ id: 'toolu_9', text: 'Bash ls -la', input: 'ls -la' }],
  })
  expect(next.entries).toHaveLength(1)
  expect(next.entries[0]).toMatchObject({ text: 'Bash ls -la', input: 'ls -la', status: 'running' })
})
