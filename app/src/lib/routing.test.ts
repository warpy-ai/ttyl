import { describe, expect, test } from 'bun:test'
import { route, toRequest } from './routing.ts'
import type { ClippyView } from './types.ts'

function c(number: number, name: string | null): ClippyView {
  return {
    id: `c${number}`,
    number,
    name,
    profile: 'default',
    slot: number - 1,
    status: 'waiting',
    status_note: null,
    suggested_name: null,
    unread: 0,
    window: null,
    created_at: 0,
    status_since: 0,
  }
}

const open = [c(1, 'research'), c(2, 'code'), c(3, null), c(4, 'note')]

describe('mentions', () => {
  test('by number, name and several', () => {
    const r = route('@2 @research run the tests', open)
    expect(r.source).toBe('mention')
    expect(r.targets).toEqual([
      { kind: 'clippy', id: 'c2' },
      { kind: 'clippy', id: 'c1' },
    ])
    expect(r.text).toBe('run the tests')
  })

  test('@all', () => {
    expect(route('@all status?', open).targets).toEqual([{ kind: 'all' }])
  })

  test('@all with nobody open starts a new clippy', () => {
    const r = route('@all hello', [])
    expect(r.targets).toEqual([])
    expect(r.text).toBe('hello')
  })

  test('unknown name creates a named clippy', () => {
    const r = route('@invoices sort these', open)
    expect(r.targets).toEqual([{ kind: 'new', name: 'invoices' }])
    expect(toRequest(r).new_name).toBe('invoices')
  })

  test('mention beats sticky for this message', () => {
    const r = route('@code hi', open, [{ kind: 'clippy', id: 'c1' }])
    expect(r.targets).toEqual([{ kind: 'clippy', id: 'c2' }])
  })

  test('mentions are case-insensitive', () => {
    expect(route('@Research hi', open).targets).toEqual([{ kind: 'clippy', id: 'c1' }])
  })
})

describe('leading names', () => {
  test('comma or colon', () => {
    expect(route('research, find the latest Tauri release', open)).toMatchObject({
      targets: [{ kind: 'clippy', id: 'c1' }],
      text: 'find the latest Tauri release',
      source: 'leading',
    })
    expect(route('code: fix it', open).targets).toEqual([{ kind: 'clippy', id: 'c2' }])
  })

  test('several leading names', () => {
    expect(route('research, code: look', open).targets).toEqual([
      { kind: 'clippy', id: 'c1' },
      { kind: 'clippy', id: 'c2' },
    ])
  })

  test('ordinary sentences are left alone', () => {
    const r = route('Well, that went fine', open)
    expect(r.source).toBe('none')
    expect(r.text).toBe('Well, that went fine')
  })

  test('a name that is also a word routes, unless escaped', () => {
    expect(route('note, buy milk', open).targets).toEqual([{ kind: 'clippy', id: 'c4' }])
    const escaped = route('\\note, buy milk', open)
    expect(escaped.targets).toEqual([])
    expect(escaped.text).toBe('note, buy milk')
    expect(route(' note, buy milk', open).targets).toEqual([])
  })

  test('no comma is not a leading name when typing', () => {
    expect(route('research check my PRs', open).source).toBe('none')
  })
})

describe('voice', () => {
  const v = { voice: true }
  test('name without a comma, after hey', () => {
    expect(route('Hey research check my PRs', open, [], v)).toMatchObject({
      targets: [{ kind: 'clippy', id: 'c1' }],
      text: 'check my PRs',
    })
  })
  test('everyone means all', () => {
    expect(route('everyone, what are you doing', open, [], v).targets).toEqual([{ kind: 'all' }])
  })
  test('numbers as words', () => {
    expect(route('number three stop', open, [], v).targets).toEqual([{ kind: 'clippy', id: 'c3' }])
    expect(route('two run it', open, [], v).targets).toEqual([{ kind: 'clippy', id: 'c2' }])
  })
  test('number words do nothing when typed', () => {
    expect(route('two, run it', open).source).toBe('none')
  })
})

describe('sticky and none', () => {
  test('sticky target applies with no mention', () => {
    expect(route('and tomorrow?', open, [{ kind: 'clippy', id: 'c3' }])).toMatchObject({
      targets: [{ kind: 'clippy', id: 'c3' }],
      source: 'sticky',
    })
  })
  test('a closed sticky target is dropped', () => {
    expect(route('hi', open, [{ kind: 'clippy', id: 'gone' }]).targets).toEqual([])
  })
  test('nothing means a new clippy', () => {
    const r = route('sort my invoices', open)
    expect(r.targets).toEqual([])
    expect(toRequest(r)).toEqual({
      targets: { all: false, ids: [], names: [] },
      text: 'sort my invoices',
      new_name: null,
    })
  })
})
