import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'

// #766: Mod+0 acts on the workspace tab you are on and nothing else. Workspace 1
// has Crew on (?crew in the demo); workspace 2 has not.

let root: Root
const settle = (ms = 60) => act(async () => void (await new Promise((r) => setTimeout(r, ms))))
const $ = (sel: string) => document.querySelector(sel)
const mod0 = () => act(async () => void document.body.dispatchEvent(new KeyboardEvent('keydown', { key: '0', code: 'Digit0', metaKey: true, bubbles: true, cancelable: true })))

beforeAll(async () => {
  GlobalRegistrator.register({ url: 'http://localhost:5173/?crew' })
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  const { setPlatformForTests } = await import('../lib/keys.ts')
  setPlatformForTests('mac')
  const { createDemoBridge } = await import('../lib/demo.ts')
  const { Window } = await import('./Window.tsx')
  const shell = createDemoBridge()
  const el = document.createElement('div')
  document.body.appendChild(el)
  root = createRoot(el)
  await act(async () => root.render(createElement(Window, { shell, sheet: null })))
  await settle(400)
})

afterAll(async () => {
  await act(async () => root.unmount())
  GlobalRegistrator.unregister()
})

test('Mod+0 on a second workspace brings in nothing from the first', async () => {
  // Workspace 1: Crew is on, so Mod+0 opens its router panel.
  await mod0()
  await settle()
  expect($('.router-panel')).not.toBeNull()
  const tabs = [...document.querySelectorAll<HTMLElement>('.ws-row .tab-name')]
  expect(tabs.length).toBeGreaterThan(1)
  // Workspace 2: its own tab, Crew off. The first one's router panel is not here.
  await act(async () => void tabs[1]!.click())
  await settle()
  expect($('.router-panel')).toBeNull()
  await mod0()
  await settle()
  // The old inbox stack is gone; Mod+0 opens the stand-up dialog, and no router panel appears.
  expect($('.inbox')).toBeNull()
  expect($('.router-panel')).toBeNull()
  expect($('.window-standup')).not.toBeNull()
  expect($('.bar-wrap:not(.away)')).toBeNull()
  // Again closes it.
  await mod0()
  await settle()
  expect($('.window-standup')).toBeNull()
  // Back on the first tab its router panel is still there, untouched.
  await act(async () => void tabs[0]!.click())
  await settle()
  expect($('.router-panel')).not.toBeNull()
})

test('View › Router menu click follows the Mod+0 rule: caret outside the panel keeps it open, inside closes it', async () => {
  const { runMenuKey } = await import('../lib/menuKey.ts')
  // Router is open, the caret is outside .router-panel (a menu click moves no DOM focus): it stays open.
  ;(document.activeElement as HTMLElement | null)?.blur?.()
  expect($('.router-panel')).not.toBeNull()
  await act(async () => void runMenuKey('CmdOrCtrl+0'))
  await settle()
  expect($('.router-panel')).not.toBeNull()
  // With the caret in the panel, the same click closes it, as the key does.
  const field = $('.router-panel')!.querySelector<HTMLElement>('textarea, input, [tabindex]')
  expect(field).not.toBeNull()
  await act(async () => void field!.focus())
  await act(async () => void runMenuKey('CmdOrCtrl+0'))
  await settle()
  expect($('.router-panel')).toBeNull()
  // And it opens again.
  await act(async () => void runMenuKey('CmdOrCtrl+0'))
  await settle()
  expect($('.router-panel')).not.toBeNull()
})
