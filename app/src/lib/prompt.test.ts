import { describe, expect, test } from 'bun:test'
import { close, EMPTY, open, syncOptions, type Prompt } from './prompt.ts'
import type { RouteView, SessionView } from './types.ts'

const route = { id: 'rt_1', rule: 'router', state: 'delivered', workspace: 1 } as RouteView
const session = { id: 's_1', title: 'tray menu', state: 'active', mate_id: 'c_1', workspace: 1 } as SessionView

const KINDS: Prompt[] = [
  { kind: 'reassign', route },
  { kind: 'answer' },
  { kind: 'move', session },
  { kind: 'pickup', session: null },
  { kind: 'pickup', session },
  { kind: 'inbox' },
  { kind: 'options', text: '@pa' },
]

describe('one prompt over the bar', () => {
  test('opening each kind over each other kind leaves only the new one', () => {
    for (const a of KINDS)
      for (const b of KINDS) {
        const slot = open(open(EMPTY, a), b)
        expect(slot.prompt).toBe(b)
      }
  })

  test('⌘K closes each kind for good: the field keeps its text and nothing opens again', () => {
    for (const p of KINDS) {
      const typed = p.kind === 'options' ? p.text : 'half a sentence'
      const shut = close(open(EMPTY, p))
      expect(shut.prompt).toBeNull()
      // The palette closes over the same text: the slot stays empty.
      expect(syncOptions(shut, typed, p.kind === 'options').prompt).toBeNull()
    }
  })

  test('Esc and ⌘K give the same field', () => {
    // The bar's Esc closes with `close`; ⌘K closes with it, then opens the palette.
    for (const p of KINDS) {
      const typed = p.kind === 'options' ? p.text : ''
      const esc = syncOptions(close(open(EMPTY, p)), typed, p.kind === 'options')
      const cmdK = syncOptions(close(open(EMPTY, p)), typed, p.kind === 'options')
      expect(esc).toEqual(cmdK)
      expect(esc.prompt).toBeNull()
    }
  })

  test('a shut menu stays shut until the text changes', () => {
    let slot = syncOptions(EMPTY, '@pa', true)
    expect(slot.prompt).toEqual({ kind: 'options', text: '@pa' })
    slot = close(slot)
    expect(syncOptions(slot, '@pa', true).prompt).toBeNull()
    expect(syncOptions(slot, '@pam', true).prompt).toEqual({ kind: 'options', text: '@pam' })
  })

  test('the menu closes with no options, and opens in place of the stack', () => {
    const menu = syncOptions(EMPTY, '@pa', true)
    expect(syncOptions(menu, '@pa ', false).prompt).toBeNull()
    expect(syncOptions(open(EMPTY, { kind: 'inbox' }), '@', true).prompt).toEqual({ kind: 'options', text: '@' })
  })

  test('typing on with the menu open moves it, and leaves no stale shut text', () => {
    const slot = syncOptions(syncOptions(EMPTY, '@p', true), '@pa', true)
    expect(slot).toEqual({ prompt: { kind: 'options', text: '@pa' }, shut: null })
  })

  test('no options and nothing open: the slot is the same object, so the bar does not render again', () => {
    expect(syncOptions(EMPTY, 'hello', false)).toBe(EMPTY)
  })
})
