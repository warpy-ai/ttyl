import { expect, test } from 'bun:test'
import { boxShortcut, routeShortcut } from './shortcuts.ts'

const key = (code: string, mods: { shift?: boolean; alt?: boolean; meta?: boolean; ctrl?: boolean } = {}) => ({
  code,
  metaKey: mods.meta ?? true,
  shiftKey: mods.shift ?? false,
  altKey: mods.alt ?? false,
  ctrlKey: mods.ctrl ?? false,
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

test('⌘Z undoes the last route and ⌘R reassigns it', () => {
  expect(routeShortcut(key('KeyZ'))).toBe('undo')
  expect(routeShortcut(key('KeyR'))).toBe('reassign')
  // ⌘⇧Z redoes typing; the rest aren't route keys.
  expect(routeShortcut(key('KeyZ', { shift: true }))).toBeNull()
  expect(routeShortcut(key('KeyR', { alt: true }))).toBeNull()
  expect(routeShortcut(key('KeyR', { ctrl: true }))).toBeNull()
  expect(routeShortcut(key('KeyZ', { meta: false }))).toBeNull()
  expect(routeShortcut(key('KeyS'))).toBeNull()
})
