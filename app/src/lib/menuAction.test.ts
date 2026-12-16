import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import type { Bridge } from './bridge.ts'
import { menuAction, MENU_ACCELERATORS, type MenuDeps } from './menuAction.ts'

function setup(box: string | null = 'm1') {
  const calls: string[] = []
  const rec = (name: string) => (...a: unknown[]) => void calls.push([name, ...a].join(' '))
  const bridge = new Proxy({}, { get: (_, name: string) => rec(name) }) as unknown as Bridge
  const deps: MenuDeps = { bridge, current: () => box, router: () => void calls.push('router') }
  return { calls, deps }
}

const RUNS: Record<string, string> = {
  'CmdOrCtrl+K': 'palette',
  'CmdOrCtrl+0': 'router',
  'CmdOrCtrl+B': 'toggleInboxColumn',
  'CmdOrCtrl+Shift+S': 'askSessions m1',
  'CmdOrCtrl+Shift+E': 'toggleExpand m1',
  'CmdOrCtrl+Shift+F': 'toggleFocus m1',
  'Alt+CmdOrCtrl+M': 'minimizeAll',
  'Alt+CmdOrCtrl+A': 'arrangeBoxes',
  'CmdOrCtrl+`': 'cycleBoxes',
  'CmdOrCtrl+W': 'hideBox m1',
  'CmdOrCtrl+T': 'askView m1 new-terminal',
}

describe('menu bar items run by id, not through a replayed key', () => {
  for (const [accel, call] of Object.entries(RUNS)) {
    test(`${accel} → ${call}`, () => {
      const { calls, deps } = setup()
      expect(menuAction(accel, deps)).toBe(true)
      expect(calls).toEqual([call])
    })
  }

  test('a box action with no box open does nothing', () => {
    for (const accel of ['CmdOrCtrl+Shift+E', 'CmdOrCtrl+Shift+F', 'CmdOrCtrl+Shift+S', 'CmdOrCtrl+W', 'CmdOrCtrl+T']) {
      const { calls, deps } = setup(null)
      menuAction(accel, deps)
      expect(calls).toEqual([])
    }
  })

  test('every accelerator in the native menu has an action (Mod+Shift+W stays with the box)', () => {
    const rs = readFileSync(new URL('../../src-tauri/src/menus.rs', import.meta.url), 'utf8')
    const accels = [...rs.matchAll(/key\(app, tr\("[^"]+"\), "([^"]+)"\)/g)].map((m) => m[1]!)
    expect(accels.length).toBeGreaterThan(8)
    for (const a of accels) expect(MENU_ACCELERATORS.concat('CmdOrCtrl+Shift+W')).toContain(a)
    expect(MENU_ACCELERATORS).toContain('Alt+CmdOrCtrl+A')
  })
})
