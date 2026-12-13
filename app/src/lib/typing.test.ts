import { describe, expect, test } from 'bun:test'
import { strayChar } from './typing.ts'

const key = (k: string, more: Partial<KeyboardEvent> = {}, target: unknown = null) =>
  strayChar({ key: k, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, isComposing: false, defaultPrevented: false, target: target as EventTarget, ...more })
const inside = (sel: string) => ({ closest: (q: string) => (q.split(', ').includes(sel) ? {} : null) })

describe('type-to-focus (#684)', () => {
  test('a printable key with no field focused is typed', () => {
    expect(key('h')).toBe('h')
    expect(key('?')).toBe('?')
    expect(key('7')).toBe('7')
    expect(key('😀')).toBe('😀')
  })

  test('modifier shortcuts, Space and named keys are not', () => {
    for (const m of ['metaKey', 'ctrlKey', 'altKey'] as const) expect(key('k', { [m]: true })).toBeNull()
    for (const k of [' ', 'Enter', 'Tab', 'Escape', 'ArrowUp', 'Backspace', 'F1']) expect(key(k)).toBeNull()
  })

  test('a key a control took, or an IME composition, is left alone', () => {
    expect(key('a', { defaultPrevented: true })).toBeNull()
    expect(key('a', { isComposing: true })).toBeNull()
  })

  test('a key inside a field, a menu or a terminal stays there', () => {
    for (const sel of ['input', 'textarea', '[contenteditable="true"]', '.xterm', '[role="menu"]', '[role="dialog"]']) expect(key('a', {}, inside(sel))).toBeNull()
    expect(key('a', {}, inside('button'))).toBe('a')
  })
})
