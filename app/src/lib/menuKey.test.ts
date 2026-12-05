import { describe, expect, test } from 'bun:test'
import { Window } from 'happy-dom'
import { matches } from './keys.ts'
import { parseAccelerator, replayAccelerator } from './menuKey.ts'

describe('menu bar shortcuts', () => {
  test('an accelerator becomes the key press the window handles', () => {
    expect(matches(parseAccelerator('CmdOrCtrl+W') as KeyboardEvent, 'box-hide')).toBe(true)
    expect(matches(parseAccelerator('CmdOrCtrl+Shift+W') as KeyboardEvent, 'box-archive')).toBe(true)
    expect(matches(parseAccelerator('CmdOrCtrl+Shift+E') as KeyboardEvent, 'box-expand')).toBe(true)
    expect(matches(parseAccelerator('Alt+CmdOrCtrl+M') as KeyboardEvent, 'minimize-all')).toBe(true)
    expect(matches(parseAccelerator('CmdOrCtrl+K') as KeyboardEvent, 'palette')).toBe(true)
    expect(matches(parseAccelerator('CmdOrCtrl+0') as KeyboardEvent, 'inbox')).toBe(true)
    expect(matches(parseAccelerator('CmdOrCtrl+`') as KeyboardEvent, 'cycle')).toBe(true)
    expect(matches(parseAccelerator('CmdOrCtrl+T') as KeyboardEvent, 'box-terminal')).toBe(true)
  })

  test('an unknown accelerator is refused', () => {
    expect(parseAccelerator('CmdOrCtrl+F13')).toBeNull()
    expect(parseAccelerator('Hyper+W')).toBeNull()
  })

  test('the replayed key reaches window listeners from the focused element', () => {
    const win = new Window()
    const doc = win.document as unknown as Document
    const input = doc.createElement('input')
    doc.body.appendChild(input)
    input.focus()
    const seen: string[] = []
    ;(win as unknown as globalThis.Window).addEventListener('keydown', (e) => seen.push(`${e.metaKey ? '⌘' : ''}${e.code}`), true)
    expect(replayAccelerator('CmdOrCtrl+W', doc)).toBe(true)
    expect(seen).toEqual(['⌘KeyW'])
  })
})
