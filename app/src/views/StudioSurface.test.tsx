import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { act, createElement } from 'react'
import type { Root } from 'react-dom/client'
import { createRoot, isolate } from '../lib/testing.ts'
import type { Bridge } from '../lib/bridge.ts'
import { demoRead, demoStudio } from '../lib/demo-files.ts'
import { panelStore } from '../lib/panel.ts'
import { commandLine, studioStore, useStudioOpens } from '../lib/studio.ts'
import type { StreamEvent } from '../lib/types.ts'
import { SETUP, StudioSurface } from './StudioSurface.tsx'

// Studio against the demo's folders: c_demo1 has a game in web, c_demo2 has none.

beforeAll(() => {
  GlobalRegistrator.register()
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})
afterAll(() => GlobalRegistrator.unregister())
isolate()

let root: Root
let host: HTMLDivElement
let calls: string[]
let ran: [string, string][]
let sent: string[]
let emit: (ev: StreamEvent) => void
let bridge: Bridge

const api = async (_method: string, path: string) => {
  calls.push(path)
  const [route, query] = path.split('?')
  const [, , , scope, what] = route!.split('/')
  return what === 'studio' ? demoStudio(scope!) : demoRead(scope!, new URLSearchParams(query).get('path')!)
}

function Window({ scope }: { scope: string }) {
  useStudioOpens(bridge)
  return createElement(StudioSurface, {
    bridge,
    scope,
    visible: true,
    to: { name: 'Eng', send: async (text) => void sent.push(text) },
    onRun: (command, title) => void ran.push([command, title]),
  })
}
const mount = (scope: string) => act(async () => root.render(createElement(Window, { scope })))
const row = (name: string) => [...host.querySelectorAll<HTMLElement>('.fsurf-row')].find((r) => r.textContent === name)!
const on = () => host.querySelector('.fsurf-row.on')?.textContent
const viewer = () => host.querySelector('.fsurf-body')?.getAttribute('data-viewer')
const note = () => host.querySelector('.studio-note')?.textContent?.trim()
const key = (k: string) => act(async () => void document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })))

describe('the Studio surface', () => {
  beforeEach(() => {
    localStorage.clear()
    calls = []
    ran = []
    sent = []
    bridge = { api, revealTreeFile: async () => {}, fileDiagram: async (s: string) => s, onEvent: (cb: typeof emit) => ((emit = cb), () => {}) } as unknown as Bridge
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })

  test('lists the game under its headings and shows the first thing with its note', async () => {
    await mount('c_demo1')
    expect([...host.querySelectorAll('.studio-game, .fsurf-root-label')].map((x) => x.textContent)).toEqual(['Pixel Duel', 'Art', 'Docs', 'Commands'])
    expect(on()).toBe('Ember')
    expect(viewer()).toBe('image')
    expect(note()).toBe('Fast. Many small hits.')
  })

  test('J and K walk the list, and an item shows as you reach it', async () => {
    await mount('c_demo1')
    row('Ember').focus()
    await key('j')
    expect(on()).toBe('Design')
    expect(viewer()).toBe('markdown')
    expect(note()).toBeUndefined()
    await key('k')
    expect(on()).toBe('Ember')
  })

  test('a command runs in the game’s folder only when it is clicked', async () => {
    await mount('c_demo1')
    row('Ember').focus()
    for (const _ of [1, 2, 3]) await key('j')
    expect(document.activeElement?.textContent).toBe('Test the fighters')
    expect(ran).toEqual([])
    await act(async () => row('Test the fighters').click())
    expect(ran).toEqual([["cd '/Users/you/code/web' && sh check.sh", 'Test the fighters']])
    expect(commandLine({ abs: "/a/it's" }, { run: 'x' })).toBe("cd '/a/it'\\''s' && x")
  })

  test('what a mate opens shows with its words, and the same file is read again', async () => {
    await mount('c_demo1')
    const open = (text: string) => act(async () => emit({ type: 'studio_open', mate_id: 'c_demo1', path: 'web/README.md', note: text }))
    await open('New rules')
    expect(on()).toBe('Design')
    expect(note()).toBe('Eng New rules')
    expect(panelStore(bridge, 'c_demo1').get()).toMatchObject({ open: true, active: 'surface:studio' })
    const reads = () => calls.filter((c) => c.includes('README')).length
    const before = reads()
    await open('Newer rules')
    expect(reads()).toBe(before + 1)
    // Your own pick drops its words.
    await act(async () => row('Ember').click())
    expect(note()).toBe('Fast. Many small hits.')
  })

  test('a mate never takes the panel from the owner, who used it this turn', async () => {
    await mount('c_demo1')
    const store = panelStore(bridge, 'c_demo1')
    store.act((s) => ({ ...s, open: true, tabs: ['x'], active: 'x' }))
    await act(async () => emit({ type: 'studio_open', mate_id: 'c_demo1', path: 'web/README.md' }))
    expect(store.get().active).toBe('x')
    expect(store.get().tabs).toHaveLength(2)
  })

  test('with no game, one button asks the mate to set it up', async () => {
    await mount('c_demo2')
    const button = host.querySelector<HTMLButtonElement>('.studio-none button')!
    expect(button.textContent).toBe('Ask Eng to set it up')
    await act(async () => button.click())
    expect(sent).toEqual([SETUP])
    expect(button.disabled).toBe(true)
  })

  test('the last thing looked at is there after a restart', async () => {
    await mount('c_demo1')
    await act(async () => row('Design').click())
    expect(studioStore({}, 'c_demo1').get().path).toBe('web/README.md')
  })
})
