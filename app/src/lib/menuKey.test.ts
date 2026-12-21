import { afterEach, describe, expect, test } from 'bun:test'
import { Window } from 'happy-dom'
import { matches, platform, setPlatformForTests } from './keys.ts'
import { readFileSync } from 'node:fs'
import { MENU_KEY_EVENT, keyboardIn, parseAccelerator, replayAccelerator, runMenuAction, runMenuKey } from './menuKey.ts'

describe('menu bar shortcuts', () => {
  const desktop = platform
  afterEach(() => setPlatformForTests(desktop))

  test('an accelerator becomes the key press the window handles, on every platform', () => {
    for (const p of ['mac', 'linux', 'windows'] as const) {
      setPlatformForTests(p)
      expect(matches(parseAccelerator('CmdOrCtrl+W') as KeyboardEvent, 'box-hide')).toBe(true)
      expect(matches(parseAccelerator('CmdOrCtrl+Shift+W') as KeyboardEvent, 'box-archive')).toBe(true)
      expect(matches(parseAccelerator('CmdOrCtrl+Shift+E') as KeyboardEvent, 'box-expand')).toBe(true)
      expect(matches(parseAccelerator('Alt+CmdOrCtrl+M') as KeyboardEvent, 'minimize-all')).toBe(true)
      expect(matches(parseAccelerator('CmdOrCtrl+K') as KeyboardEvent, 'palette')).toBe(true)
      expect(matches(parseAccelerator('CmdOrCtrl+0') as KeyboardEvent, 'router')).toBe(true)
      expect(matches(parseAccelerator('CmdOrCtrl+`') as KeyboardEvent, 'cycle')).toBe(true)
      expect(matches(parseAccelerator('CmdOrCtrl+T') as KeyboardEvent, 'box-terminal')).toBe(true)
    }
  })

  test('an unknown accelerator is refused', () => {
    expect(parseAccelerator('CmdOrCtrl+F13')).toBeNull()
    expect(parseAccelerator('Hyper+W')).toBeNull()
  })

  test('the replayed key reaches window listeners from the focused element, held as the platform holds it', () => {
    for (const [p, held] of [['mac', '⌘KeyW'], ['linux', '⌃KeyW'], ['windows', '⌃KeyW']] as const) {
      setPlatformForTests(p)
      const win = new Window()
      const doc = win.document as unknown as Document
      const input = doc.createElement('input')
      doc.body.appendChild(input)
      input.focus()
      const seen: string[] = []
      ;(win as unknown as globalThis.Window).addEventListener('keydown', (e) => seen.push(`${e.metaKey ? '⌘' : ''}${e.ctrlKey ? '⌃' : ''}${e.code}`), true)
      expect(replayAccelerator('CmdOrCtrl+W', doc)).toBe(true)
      expect(seen).toEqual([held])
    }
  })
})

