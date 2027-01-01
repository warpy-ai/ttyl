import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, beforeAll, beforeEach, describe, expect, jest, test } from 'bun:test'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { Bridge, Shell } from '../lib/bridge.ts'
import { platform, pressOf, setPlatformForTests } from '../lib/keys.ts'
import { dropTabs, hidePanel, panelStore } from '../lib/panel.ts'
import * as stageModule from '../lib/stage.ts'

// A box's side panel in the whole window against the browser demo. The demo
// has a booted Simulator, here one the test can shut down; one mate has
// subagents in its box's strip.

const eventFor = (k: string) => new KeyboardEvent('keydown', { ...pressOf(k), bubbles: true, cancelable: true })

describe('the side panel', () => {
  let root: Root
  let shell: Shell
  let bridge: Bridge
  let open: () => string[]
  const settle = (ms = 40) => act(async () => void jest.advanceTimersByTime(ms))
  const press = async (k: string, at: Element = document.body) => (await act(async () => void at.dispatchEvent(eventFor(k))), await settle())
  const click = async (el: Element) => (await act(async () => void (el as HTMLElement).click()), await settle())
  /** Opens the boxes of the project's first mates, then focuses the one with subagents, or one without. */
  const focus = async (subagents: boolean) => {
    for (const k of ['Mod+1', 'Mod+2', 'Mod+3']) await press(k)
    await settle(200)
    const tile = [...document.querySelectorAll('.tile')].find((t) => !!t.querySelector('.sub-strip') === subagents)!
    await act(async () => void tile.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })))
    await settle(100)
  }
  let booted = true
  const was = platform
  /** The open side panel's tabs, the one in front starred. */
  const tabs = () => [...document.querySelectorAll('.sub-tabs .sub-tab')].map((t) => t.querySelector('.sub-name')!.textContent + (t.classList.contains('on') ? ' *' : ''))
  const tab = (name: string) => [...document.querySelectorAll<HTMLElement>('.sub-tab')].find((t) => t.querySelector('.sub-name')!.textContent === name)!
  const launcher = () => [...document.querySelectorAll<HTMLButtonElement>('.sub-launch .sub-row')]
  const row = (name: string) => [...document.querySelectorAll<HTMLButtonElement>('.sub-row')].find((b) => b.querySelector('.sub-row-name')?.textContent === name)!
  /** Opens a surface from the launcher, or from "+" once something is open. */
  const plus = async (name: string) => {
    if (!launcher().length) await click(document.querySelector('.sub-plus > button')!)
    await click(row(name))
    await settle(200)
  }
  const close = (name: string) => click(document.querySelector(`.sub-tab-x[aria-label="Close ${name}"]`)!)
  const ask = () => document.querySelector('.sub-ask')
  const answer = (yes: boolean) => click([...document.querySelectorAll('.sub-ask-row button')][yes ? 1 : 0]!)
  const pointer = (el: Element, type: string, init: PointerEventInit = {}) => act(async () => void el.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, button: 0, pointerId: 1, ...init })))

  beforeAll(async () => {
    GlobalRegistrator.register({ url: 'http://localhost:5173/' })
    // One platform, whichever file ran before; keys.test.ts presses these keys on both.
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
    const sim = shell.simulatorState
    shell.simulatorState = () => (booted ? sim() : Promise.resolve(null))
    const make = stageModule.createStage
    const spy = jest.spyOn(stageModule, 'createStage').mockImplementation((...a: Parameters<typeof make>) => {
      const stage = make(...a)
      bridge = stage.bridge
      open = () => [...stage.get().open.keys()]
      return stage
    })
    const el = document.createElement('div')
    document.body.appendChild(el)
    root = createRoot(el)
    await act(async () => root.render(createElement(Window, { shell, sheet: null })))
    spy.mockRestore()
    await settle(300)
  }, 30_000)

  /** Every panel closed and empty. */
  const empty = async () => {
    await act(async () => {
      for (const id of open()) panelStore(bridge, id).apply((s) => hidePanel(dropTabs(s, s.tabs)))
    })
    await settle()
  }
  beforeEach(async () => {
    localStorage.removeItem('ttyl.panel.ask-before-closing')
    await empty()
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

  test('the Simulator a mate drives has its tab waiting, and it closes like any other', async () => {
    await focus(false)
    expect(document.querySelector('.sub-split')).toBeNull()
    await press('Mod+]')
    expect(tabs()).toEqual(['Simulator *'])
    await close('Simulator')
    expect(document.querySelector('.sub-panel')).toBeNull()
  })

  test('with nothing open it lists what it can open, each with a letter; what has nothing behind it is greyed out', async () => {
    await focus(false)
    await empty()
    await press('Alt+Mod+B')
    expect(tabs()).toEqual([])
    // One place to open things: no "+" beside an empty strip.
    expect(document.querySelector('.sub-plus')).toBeNull()
    const keys = Object.fromEntries(launcher().map((b) => [b.querySelector('.sub-row-name')!.textContent, b.querySelector('kbd')!.textContent]))
    expect(keys).toMatchObject({ Browser: 'B', Terminal: 'T', Files: 'F', Details: 'I', Artifacts: 'A', Crew: 'C', Journal: 'J' })
    // No letter opens two things.
    expect(new Set(Object.values(keys)).size).toBe(launcher().length)
    expect([row('Browser').disabled, row('Terminal').disabled, row('Files').disabled, row('Diff').disabled]).toEqual([false, false, false, true])
    expect(row('Diff').textContent).toContain('Not available yet')
    // It took the keyboard, so a letter opens the tab.
    const held = () => (document.activeElement as HTMLElement).dataset.row
    expect(held()).toBe('browser')
    await press('↓', document.activeElement!)
    expect(held()).toBe('terminal')
    await press('I', document.activeElement!)
    expect(tabs()).toEqual(['Details *'])
    expect(document.querySelector('.side-details .det-facts')).not.toBeNull()
  })

  test('closing the panel keeps its tabs; opening it again comes back to the one you left', async () => {
    await focus(false)
    await press('Alt+Mod+B')
    await plus('Details')
    await plus('Browser')
    await click(tab('Details').querySelector('.sub-tab-pick')!)
    expect(tabs()).toEqual(['Details *', 'Browser'])
    await click(document.querySelector('.sub-close[aria-label="Close panel"]')!)
    expect(document.querySelector('.sub-panel')).toBeNull()
    await press('Alt+Mod+B')
    expect(tabs()).toEqual(['Details *', 'Browser'])
    await press('Alt+Mod+B')
    expect(document.querySelector('.sub-panel')).toBeNull()
  })

  test('closing the tab in front brings up the one that takes its place, and closing the last tab closes the panel', async () => {
    await focus(false)
    await press('Alt+Mod+B')
    for (const name of ['Details', 'Browser', 'Issue or pull request']) await plus(name)
    expect(document.querySelector('.pr-pick input')).not.toBeNull()
    await click(tab('Browser').querySelector('.sub-tab-pick')!)
    await close('Browser')
    expect(tabs()).toEqual(['Details', 'Issue or pull request *'])
    await close('Issue or pull request')
    expect(tabs()).toEqual(['Details *'])
    await close('Details')
    expect(document.querySelector('.sub-panel')).toBeNull()
    // Nothing is open now, so it opens on the launcher.
    await press('Alt+Mod+B')
    expect(launcher().length).toBeGreaterThan(0)
  })

  test('a surface there is one of comes forward when it is asked for again; a browser opens another', async () => {
    await focus(false)
    await press('Alt+Mod+B')
    await plus('Files')
    await plus('Browser')
    await plus('Files')
    expect(tabs()).toEqual(['Files *', 'Browser'])
    await plus('Browser')
    expect(tabs()).toEqual(['Files', 'Browser', 'Browser 2 *'])
  })

  // #1086: every open surface tab stays mounted, so a tab switch doesn't take
  // the shell's screen and scrollback with it.
  test('a Terminal tab keeps its shell while another tab is in front, and closing it asks first', async () => {
    await focus(false)
    await press('Alt+Mod+B')
    await plus('Terminal')
    expect(tabs()).toEqual(['Terminal *'])
    const screen = document.querySelector('.tsurf .term-host .xterm')
    expect(screen).not.toBeNull()
    // The shell started in the mate's working directory, and the foot says so.
    expect(document.querySelector('.tsurf-cwd')!.textContent).toBe('~/ttyl/profiles/eng/workspaces/c_7/web')
    await plus('Browser')
    expect(tabs()).toEqual(['Terminal', 'Browser *'])
    // Still the very same element: hidden, not torn down and built again.
    expect(document.querySelector('.tsurf .term-host .xterm')).toBe(screen)
    expect((document.querySelector('.tsurf')!.parentElement as HTMLElement).style.display).toBe('none')
    // A browser closes at once.
    await close('Browser')
    expect([ask(), tabs()]).toEqual([null, ['Terminal *']])
    expect(document.querySelector('.tsurf .term-host .xterm')).toBe(screen)
    await close('Terminal')
    expect(ask()!.textContent).toContain('Close “Terminal”?')
    await answer(false)
    expect([ask(), tabs()]).toEqual([null, ['Terminal *']])
    // Esc says no too.
    await close('Terminal')
    await press('Esc', document.activeElement!)
    expect([ask(), tabs()]).toEqual([null, ['Terminal *']])
    await close('Terminal')
    await answer(true)
    await settle(200)
    expect(document.querySelector('.tsurf')).toBeNull()
    expect(document.querySelector('.sub-panel')).toBeNull()
  }, 20_000)

  test('“Don’t ask again” closes the next terminal at once', async () => {
    await focus(false)
    await press('Alt+Mod+B')
    await plus('Terminal')
    await close('Terminal')
    await click(document.querySelector('.sub-ask input')!)
    await answer(true)
    await press('Alt+Mod+B')
    await plus('Terminal')
    await close('Terminal')
    expect([ask(), document.querySelector('.sub-panel')]).toEqual([null, null])
  }, 20_000)

  test('Mod+W in the panel closes the tab in front, not the box; Mod+Shift+T brings it back', async () => {
    await focus(false)
    const boxes = open().length
    await press('Alt+Mod+B')
    await plus('Details')
    await plus('Files')
    const inside = () => document.querySelector('.sub-tab.on .sub-tab-pick')!
    await press('Mod+W', inside())
    expect([tabs(), open().length]).toEqual([['Details *'], boxes])
    await press('Mod+Shift+T', inside())
    expect(tabs()).toEqual(['Details', 'Files *'])
  })

  test('Shift-click picks a run of tabs; the right-click menu closes them, the others, or those to the right', async () => {
    await focus(false)
    await press('Alt+Mod+B')
    for (const name of ['Details', 'Files', 'Browser', 'Journal']) await plus(name)
    const menu = async (name: string, item: string) => {
      await act(async () => void tab(name).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 20 })))
      await click([...document.querySelectorAll('.sub-tab-menu button')].find((b) => b.textContent === item)!)
    }
    await click(tab('Details').querySelector('.sub-tab-pick')!)
    await act(async () => void tab('Files').querySelector('.sub-tab-pick')!.dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true })))
    expect([...document.querySelectorAll('.sub-tab.picked .sub-name')].map((x) => x.textContent)).toEqual(['Details', 'Files'])
    await menu('Files', 'Close selected tabs')
    expect(tabs()).toEqual(['Browser *', 'Journal'])
    await plus('Details')
    await menu('Browser', 'Close to the right')
    expect(tabs()).toEqual(['Browser *'])
    await plus('Details')
    await plus('Files')
    await menu('Details', 'Close others')
    expect(tabs()).toEqual(['Details *'])
    await menu('Details', 'Close all')
    expect(document.querySelector('.sub-panel')).toBeNull()
  })

  test('a middle click closes a tab; a drag past a tab’s middle trades places, and Esc puts it back', async () => {
    await focus(false)
    await press('Alt+Mod+B')
    for (const name of ['Details', 'Files', 'Browser']) await plus(name)
    // happy-dom lays nothing out: each tab is 100 px wide, in order.
    for (const t of document.querySelectorAll<HTMLElement>('.sub-tab'))
      t.getBoundingClientRect = () => {
        const left = [...document.querySelectorAll('.sub-tab')].indexOf(t) * 100
        return { left, right: left + 100, width: 100, top: 0, bottom: 26, height: 26, x: left, y: 0, toJSON() {} } as DOMRect
      }
    const details = tab('Details')
    await pointer(details, 'pointerdown', { clientX: 50 })
    // A shaky press is not a drag.
    await pointer(details, 'pointermove', { clientX: 53 })
    expect(document.querySelector('.sub-tab.dragging')).toBeNull()
    await pointer(details, 'pointermove', { clientX: 120 })
    expect(tabs()).toEqual(['Details', 'Files', 'Browser *'])
    await pointer(details, 'pointermove', { clientX: 160 })
    expect(tabs()).toEqual(['Files', 'Details', 'Browser *'])
    await press('Esc')
    expect(tabs()).toEqual(['Details', 'Files', 'Browser *'])
    await pointer(details, 'pointerdown', { clientX: 50 })
    await pointer(details, 'pointermove', { clientX: 160 })
    await pointer(details, 'pointerup', { clientX: 160 })
    // The click that ends the drag brings nothing forward.
    await click(details.querySelector('.sub-tab-pick')!)
    expect(tabs()).toEqual(['Files', 'Details', 'Browser *'])
    await act(async () => void tab('Files').dispatchEvent(new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 1 })))
    expect(tabs()).toEqual(['Details', 'Browser *'])
  })

  test('Files opens from F in the launcher, shows hidden files when asked, and keeps its place behind another tab (#1088)', async () => {
    await focus(false)
    await press('Alt+Mod+B')
    await press('F', document.activeElement!)
    expect(tabs()).toEqual(['Files *'])
    await settle(200)
    expect(document.querySelector('.fsurf .fsurf-root-label')).not.toBeNull()
    await click(document.querySelector('.sub-more > button')!)
    const hidden = document.querySelector('.sub-more [role="menuitemcheckbox"]')!
    expect(hidden.textContent).toBe('Show hidden files')
    expect(hidden.getAttribute('aria-checked')).toBe('false')
    await click(hidden)
    const file = (name: string) => [...document.querySelectorAll('.fsurf-row')].find((r) => r.textContent === name)!
    expect(file('.env.example')).toBeDefined()
    await click(file('src'))
    await click(file('export.ts'))
    const tree = document.querySelector('.fsurf-tree') as HTMLElement
    tree.scrollTop = 42
    await plus('Browser')
    await close('Browser')
    expect(tabs()).toEqual(['Files *'])
    expect(document.querySelector('.fsurf-tree')).toBe(tree)
    expect(tree.scrollTop).toBe(42)
    expect(file('export.ts')).toBeDefined()
    expect(document.querySelector('.fsurf-path')?.textContent).toBe('src/export.ts')
  }, 20_000)

  // Last: the Simulator stays shut after it.
  test('when the Simulator shuts down under its tab, the tab beside it shows', async () => {
    await focus(true)
    await click(document.querySelector('.sub-strip .sub-chip-pick, .sub-strip button.sub-chip:not(.more)')!)
    const sub = tabs().find((x) => x.endsWith(' *'))!.replace(' *', '')
    if (!tab('Simulator')) await plus('Simulator')
    await click(tab('Simulator').querySelector('.sub-tab-pick')!)
    expect(tabs()).toContain('Simulator *')
    booted = false
    await settle(5200)
    expect(tabs()).toEqual([`${sub} *`])
  }, 10_000)
})
