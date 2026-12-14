// Type-to-focus (#684): a printable key pressed while no field has the
// caret goes to the focused box's line, character and all. Shortcuts
// with a modifier, Space, keys a control already took and keys inside a
// field, a menu or a terminal are left alone.

import { pageModifiers } from './keys.ts'

/** The character a stray key would type into the focused box's line, or null. */
export function strayChar(e: Parameters<typeof pageModifiers>[0] & Pick<KeyboardEvent, 'key' | 'isComposing' | 'defaultPrevented' | 'target'>): string | null {
  // Alt, Control or the Mod key down: a shortcut, not typing (Shift alone types capitals).
  if (e.defaultPrevented || e.isComposing || pageModifiers(e) & 7) return null
  // One character (a letter, a digit, punctuation, an emoji's surrogate pair); not Enter, Tab or an arrow.
  if ([...e.key].length !== 1 || e.key === ' ') return null
  const at = e.target as Partial<Element> | null
  if (at?.closest?.('input, textarea, select, [contenteditable="true"], .xterm, [role="menu"], [role="listbox"], [role="dialog"], iframe')) return null
  return e.key
}

/** What the window sends a box's line: `detail` is the mate's id and the character. */
export const TYPE_EVENT = 'ttyl:type'
export type TypeDetail = { id: string; text: string }
