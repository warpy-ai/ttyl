import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, beforeAll, describe, expect, jest, test } from 'bun:test'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { Shell } from '../lib/bridge.ts'
import { pressOf } from '../lib/keys.ts'

// A box's side panel in the whole window against the browser demo. The demo
// has a booted Simulator, here one the test can shut down; one mate has
// subagents in its box's strip.

const eventFor = (k: string) => new KeyboardEvent('keydown', { ...pressOf(k), bubbles: true, cancelable: true })

describe('the side panel', () => {
  let root: Root
  let shell: Shell
  const settle = (ms = 40) => act(async () => void jest.advanceTimersByTime(ms))
  const press = async (k: string) => (await act(async () => void document.body.dispatchEvent(eventFor(k))), await settle())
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
  /** The open side panel's tabs, the one in front starred. */
  const tabs = () => [...document.querySelectorAll('.sub-tabs .sub-tab')].map((t) => t.querySelector('.sub-name')!.textContent + (t.classList.contains('on') ? ' *' : ''))

  beforeAll(async () => {
    GlobalRegistrator.register({ url: 'http://localhost:5173/' })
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
    const el = document.createElement('div')
    document.body.appendChild(el)
    root = createRoot(el)
    await act(async () => root.render(createElement(Window, { shell, sheet: null })))
    await settle(300)
  }, 30_000)

  afterAll(async () => {
    try {
      await act(async () => root?.unmount())
    } finally {
      jest.useRealTimers()
      GlobalRegistrator.unregister()
    }
  })

  test('Mod+] opens it on one view, the Simulator the mate drives, and Mod+[ closes it', async () => {
    await focus(false)
    expect(document.querySelector('.sub-split')).toBeNull()
    await press('Mod+]')
    expect(tabs()).toEqual(['Simulator *'])
    // A lone tab has its own × like any other (#850).
    expect(document.querySelector('.sub-tab-x')!.getAttribute('aria-label')).toBe('Close Simulator')
    await click(document.querySelector('.sub-tab-x')!)
    expect(document.querySelector('.sub-split')).toBeNull()
  })

  test("the + menu greys out surfaces ttyl can't back (Browser, Terminal and Files it can), opens Details, Artifacts and Crew when asked, and every tab can close", async () => {
    await focus(false)
    await press('Mod+]')
    await click(document.querySelector('.sub-plus > button')!)
    const item = (name: string) => [...document.querySelectorAll('.sub-plus .menu button')].find((b) => b.textContent?.startsWith(name)) as HTMLButtonElement
    expect(item('Browser').disabled).toBe(false)
    // Terminal is backed since #1086: it opens a tab with a shell of its own.
    expect(item('Terminal').disabled).toBe(false)
    expect(item('Files').disabled).toBe(false)
    expect(item('Diff').disabled).toBe(true)
    expect(item('Linked items').disabled).toBe(false)
    expect(['Details', 'Artifacts', 'Crew'].every((n) => item(n) != null)).toBe(true)
    // Details is the base view, not a tab (#850): the Simulator tab loses focus, no tab is added.
    await click(item('Details'))
    expect(tabs()).toEqual(['Simulator'])
    expect(document.querySelector('.sub-base')!.textContent).toBe('Details')
    expect(document.querySelector('.side-details .det-facts')).not.toBeNull()
    // The Pull request surface opens a picker in a tab of its own (PullPicker.test.tsx types in it).
    await click(document.querySelector('.sub-plus > button')!)
    await click(item('Issue or pull request'))
    expect(tabs()).toEqual(['Simulator', 'Issue or pull request *'])
    expect(document.querySelector('.pr-pick input')).not.toBeNull()
    await click(document.querySelector('.sub-tab-x[aria-label="Close Issue or pull request"]')!)
    expect(tabs()).toEqual(['Simulator *'])
    await click(document.querySelector('.sub-tab-x[aria-label="Close Simulator"]')!)
    expect(document.querySelector('.sub-split')).toBeNull()
  })

  test('when the Simulator shuts down under its tab, the last tab left shows', async () => {
    await focus(true)
    await click(document.querySelector('.sub-strip .sub-chip-pick, .sub-strip button.sub-chip:not(.more)')!)
    const sub = tabs()[1]!.replace(' *', '')
    await click(document.querySelector('.sub-tab .sub-tab-pick')!)
    expect(tabs()).toEqual(['Simulator *', sub])
    booted = false
    await settle(5200)
    expect(tabs()).toEqual([`${sub} *`])
    await press('Mod+[')
  }, 10_000)

  test('with no Simulator and nothing kept, it opens on Details as the base view, and closing every tab comes back to it', async () => {
    await focus(false)
    await press('Mod+]')
    expect(tabs()).toEqual([])
    expect(document.querySelector('.sub-base')!.textContent).toBe('Details')
    expect(document.querySelector('.side-details .det-facts')).not.toBeNull()
    await click(document.querySelector('.sub-plus > button')!)
    const browser = [...document.querySelectorAll('.sub-plus .menu button')].find((b) => b.textContent?.startsWith('Browser')) as HTMLElement
    await click(browser)
    expect(tabs()).toEqual(['Browser *'])
    expect(document.querySelector('.sub-base')).toBeNull()
    await click(document.querySelector('.sub-tab-x[aria-label="Close Browser"]')!)
    expect(tabs()).toEqual([])
    expect(document.querySelector('.side-details .det-facts')).not.toBeNull()
    await click(document.querySelector('.sub-close[aria-label="Close panel"]')!)
    expect(document.querySelector('.sub-split')).toBeNull()
  })

  // #1086: every open surface tab stays mounted, so a tab switch doesn't take
  // the shell's screen and scrollback with it.
  test('a Terminal tab keeps its shell, and its xterm node, while another tab is in front', async () => {
    await focus(false)
    await press('Mod+]')
    const plus = async (name: string) => {
      await click(document.querySelector('.sub-plus > button')!)
      await click([...document.querySelectorAll('.sub-plus .menu button')].find((b) => b.textContent?.startsWith(name)) as HTMLElement)
      await settle(200)
    }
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
    await click(document.querySelector('.sub-tab-x[aria-label="Close Browser"]')!)
    expect(tabs()).toEqual(['Terminal *'])
    expect(document.querySelector('.tsurf .term-host .xterm')).toBe(screen)
    // Closing the tab closes the shell with it.
    await click(document.querySelector('.sub-tab-x[aria-label="Close Terminal"]')!)
    await settle(200)
    expect(document.querySelector('.tsurf')).toBeNull()
    await press('Mod+[')
  }, 20_000)

  test('Files opens from the + menu, and from F with the menu open (#1088)', async () => {
    await focus(false)
    await press('Mod+]')
    await click(document.querySelector('.sub-plus > button')!)
    const files = [...document.querySelectorAll('.sub-plus .menu button')].find((b) => b.textContent?.startsWith('Files')) as HTMLButtonElement
    expect(files.disabled).toBe(false)
    await click(files)
    expect(tabs().filter((x) => x.startsWith('Files'))).toEqual(['Files *'])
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
    await click(document.querySelector('.sub-plus > button')!)
    await click([...document.querySelectorAll('.sub-plus .menu button')].find((b) => b.textContent?.startsWith('Terminal'))!)
    expect(tabs()).toContain('Terminal *')
    await click(document.querySelector('.sub-tab-x[aria-label="Close Terminal"]')!)
    expect(tabs()).toContain('Files *')
    expect(document.querySelector('.fsurf-tree')).toBe(tree)
    expect(tree.scrollTop).toBe(42)
    expect(file('export.ts')).toBeDefined()
    expect(document.querySelector('.fsurf-path')?.textContent).toBe('src/export.ts')
    await click(document.querySelector('.sub-plus > button')!)
    await act(async () => void window.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', bubbles: true, cancelable: true })))
    await settle()
    expect(tabs().filter((x) => x.startsWith('Files'))).toEqual(['Files', 'Files 2 *'])
    for (const name of ['Files 2', 'Files']) await click(document.querySelector(`.sub-tab-x[aria-label="Close ${name}"]`)!)
    expect(tabs().filter((x) => x.startsWith('Files'))).toEqual([])
    await click(document.querySelector('.sub-close[aria-label="Close panel"]')!)
  }, 20_000)
})

test('a subagent that leaves closes its own tab, and keeps the Simulator in front', async () => {
  const { keptTabs } = await import('./Box.tsx')
  const { SIM_TAB } = await import('../components/Simulator.tsx')
  expect(keptTabs(['artifacts', 'task_a', 'task_b'], SIM_TAB, new Set(['task_b']))).toEqual({ tabs: ['artifacts', 'task_b'], active: SIM_TAB })
  expect(keptTabs(['artifacts', 'task_a', 'task_b'], 'task_a', new Set(['task_b']))).toEqual({ tabs: ['artifacts', 'task_b'], active: 'task_b' })
})

test('the panel opens on one view (#800), falls back to the last tab when the Simulator goes, and keptTabs keeps Details, Artifacts and Crew', async () => {
  const { firstTab, afterSim, keptTabs } = await import('./Box.tsx')
  const { SIM_TAB } = await import('../components/Simulator.tsx')
  expect(firstTab(true)).toEqual({ tabs: [], active: SIM_TAB })
  expect(firstTab(false)).toEqual({ tabs: [], active: 'details' })
  expect(afterSim([])).toEqual({ tabs: [], active: 'details' })
  expect(afterSim(['crew', 'task_a'])).toEqual({ tabs: ['crew', 'task_a'], active: 'task_a' })
  const on = ['details', 'artifacts', 'crew']
  expect(keptTabs(on, 'crew', new Set()).tabs).toEqual(on)
})
