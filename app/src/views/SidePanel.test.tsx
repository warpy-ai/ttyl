import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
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
  const settle = (ms = 40) => act(async () => void (await new Promise((r) => setTimeout(r, ms))))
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
    shell = createDemoBridge()
    const sim = shell.simulatorState
    shell.simulatorState = () => (booted ? sim() : Promise.resolve(null))
    const el = document.createElement('div')
    document.body.appendChild(el)
    root = createRoot(el)
    await act(async () => root.render(createElement(Window, { shell, sheet: null })))
    await settle(300)
  })

  afterAll(async () => {
    await act(async () => root.unmount())
    GlobalRegistrator.unregister()
  })

  test('Mod+] opens it on a box with no subagents, and Mod+[ closes it', async () => {
    await focus(false)
    expect(document.querySelector('.sub-split')).toBeNull()
    await press('Mod+]')
    expect(tabs()).toEqual(['Simulator *', 'Details', 'Artifacts', 'Crew'])
    await press('Mod+[')
    expect(document.querySelector('.sub-split')).toBeNull()
  })

  test("the + menu greys out surfaces ttyl can't back (Browser it can), and every tab can close", async () => {
    await focus(false)
    await press('Mod+]')
    await click(document.querySelector('.sub-plus > button')!)
    const item = (name: string) => [...document.querySelectorAll('.sub-plus .menu button')].find((b) => b.textContent?.startsWith(name)) as HTMLButtonElement
    expect(item('Browser').disabled).toBe(false)
    expect(item('Terminal').disabled).toBe(true)
    expect(item('Linked items').disabled).toBe(false)
    await click(document.querySelector('.sub-plus > button')!)
    await click(document.querySelector('.sub-tab-x[aria-label="Close Details"]')!)
    expect(tabs()).not.toContain('Details')
    // It comes back from the menu.
    await click(document.querySelector('.sub-plus > button')!)
    await click(item('Details'))
    expect(tabs()).toContain('Details *')
    await press('Mod+[')
  })

  test('when the Simulator shuts down under its tab, Artifacts shows and its tab is in the strip', async () => {
    await focus(true)
    await click(document.querySelector('.sub-strip .sub-chip-pick, .sub-strip button.sub-chip:not(.more)')!)
    const sub = tabs()[1]!.replace(' *', '')
    await click(document.querySelector('.sub-tab .sub-tab-pick')!)
    expect(tabs()).toEqual(['Simulator *', sub])
    booted = false
    await settle(5200)
    expect(tabs()).toEqual(['Details *', 'Artifacts', 'Crew', sub])
  }, 10_000)
})

test('a subagent that leaves closes its own tab, and keeps the Simulator in front', async () => {
  const { keptTabs } = await import('./Box.tsx')
  const { SIM_TAB } = await import('../components/Simulator.tsx')
  expect(keptTabs(['artifacts', 'task_a', 'task_b'], SIM_TAB, new Set(['task_b']))).toEqual({ tabs: ['artifacts', 'task_b'], active: SIM_TAB })
  expect(keptTabs(['artifacts', 'task_a', 'task_b'], 'task_a', new Set(['task_b']))).toEqual({ tabs: ['artifacts', 'task_b'], active: 'task_b' })
})

test("the Crew tab sits after Artifacts, and isn't dropped by keptTabs", async () => {
  const { withArtifacts, keptTabs } = await import('./Box.tsx')
  expect(withArtifacts(['task_a'])).toEqual(['details', 'artifacts', 'task_a'])
  expect(withArtifacts(['task_a'], true)).toEqual(['details', 'artifacts', 'crew', 'task_a'])
  expect(withArtifacts(['details', 'artifacts', 'crew', 'task_a'], false)).toEqual(['details', 'artifacts', 'task_a'])
  const on = ['details', 'artifacts', 'crew']
  expect(withArtifacts(on, true)).toBe(on)
  expect(keptTabs(on, 'crew', new Set()).tabs).toEqual(on)
})
