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
