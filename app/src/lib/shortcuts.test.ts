import { expect, test } from 'bun:test'
import { boxShortcut } from './shortcuts.ts'

const key = (code: string, mods: { shift?: boolean; alt?: boolean; meta?: boolean } = {}) => ({
  code,
  metaKey: mods.meta ?? true,
  shiftKey: mods.shift ?? false,
  altKey: mods.alt ?? false,
})

test('box shortcuts from the input bar', () => {
  expect(boxShortcut(key('KeyJ'))).toBe('keyboard')
  expect(boxShortcut(key('KeyM'))).toBe('minimize')
  expect(boxShortcut(key('KeyW'))).toBe('minimize')
  expect(boxShortcut(key('KeyE', { shift: true }))).toBe('expand')
  expect(boxShortcut(key('KeyF', { shift: true }))).toBe('focus')
  expect(boxShortcut(key('KeyW', { shift: true }))).toBe('close')
  // ⌥⌘M (minimize every box) and plain letters are not box shortcuts.
  expect(boxShortcut(key('KeyM', { alt: true }))).toBeNull()
  expect(boxShortcut(key('KeyM', { meta: false }))).toBeNull()
  expect(boxShortcut(key('KeyN'))).toBeNull()
})
