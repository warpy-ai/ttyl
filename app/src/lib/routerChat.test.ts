import { expect, test } from 'bun:test'
import { authored, mergeLine, pendingLine, refArtifacts, routerRows, watching, withPending, type RouterChatLine } from './routerChat.ts'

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

test('withPending drops the pending copy once ttyld streamed the same owner line', () => {
  const p = pendingLine('ship it', 10_000)
  expect(withPending([line('a', 1)], p).map((l) => l.id)).toEqual(['a', p.id])
  // ttyld stamps it a little before or after the app did.
  expect(withPending([line('a', 1), line('o', 9_000, { role: 'owner', text: 'ship it' })], p).map((l) => l.id)).toEqual(['a', 'o'])
  // The same words said long ago, or by the router, are not this line.
  expect(withPending([line('old', 1_000, { role: 'owner', text: 'ship it' })], p).map((l) => l.id)).toEqual(['old', p.id])
  expect(withPending([line('r', 10_000, { text: 'ship it' })], p).map((l) => l.id)).toEqual(['r', p.id])
})

test('a stuck or proposal note does not finish its run', () => {
  const lines = [
    line('t1', 1, { kind: 'task', run: 'r1', state: 'running' }),
    line('n1', 2, { kind: 'status', run: 'r1', state: 'stuck' }),
    line('n2', 3, { kind: 'status', run: 'r1', state: 'proposal' }),
  ]
  expect(watching(lines)).toBe(1)
  expect(routerRows(lines).map((r) => (r.kind === 'delegation' ? 'delegation' : `${r.kind}:${r.line.id}`))).toEqual(['delegation', 'note:n1', 'note:n2'])
  expect(watching([...lines, line('s', 4, { kind: 'status', run: 'r1', state: 'done' })])).toBe(0)
})

test('routerRows: bounds and steer lines are rows of their own (docs/CREW-STEERING.md)', () => {
  const rows = routerRows([line('b', 1, { kind: 'bounds', state: 'proposed', options: ['Set bounds', 'Not now'] }), line('s', 2, { kind: 'steer', state: 'done' })])
  expect(rows.map((r) => (r.kind === 'delegation' ? r.id : `${r.kind}:${r.line.id}`))).toEqual(['bounds:b', 'steer:s'])
})

test('routerRows: a mate’s progress is its own row and its words outlive the run’s finish', () => {
  const run = 'r1'
  const mate = { role: 'mate', run, run_tag: '#1041', mate_id: 'c_eng', from_label: '#4 eng' } as const
  const rows = routerRows([
    line('t1', 1, { kind: 'task', run, state: 'running', mate_id: 'c_eng' }),
    line('p1', 2, { ...mate, kind: 'status', state: 'progress', text: 'Working: checking the spec' }),
    line('m1', 3, { ...mate, text: 'I reviewed the spec.' }),
    line('s1', 4, { kind: 'status', run, state: 'done', text: 'Inspect it: criteria accepted' }),
  ])
  expect(rows.map((r) => (r.kind === 'delegation' ? `delegation:${r.id}` : `${r.kind}:${r.line.id}`))).toEqual([
    'progress:p1',
    'words:m1',
    'note:s1',
  ])
  // The run is closed, so nothing is still being watched, yet its conversation stays.
  expect(watching([line('t1', 1, { kind: 'task', run, state: 'running' }), line('s1', 4, { kind: 'status', run, state: 'done' })])).toBe(0)
})

test('refArtifacts keeps each published version, even when two share a title', () => {
  const published = (version: number) => ({ kind: 'artifact', id: 'a_ev', title: 'Criteria evidence', version, source: 'evidence.md' }) as const
  expect(refArtifacts({ from_label: '#4 eng', refs: [published(1), published(2)] })).toEqual([
    { id: 'a_ev', title: 'Criteria evidence', name: 'evidence.md', version: 1, publisher: '#4 eng' },
    { id: 'a_ev', title: 'Criteria evidence', name: 'evidence.md', version: 2, publisher: '#4 eng' },
  ])
  // An older ttyld sends a ref with no version: there is no version to open.
  expect(refArtifacts({ refs: [{ kind: 'artifact', id: 'a_ev', title: 'Criteria evidence' }, { kind: 'mate', id: 'c_eng', name: 'eng' }] })).toEqual([])
})

test('authored tells a mate’s line from the owner’s and the Captain’s', () => {
  expect([{ role: 'mate' }, { role: 'owner' }, { role: 'router' }].map(authored)).toEqual([true, false, false])
})
