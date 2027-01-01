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

describe("the Captain's side panel", () => {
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
      'Browser', 'Terminal', 'Files', 'Issue or pull request', 'Linked items', 'Details', 'Artifacts', 'Crew', 'Journal',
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
})
