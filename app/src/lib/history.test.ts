import { expect, test } from 'bun:test'
import { promptHistory, remember, step } from './history.ts'
import type { MessageView } from './types.ts'

const msg = (id: string, role: MessageView['role'], text: string, extra: Partial<MessageView> = {}): MessageView => ({
  id,
  mate_id: 'c1',
  role,
  text,
  group: null,
  recipients: null,
  reply_to: null,
  file: null,
  created_at: 0,
  ...extra,
})

test('history is your own prompts, newest first, without repeats', () => {
  const h = promptHistory([
    msg('1', 'user', 'fix the build'),
    msg('2', 'mate', 'done'),
    msg('3', 'user', 'run the tests'),
    msg('4', 'user', 'run the tests'),
    msg('5', 'user', 'from pm', { from: '#1 pm' }),
    msg('6', 'user', 'daily summary', { routine: 'r1' }),
    msg('7', 'system', 'Stopped'),
    msg('8', 'user', 'Wrap up this session, “run the tests”: …', { wrap_up: true }),
    msg('9', 'user', 'Tidy the memory of workspace 2: …', {
      memory_pass: { id: 'mp_1', workspace: 2, mate_id: 'c1', state: 'running', created_at: 0 },
    }),
  ])
  expect(h).toEqual(['run the tests', 'fix the build'])
})

test('up walks back, down walks forward to an empty field', () => {
  const h = ['newest', 'older']
  const a = step(h, null, true)
  expect(a).toEqual({ index: 0, text: 'newest' })
  const b = step(h, a, true)
  expect(b).toEqual({ index: 1, text: 'older' })
  expect(step(h, b, true)).toBeNull()
  expect(step(h, b, false)).toEqual({ index: 0, text: 'newest' })
  expect(step(h, a, false)).toEqual({ index: -1, text: '' })
  expect(step(h, null, false)).toBeNull()
  expect(step([], null, true)).toBeNull()
})

test('the bar remembers what it sent, newest first', () => {
  expect(remember(remember(['a'], 'b'), 'b')).toEqual(['b', 'a'])
  expect(remember(['a'], '  ')).toEqual(['a'])
})
