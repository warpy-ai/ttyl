import { describe, expect, test } from 'bun:test'
import { addNote, compose, draftKey, forTargets, pruneDrafts, stash, stashLabel, switchDraft, type Draft, type Note } from './drafts.ts'
import type { MateView } from './types.ts'

const mate = (id: string, number: number, name: string | null = id): MateView =>
  ({ id, number, name, profile: 'default', slot: 0, status: 'waiting', status_note: null, unread: 0, window: null, created_at: 0 }) as MateView

const d = (text: string): Draft => ({ text, attached: [] })

describe('draftKey', () => {
  test('one key per target', () => {
    expect(draftKey([])).toBe('new')
    expect(draftKey([{ kind: 'all' }])).toBe('all')
    expect(draftKey([{ kind: 'mate', id: 'a' }])).toBe('mate:a')
    expect(draftKey([{ kind: 'mate', id: 'b' }, { kind: 'mate', id: 'a' }])).toBe('many:a,b')
  })
})

describe('switchDraft', () => {
  test("a mate's draft stays with it and comes back", () => {
    let s = switchDraft(new Map(), 'mate:a', 'mate:b', d('for pam'))
    expect(s.next.text).toBe('')
    expect(s.drafts.get('mate:a')?.text).toBe('for pam')
    s = switchDraft(s.drafts, 'mate:b', 'mate:a', d('for eng'))
    expect(s.next.text).toBe('for pam')
    expect(s.drafts.get('mate:b')?.text).toBe('for eng')
    expect(s.drafts.has('mate:a')).toBe(false)
  })

  test('text typed with nobody picked comes along to the first mate', () => {
    const s = switchDraft(new Map(), 'new', 'mate:a', d('hello'))
    expect(s.next.text).toBe('hello')
    expect(s.drafts.size).toBe(0)
  })

  test('or carry is off: it stays with nobody picked', () => {
    const s = switchDraft(new Map(), 'new', 'mate:a', d('hello'), false)
    expect(s.next.text).toBe('')
    expect(s.drafts.get('new')?.text).toBe('hello')
  })

  test("unless that mate has its own draft, which wins and keeps yours", () => {
    const s = switchDraft(new Map([['mate:a', d('old')]]), 'new', 'mate:a', d('hello'))
    expect(s.next.text).toBe('old')
    expect(s.drafts.get('new')?.text).toBe('hello')
  })

  test('an empty field leaves nothing behind', () => {
    const s = switchDraft(new Map([['mate:a', d('stale')]]), 'mate:a', 'new', d('  '))
    expect(s.drafts.size).toBe(0)
  })
})

test('drafts for closed mates are dropped', () => {
  const kept = pruneDrafts(new Map([['mate:a', d('x')], ['mate:gone', d('y')], ['new', d('z')], ['many:a,gone', d('w')]]), [mate('a', 1)])
  expect([...kept.keys()]).toEqual(['mate:a', 'new'])
})

describe('stash', () => {
  test('newest first, nothing for an empty field', () => {
    let list = stash([], d('first'), 1)
    list = stash(list, d(''), 2)
    list = stash(list, d('second'), 3)
    expect(list.map((s) => s.text)).toEqual(['second', 'first'])
  })

  test('labels', () => {
    expect(stashLabel({ id: '1', at: 0, text: 'fix the\nbuild', attached: [] })).toBe('fix the')
    expect(stashLabel({ id: '1', at: 0, text: '', attached: [{ name: 'a.png', path: '/a.png', kind: 'image', size: 1 }] })).toBe('1 file')
  })
})

describe('notes', () => {
  test('no empty or repeated notes', () => {
    let list = addNote([], { mateId: 'a', quote: 'use a cache', note: 'no' })
    list = addNote(list, { mateId: 'a', quote: 'use a cache', note: 'no' })
    list = addNote(list, { mateId: 'a', quote: '   ', note: 'x' })
    expect(list.length).toBe(1)
  })

  test('only the addressed mates get theirs', () => {
    const notes = [{ id: '1', mateId: 'a' }, { id: '2', mateId: 'b' }]
    expect(forTargets(notes, ['a'], false).map((n) => n.id)).toEqual(['1'])
    expect(forTargets(notes, [], true).length).toBe(2)
  })
})

describe('compose', () => {
  const n = (quote: string, note: string): Note => ({ id: quote, mateId: 'a', quote, note })

  test('notes first, then the text, then context', () => {
    const out = compose('ship it after', [n('use a cache\nfor now', "I don't agree"), n('retry 3 times', '')], [mate('b', 3, 'eng')])
    expect(out).toBe(
      [
        '1. On this part of your reply:\n> use a cache\n> for now\nI don\'t agree',
        '2. On this part of your reply:\n> retry 3 times\n(quoted for context)',
        'ship it after',
        'Context: #3 eng. Read that box with read_box ("3") before you answer.',
      ].join('\n\n'),
    )
  })

  test('plain text is unchanged', () => {
    expect(compose(' hi ', [], [])).toBe('hi')
  })

  test("a mate isn't pointed at its own box", () => {
    expect(compose('hi', [], [mate('a', 1)], ['a'])).toBe('hi')
  })
})
