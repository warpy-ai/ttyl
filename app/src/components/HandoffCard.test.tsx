import { expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import type { Bridge } from '../lib/bridge.ts'
import type { MateView } from '../lib/types.ts'
import { HandoffCard, MateCard, cardSplit, cardTitle, fromNumber, parseHandoff } from './HandoffCard.tsx'

test('parses who, stage and task from a handoff line', () => {
  expect(parseHandoff('Handed to #3 agents-runtime')).toEqual({ number: 3, stage: undefined, task: undefined })
  expect(parseHandoff('Handed to #2 eng (review)')).toEqual({ number: 2, stage: 'review', task: undefined })
  expect(parseHandoff('Handed to #2 eng: Soft delete\nmore')?.task).toBe('Soft delete\nmore')
  expect(parseHandoff('Asked for a merge')).toBeNull()
})

test('draws the mate, a ring and two lines; an unknown line stays plain', () => {
  const bridge = { openBox: () => {} } as unknown as Bridge
  const mate = { id: 'm3', number: 3, name: 'agents-runtime', slot: 1, status: 'running' } as unknown as MateView
  const card = renderToStaticMarkup(<HandoffCard bridge={bridge} text="Handed to #3 agents-runtime (build): Soft delete" time="1:00 PM" mates={[mate]} />)
  expect(card).toContain('handoff-ring working')
  expect(card).toContain('Soft delete')
  expect(card).toContain('#3 agents-runtime')
  expect(renderToStaticMarkup(<HandoffCard bridge={bridge} text="Merge asked" time="" mates={[]} />)).toContain('plain')
})

test('an older card settles to done; the newest shows the status now', () => {
  const bridge = { openBox: () => {} } as unknown as Bridge
  const mate = { id: 'm3', number: 3, name: 'agents-runtime', slot: 1, status: 'running' } as unknown as MateView
  const old = renderToStaticMarkup(<HandoffCard bridge={bridge} text="Handed to #3 agents-runtime: Soft delete" time="" mates={[mate]} live={false} />)
  expect(old).toContain('handoff-ring done')
  expect(old).not.toContain('handoff-ring working')
})

test('a helper reply is a card from the sender; an unknown sender draws nothing', () => {
  const bridge = { openBox: () => {} } as unknown as Bridge
  const mate = { id: 'm10', number: 10, name: 'scout', slot: 2, status: 'idle' } as unknown as MateView
  expect(fromNumber('#10 scout')).toBe(10)
  expect(fromNumber('page')).toBeNull()
  expect(cardTitle('\n## **Done**: the fix\nmore')).toBe('Done: the fix')
  const html = renderToStaticMarkup(<MateCard bridge={bridge} from="#10 scout" text="Found it.\nDetails" time="" mates={[mate]} />)
  expect(html).toContain('Found it.')
  expect(html).toContain('From #10 scout')
  expect(html).toContain('handoff-ring done')
  expect(renderToStaticMarkup(<MateCard bridge={bridge} from="#9 gone" text="x" time="" mates={[mate]} />)).toBe('')
})

test('a long, linked or one-line message is not cut into a title', () => {
  const long = 'This is a long first sentence that goes well past sixty characters and would be cut off.'
  expect(cardSplit(long)).toBeNull()
  expect(cardSplit('See #82 for the repro')).toBeNull()
  expect(cardSplit('Read [the PR](https://x.y/1)')).toBeNull()
  expect(cardSplit('Done.\nMore text')).toEqual({ title: 'Done.', body: 'More text' })
  expect(cardSplit(`## ${long}\nbody`)?.body).toBe('body')
  const bridge = { openBox: () => {} } as unknown as Bridge
  const mate = { id: 'm10', number: 10, name: 'scout', slot: 2, status: 'idle' } as unknown as MateView
  const html = renderToStaticMarkup(<MateCard bridge={bridge} from="#10 scout" text={long} time="" mates={[mate]} />)
  expect(html).toContain('>#10 scout</span>')
  expect(html).not.toContain('long first')
})
