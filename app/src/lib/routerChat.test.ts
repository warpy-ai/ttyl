import { expect, test } from 'bun:test'
import { mergeLine, routerRows, watching, type RouterChatLine } from './routerChat.ts'

const line = (id: string, at: number, x: Partial<RouterChatLine> = {}): RouterChatLine => ({ id, role: 'router', text: id, tasks: [], created_at: at, ...x })

test('mergeLine replaces a known id in place and puts a new one by time', () => {
  const l = [line('a', 1), line('b', 3)]
  expect(mergeLine(l, line('b', 3, { state: 'running' })).map((x) => [x.id, x.state])).toEqual([
    ['a', undefined],
    ['b', 'running'],
  ])
  expect(mergeLine(l, line('c', 2)).map((x) => x.id)).toEqual(['a', 'c', 'b'])
  expect(mergeLine(l, line('d', 9)).map((x) => x.id)).toEqual(['a', 'b', 'd'])
})

test('routerRows: one answer’s tasks make one card; a finished run leaves it for its note', () => {
  const rows = routerRows([
    line('o', 1, { role: 'owner' }),
    line('r', 2),
    line('t1', 2, { kind: 'task', run: 'r1', state: 'running' }),
    line('t2', 2, { kind: 'task', run: 'r2', state: 'ready' }),
    line('t3', 5, { kind: 'task', run: 'r3', state: 'ready' }),
    line('s1', 6, { kind: 'status', run: 'r1', state: 'done' }),
    line('h', 7, { kind: 'handoff', run: 'r2', from_label: 'eng', to_label: 'review' }),
    line('ans', 8, { kind: 'answer', from_label: 'review' }),
  ])
  expect(rows.map((r) => (r.kind === 'delegation' ? `delegation:${r.lines.map((l) => l.id).join(',')}` : `${r.kind}:${r.line.id}`))).toEqual([
    'words:o',
    'words:r',
    'delegation:t2',
    'delegation:t3',
    'note:s1',
    'note:h',
    'answer:ans',
  ])
})

test('watching counts the runs not yet ended', () => {
  expect(
    watching([
      line('t1', 1, { kind: 'task', run: 'r1', state: 'running' }),
      line('t2', 1, { kind: 'task', run: 'r2', state: 'done' }),
      line('t3', 1, { kind: 'task', run: 'r3', state: 'ready' }),
      line('s3', 2, { kind: 'status', run: 'r3', state: 'failed' }),
    ]),
  ).toBe(1)
})