describe('menu bar items act on the current box', () => {
  const desktop = platform
  afterEach(() => setPlatformForTests(desktop))

  const calls = (box: string | null) => {
    const seen: string[] = []
    const rec = (name: string) => (...a: unknown[]) => (seen.push([name, ...a].join(' ')), Promise.resolve())
    const bridge = {
      toggleExpand: rec('expand'), toggleFocus: rec('focus'), hideBox: rec('hide'), askSessions: rec('sessions'), askArchive: rec('archive'),
      arrangeBoxes: rec('arrange'), minimizeAll: rec('minimize-all'), cycleBoxes: rec('cycle'), palette: rec('palette'),
    }
    return { seen, target: { bridge, box, toggleRouter: rec('router') } }
  }

  const items: [string, string][] = [
    ['CmdOrCtrl+Shift+E', 'expand c1'],
    ['CmdOrCtrl+Shift+F', 'focus c1'],
    ['CmdOrCtrl+Shift+S', 'sessions c1'],
    ['CmdOrCtrl+W', 'hide c1'],
    ['CmdOrCtrl+Shift+W', 'archive c1'],
    ['Alt+CmdOrCtrl+A', 'arrange'],
    ['Alt+CmdOrCtrl+M', 'minimize-all'],
    ['CmdOrCtrl+`', 'cycle'],
    ['CmdOrCtrl+K', 'palette true'],
    ['CmdOrCtrl+0', 'router'],
  ]
  for (const [accel, done] of items) {
    test(`${accel} runs "${done}", on every platform, without a key press`, () => {
      for (const p of ['mac', 'linux', 'windows'] as const) {
        setPlatformForTests(p)
        const { seen, target } = calls('c1')
        expect(runMenuAction(accel, target)).toBe(true)
        expect(seen).toEqual([done])
      }
    })
  }

  test('a box item with no current box does nothing, and says it took the key', () => {
    const { seen, target } = calls(null)
    expect(runMenuAction('CmdOrCtrl+Shift+E', target)).toBe(true)
    expect(runMenuAction('CmdOrCtrl+Shift+F', target)).toBe(true)
    expect(seen).toEqual([])
  })

  test('View › Expand acts on the router panel when the keyboard is in it, not on the addressed box (#915)', () => {
    const { seen, target } = calls('c1')
    const expandRouter = () => void seen.push('router-expand')
    expect(runMenuAction('CmdOrCtrl+Shift+E', { ...target, inRouter: true, toggleRouterExpand: expandRouter })).toBe(true)
    expect(seen).toEqual(['router-expand'])
    // Elsewhere it is the box's.
    expect(runMenuAction('CmdOrCtrl+Shift+E', { ...target, toggleRouterExpand: expandRouter })).toBe(true)
    expect(seen).toEqual(['router-expand', 'expand c1'])
  })

  test('with the keyboard inside the box, its box items are replayed so the box decides (terminal close, switcher toggle)', () => {
    for (const accel of ['CmdOrCtrl+Shift+W', 'CmdOrCtrl+Shift+S', 'CmdOrCtrl+Shift+E', 'CmdOrCtrl+Shift+F', 'CmdOrCtrl+W']) {
      const { seen, target } = calls('c1')
      expect(runMenuAction(accel, { ...target, inBox: true })).toBe(false)
      expect(seen).toEqual([])
    }
    const { seen, target } = calls('c1')
    expect(runMenuAction('Alt+CmdOrCtrl+A', { ...target, inBox: true })).toBe(true)
    expect(seen).toEqual(['arrange'])
  })

  test('keyboardIn finds the box that holds the focus', () => {
    const win = new Window()
    const doc = win.document as unknown as Document
    doc.body.innerHTML = '<div data-box="c1"><input id="a"></div><input id="b">'
    ;(doc.getElementById('a') as HTMLElement).focus()
    expect(keyboardIn('c1', doc)).toBe(true)
    expect(keyboardIn('c2', doc)).toBe(false)
    ;(doc.getElementById('b') as HTMLElement).focus()
    expect(keyboardIn('c1', doc)).toBe(false)
    expect(keyboardIn(null, doc)).toBe(false)
  })

  test('with the Project home showing, View › Command Palette is replayed so the home pulls the Captain (H3)', () => {
    const { seen, target } = calls('c1')
    expect(runMenuAction('CmdOrCtrl+K', { ...target, inHome: true })).toBe(false)
    // In a panel's line the line's own re-aim answers.
    expect(runMenuAction('CmdOrCtrl+K', { ...target, inLine: true })).toBe(false)
    expect(seen).toEqual([])
  })

  test('Inbox has no direct action and Router replays when no toggleRouter handler is given', () => {
    const { target } = calls('c1')
    expect(runMenuAction('CmdOrCtrl+B', target)).toBe(false)
    expect(runMenuAction('CmdOrCtrl+0', { bridge: target.bridge, box: target.box })).toBe(false)
  })

  test('the window hears the item first; unhandled, the key is replayed in the focused element', () => {
    const win = new Window()
    const doc = win.document as unknown as Document
    const g = win as unknown as globalThis.Window
    const keys: string[] = []
    g.addEventListener('keydown', (e) => keys.push(e.code), true)
    const heard: string[] = []
    g.addEventListener(MENU_KEY_EVENT, (e) => (heard.push((e as CustomEvent<string>).detail), e.preventDefault()))
    expect(runMenuKey('CmdOrCtrl+Shift+E', g)).toBe(true)
    expect(heard).toEqual(['CmdOrCtrl+Shift+E'])
    expect(keys).toEqual([])
    const bare = new Window()
    const bareKeys: string[] = []
    ;(bare as unknown as globalThis.Window).addEventListener('keydown', (e) => bareKeys.push(e.code), true)
    expect(runMenuKey('CmdOrCtrl+0', bare as unknown as globalThis.Window)).toBe(true)
    expect(bareKeys).toEqual(['Digit0'])
    expect(doc).toBeDefined()
  })

  test('every shortcut item in the menu bar is run directly or replayed as a key the window knows', () => {
    const src = readFileSync(new URL('../../src-tauri/src/menus.rs', import.meta.url), 'utf8')
    const accels = [...src.matchAll(/key\(app, [^,]+, "([^"]+)"\)/g)].map((m) => m[1]!)
    expect(accels.length).toBeGreaterThan(8)
    const replayed = new Set(['CmdOrCtrl+B', 'CmdOrCtrl+T'])
    for (const accel of accels) {
      const { seen, target } = calls('c1')
      const ran = runMenuAction(accel, target)
      expect(parseAccelerator(accel)).not.toBeNull()
      expect(ran || replayed.has(accel)).toBe(true)
      if (ran) expect(seen.length).toBe(1)
    }
  })
})
