import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, beforeAll, beforeEach, describe, expect, jest, test } from 'bun:test'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { Bridge, Shell } from '../lib/bridge.ts'
import { platform, pressOf, setPlatformForTests } from '../lib/keys.ts'
import { dropTabs, hidePanel, panelStore } from '../lib/panel.ts'
import { captainScope } from '../lib/scope.ts'
import * as stageModule from '../lib/stage.ts'

// The Captain's side panel in the whole window (#1089): the one a mate's box
// has, over the project.

describe("the Captain's panel", () => {
  let root: Root
  let bridge: Bridge
  let shell: Shell
  let stage: ReturnType<typeof stageModule.createStage>
  const was = platform
  const posts: [string, unknown][] = []
  const settle = (ms = 60) => act(async () => void jest.advanceTimersByTime(ms))
  const press = async (k: string, at: Element = document.body) => {
    await act(async () => void at.dispatchEvent(new KeyboardEvent('keydown', { ...pressOf(k), bubbles: true, cancelable: true })))
    await settle()
  }
  const click = async (el: Element) => (await act(async () => void (el as HTMLElement).click()), await settle())
  const captain = () => document.querySelector<HTMLElement>('.router-panel')!
  const field = () => captain().querySelector<HTMLTextAreaElement>('textarea')!
  const tabs = () => [...captain().querySelectorAll('.sub-tab')].map((t) => t.querySelector('.sub-name')!.textContent + (t.classList.contains('on') ? ' *' : ''))
  const row = (name: string) => [...captain().querySelectorAll<HTMLButtonElement>('.sub-row')].find((b) => b.querySelector('.sub-row-name')?.textContent === name)!
  const plus = async (name: string) => {
    if (!captain().querySelector('.sub-launch')) await click(captain().querySelector('.sub-plus > button')!)
    await click(row(name))
    await settle(200)
  }

  beforeAll(async () => {
    GlobalRegistrator.register({ url: 'http://localhost:5173/?crew&team' })
    setPlatformForTests('mac')
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    const animate = Element.prototype.animate
    Element.prototype.animate = function (...a: Parameters<typeof animate>) {
      const run = animate.apply(this, a)
      run.finished.catch(() => {})
      return run
    }
    const { createDemoBridge } = await import('../lib/demo.ts')
    const { Window } = await import('./Window.tsx')
    jest.useFakeTimers()
    shell = createDemoBridge()
    const api = shell.api.bind(shell)
    shell.api = ((method: string, path: string, body?: unknown) => {
      if (method === 'POST') posts.push([path, body])
      return api(method as 'POST', path, body)
    }) as Shell['api']
    const make = stageModule.createStage
    const spy = jest.spyOn(stageModule, 'createStage').mockImplementation((...a: Parameters<typeof make>) => {
      stage = make(...a)
      bridge = stage.bridge
      return stage
    })
    root = createRoot(document.body.appendChild(document.createElement('div')))
    await act(async () => root.render(createElement(Window, { shell, sheet: null })))
    spy.mockRestore()
    await settle(400)
    if (!captain()) await press('Mod+0')
  }, 30_000)

  beforeEach(async () => {
    await act(async () => panelStore(bridge, captainScope(1)).apply((s) => hidePanel(dropTabs(s, s.tabs))))
    await settle()
    await act(async () => field().focus())
  })

  afterAll(async () => {
    try {
      await act(async () => root?.unmount())
    } finally {
      setPlatformForTests(was)
      jest.useRealTimers()
      GlobalRegistrator.unregister()
    }
  })

  test('the same key opens it, with the mate’s surfaces and Crew', async () => {
    await press('Mod+Alt+B', field())
    const rows = [...captain().querySelectorAll<HTMLButtonElement>('.sub-launch .sub-row')].filter((r) => !r.disabled)
    expect(rows.map((r) => r.querySelector('.sub-row-name')!.textContent)).toEqual([
      'Browser', 'Terminal', 'Files', 'Studio', 'Issue or pull request', 'Linked items', 'Details', 'Artifacts', 'Crew', 'Journal',
    ])
    await press('Mod+Alt+B', field())
    expect(captain().querySelector('.sub-panel')).toBeNull()
  })

  test('tabs are kept while it is hidden, and closing the last one closes it', async () => {
    await click(captain().querySelector('.side-btn')!)
    await plus('Details')
    await plus('Crew')
    expect(tabs()).toEqual(['Details', 'Crew *'])
    expect(captain().querySelector('.sub-panel [role=tab]')).not.toBeNull()
    await press('Mod+Alt+B', field())
    await press('Mod+Alt+B', field())
    expect(tabs()).toEqual(['Details', 'Crew *'])
    await click(captain().querySelector('.sub-tab-x[aria-label="Close Crew"]')!)
    expect(tabs()).toEqual(['Details *'])
    await click(captain().querySelector('.sub-tab-x[aria-label="Close Details"]')!)
    expect(captain().querySelector('.sub-panel')).toBeNull()
  })

  test('Details names the project’s mates, and a row opens that mate’s box', async () => {
    await click(captain().querySelector('.side-btn')!)
    await plus('Details')
    const mates = [...captain().querySelectorAll<HTMLButtonElement>('button.router-details-mate')]
    expect(mates.length).toBeGreaterThan(1)
    await click(mates[0]!)
    expect(stage.get().open.size).toBe(1)
  })

  test('words sent from a pull request tab go to the Captain, not to a mate', async () => {
    const { pullTabId } = await import('../lib/pulls.ts')
    await act(async () => panelStore(bridge, captainScope(1)).act((s) => ({ ...s, open: true, tabs: [pullTabId('acme/web', 57)], active: pullTabId('acme/web', 57) })))
    await settle(400)
    const ask = [...captain().querySelectorAll<HTMLButtonElement>('.sub-panel button')].find((b) => /^(Ask|Give to) Captain/.test(b.textContent ?? ''))
    expect(ask).toBeDefined()
    posts.length = 0
    await click(ask!)
    await settle(100)
    expect(posts.map(([path]) => path)).toContain('/v1/workspaces/1/router/chat')
    expect(posts.map(([path]) => path)).not.toContain('/v1/messages')
  })

  // ---- pinned to its column, or a panel among the others ----------------------

  const tile = () => document.querySelector<HTMLElement>('.router-tile')!
  const px = (el: HTMLElement) => ({ x: parseFloat(el.style.left), w: parseFloat(el.style.width) })
  const boxes = () => [...document.querySelectorAll<HTMLElement>('.tile')].filter((el) => el.querySelector(':scope > .box.pane'))
  const pin = (label: string) => click(captain().querySelector(`.router-pin[aria-label="${label}"]`)!)
  const pinned = () => !stage.get().routerUnpinned.includes(1)
  /** Two mates' boxes beside the Captain, which is unpinned. */
  const among = async () => {
    await act(async () => {
      for (const id of stage.get().open.keys()) await bridge.hideBox(id)
      for (const m of mates()) await bridge.openBox(m, { focus: false })
      if (pinned()) bridge.toggleRouterPin()
      bridge.showRouter()
    })
    await settle(200)
    await act(async () => field().focus())
  }
  const mates = () => ['c_demo1', 'c_demo2']

  test('it starts pinned; unpinned it tiles with the boxes, leftmost, and keeps its side panel running', async () => {
    await act(async () => void mates().map((m) => bridge.openBox(m, { focus: false })))
    await settle(200)
    expect(pinned()).toBe(true)
    expect(document.querySelector('.router-split')).not.toBeNull()
    await click(captain().querySelector('.side-btn')!)
    await plus('Details')
    const before = captain()
    await pin('Unpin the Captain')
    expect(before.isConnected).toBe(true)
    expect(tabs()).toEqual(['Details *'])
    expect(document.querySelector('.router-split')).toBeNull()
    expect(Math.min(...boxes().map((b) => px(b).x))).toBeGreaterThanOrEqual(px(tile()).x)
    expect(JSON.parse(localStorage.getItem('ttyl.window.stage')!).routerUnpinned).toEqual([1])
    await pin('Pin the Captain')
    expect(before.isConnected).toBe(true)
    expect(pinned()).toBe(true)
    expect(document.querySelector('.router-split')).not.toBeNull()
  })

  test('unpinned, a drag by its header swaps it with the box it is dropped on', async () => {
    await among()
    const other = boxes().find((b) => px(b).x > px(tile()).x)!
    const [from, to] = [px(tile()).x, px(other).x]
    const mouse = (type: string, x: number, at: EventTarget) => act(async () => void at.dispatchEvent(new MouseEvent(type, { bubbles: true, clientX: x, clientY: 60, detail: 1 })))
    await mouse('mousedown', from + 20, captain().querySelector('.router-head')!)
    await mouse('mousemove', to + 40, window)
    expect(other.className).toContain('tile-drop')
    await mouse('mouseup', to + 40, window)
    await settle()
    expect([px(tile()).x, px(other).x]).toEqual([to, from])
  })

  test('unpinned, a box’s keys hide it, focus it and walk to it; Mod+0 brings it back', async () => {
    await among()
    await press('Mod+W', field())
    expect(captain()).toBeNull()
    expect(stage.get().open.size).toBe(2)
    await press('Mod+0')
    expect(captain()).not.toBeNull()
    await act(async () => field().focus())
    await press('Mod+Shift+F', field())
    expect(stage.get().focus).toBe(captainScope(1))
    expect(boxes()).toHaveLength(0)
    await press('Mod+Shift+F', field())
    expect(boxes()).toHaveLength(2)
    await press('Mod+`', field())
    expect(stage.get().focused).toBe('c_demo1')
    await press('Alt+Mod+M')
    expect([!!captain(), boxes().length]).toEqual([false, 0])
    await press('Alt+Mod+M')
    expect([!!captain(), boxes().length]).toEqual([true, 2])
  })

  test('Mod+W in its side panel closes the tab, not the Captain', async () => {
    await among()
    await click(captain().querySelector('.side-btn')!)
    await plus('Details')
    await plus('Crew')
    await press('Mod+W', captain().querySelector('.sub-tab.on')!)
    expect(tabs()).toEqual(['Details *'])
    expect(captain()).not.toBeNull()
  })

  test('the View menu’s Hide acts on it while it has the keyboard', async () => {
    const { runMenuKey } = await import('../lib/menuKey.ts')
    await among()
    await act(async () => void runMenuKey('CmdOrCtrl+W'))
    await settle()
    expect(captain()).toBeNull()
    expect(stage.get().open.size).toBe(2)
    await press('Mod+0')
  })

  // Last: the terminal it starts stays in the demo.
  test('a game’s command runs in a terminal tab that goes by its name', async () => {
    await click(captain().querySelector('.side-btn')!)
    await plus('Studio')
    expect(tabs()).toEqual(['Studio *'])
    const run = [...captain().querySelectorAll<HTMLElement>('.studio .fsurf-row')].find((r) => r.textContent === 'Test the fighters')!
    posts.length = 0
    await click(run)
    await settle(200)
    expect(posts).toEqual([['/v1/workspaces/1/terms', { kind: 'run', command: "cd '/Users/you/code/web' && sh check.sh", title: 'Test the fighters' }]])
    expect(tabs()).toEqual(['Studio', 'Test the fighters *'])
  })
})
