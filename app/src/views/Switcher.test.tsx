import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { Shell } from '../lib/bridge.ts'
import { pressOf } from '../lib/keys.ts'

// The box's session switcher (docs/PROJECTS-PHASE-6.md, 6.4), in the whole
// window against the browser demo, keyboard only. scout (#6) starts with one
// session; project 1's backlog has three.

const eventFor = (k: string) => new KeyboardEvent('keydown', { ...pressOf(k), bubbles: true, cancelable: true })

describe('the session switcher', () => {
  let root: Root
  let shell: Shell
  /** What the window posted, as `METHOD path body`. */
  const posts: string[] = []
  const SCOUT = 'c_demo6'

  const settle = (ms = 40) => act(async () => void (await new Promise((r) => setTimeout(r, ms))))
  const $ = <E extends Element = HTMLElement>(sel: string) => document.querySelector<E>(sel)
  const $$ = (sel: string) => [...document.querySelectorAll<HTMLElement>(sel)]
  const field = () => $<HTMLInputElement>('.switcher input')!
  const press = async (target: EventTarget, k: string) => {
    await act(async () => void target.dispatchEvent(eventFor(k)))
    await settle()
  }
  /** Types into the filter, as a keystroke's onChange would. */
  async function type(text: string) {
    const el = field()
    const props = Object.entries(el).find(([k]) => k.startsWith('__reactProps$'))![1] as { onChange(e: unknown): void }
    await act(async () => props.onChange({ target: { value: text }, currentTarget: el }))
    await settle()
  }
  const rows = () => $$('.switcher-row').map((b) => b.querySelector('.sw-title')!.textContent + (b.classList.contains('current') ? ' *' : ''))
  const groups = () => $$('.switcher-group').map((g) => g.firstElementChild!.textContent)
  const active = () => $('.switcher-row.active .sw-title')?.textContent
  const chip = () => $('.box .task')?.textContent
  /** Mod+K brings the bar up for the workspace; the next Mod+K is the palette (#683). */
  const palette = async () => {
    for (let i = 0; i < 2 && !$('.palette-field'); i++) await press(document.activeElement ?? document.body, 'Mod+K')
  }
  const opened = async () => {
    if (!$('.switcher')) await press(document.body, 'Mod+Shift+S')
    return field()
  }
  /** The posts made while `run` ran. */
  async function posting(run: () => Promise<void>): Promise<string[]> {
    const from = posts.length
    await run()
    await settle(100)
    return posts.slice(from)
  }

  beforeAll(async () => {
    GlobalRegistrator.register({ url: 'http://localhost:5173/' })
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    // happy-dom rejects a cancelled animation's `finished`, which nobody awaits.
    const animate = Element.prototype.animate
    Element.prototype.animate = function (...a: Parameters<typeof animate>) {
      const run = animate.apply(this, a)
      run.finished.catch(() => {})
      return run
    }
    const { createDemoBridge } = await import('../lib/demo.ts')
    const { Window } = await import('./Window.tsx')
    shell = createDemoBridge()
    const api = shell.api.bind(shell)
    shell.api = ((method: string, path: string, body?: unknown) => {
      if (method === 'POST') posts.push(`${method} ${path}${body ? ` ${JSON.stringify(body)}` : ''}`)
      return api(method, path, body)
    }) as Shell['api']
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

  test("⌘K's “Switch scout's session…” opens scout's box with the switcher, though the box wasn't open", async () => {
    expect($('.switcher')).toBeNull()
    await palette()
    const p = $<HTMLInputElement>('.palette-field')!
    const props = Object.entries(p).find(([k]) => k.startsWith('__reactProps$'))![1] as { onChange(e: unknown): void }
    await act(async () => props.onChange({ target: { value: "switch scout's session" }, currentTarget: p }))
    await settle()
    await press(p, 'Enter')
    await settle(200)
    expect($('.switcher')).not.toBeNull()
    expect(document.activeElement).toBe(field())
    await press(field(), 'Esc')
    expect($('.switcher')).toBeNull()
  })

  test('the task line in the header shows the session title', async () => {
    expect($$('.box .task')).toHaveLength(1)
    expect(chip()).toBe('New session')
  })

  test('it lists the three groups in order, the current session marked', async () => {
    await opened()
    expect(groups()).toEqual(["scout's sessions", 'From the backlog'])
    expect(rows()).toEqual([
      'New session',
      'New session *',
      'The hub reconnect test fails one run in ten',
      'Which SQLite tokenizer for recall?',
      'Dark mode for the settings window',
    ])
    // No older session of its own: it starts on the backlog's newest. ⇥ goes round to New session, then scout's.
    expect(active()).toBe('The hub reconnect test fails one run in ten')
    await press(field(), 'Tab')
    expect($$('.switcher-row')[0]!.classList.contains('active')).toBe(true)
    await press(field(), 'Tab')
    expect($('.switcher-row.active')!.classList.contains('current')).toBe(true)
    await press(field(), 'Shift+Tab')
    await press(field(), 'Shift+Tab')
    expect(active()).toBe('The hub reconnect test fails one run in ten')
    await press(field(), '↑')
    expect($('.switcher-row.active')!.classList.contains('current')).toBe(true)
  })

  test("the current session can't be resumed again", async () => {
    expect(await posting(() => press(field(), 'Enter'))).toEqual([])
    expect($('.switcher')).toBeNull()
  })

  test('typing filters; ⏎ on a backlog session picks it up into this mate', async () => {
    await opened()
    await type('tokenizer')
    expect(rows()).toEqual(['New session', 'Which SQLite tokenizer for recall?'])
    expect(groups()).toEqual(['From the backlog'])
    const sent = await posting(() => press(field(), 'Enter'))
    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatch(new RegExp(`^POST /v1/sessions/se_\\w+/pickup \\{"mate_id":"${SCOUT}"\\}$`))
    expect($('.switcher')).toBeNull()
    await settle(200)
    // 5.4's line in the box, and the chip on the session it moved into.
    expect($$('.msg').some((m) => m.textContent?.includes('Picked up “Which SQLite tokenizer for recall?” from the backlog'))).toBe(true)
    expect(chip()).toBe('Which SQLite tokenizer for recall?')
  })

  test('⏎ on an older session resumes it; on New session, clears', async () => {
    await opened()
    expect(rows()).toEqual(['New session', 'Which SQLite tokenizer for recall? *', 'New session', 'The hub reconnect test fails one run in ten', 'Dark mode for the settings window'])
    // It starts on the session it left.
    expect(active()).toBe('New session')
    expect($('.switcher-row.active')!.classList.contains('current')).toBe(false)
    const resumed = await posting(() => press(field(), 'Enter'))
    expect(resumed).toHaveLength(1)
    expect(resumed[0]).toMatch(new RegExp(`^POST /v1/mates/${SCOUT}/sessions/se_\\w+/resume$`))
    await opened()
    await press(field(), 'Shift+Tab')
    expect($$('.switcher-row')[0]!.classList.contains('active')).toBe(true)
    expect(await posting(() => press(field(), 'Enter'))).toEqual([`POST /v1/mates/${SCOUT}/clear`])
  })

  test('→ on one of its sessions asks the input bar who gets it', async () => {
    await opened()
    await press(field(), '→')
    expect($('.switcher')).toBeNull()
    expect($('.palette-field')).not.toBeNull()
    await press($('.palette-field')!, 'Esc')
  })

  // research (#1) has two saved sessions besides its current one, and a
  // shell its box can open as a Terminal tab in the side panel.
  test("⌘K's “Switch research's session…” starts on the session it left, as ⌘⇧S does", async () => {
    await palette()
    const p = $<HTMLInputElement>('.palette-field')!
    const props = Object.entries(p).find(([k]) => k.startsWith('__reactProps$'))![1] as { onChange(e: unknown): void }
    await act(async () => props.onChange({ target: { value: 'switch research' }, currentTarget: p }))
    await settle()
    await press(p, 'Enter')
    await settle(200)
    expect(rows().slice(0, 4)).toEqual(['New session', 'is the 2.11 tray bug fixed upstream? *', 'Tray menu on double click', 'Pricing page headline'])
    expect(active()).toBe('Tray menu on double click')
    await press(field(), 'Esc')
    await press(document.body, 'Mod+Shift+S')
    expect(active()).toBe('Tray menu on double click')
    await press(field(), 'Esc')
  })

  test('a pickup made on the Terminal tab shows the chat, with the pickup in it', async () => {
    const tab = () => $('.box.focused .session-switch > .icon-btn')?.getAttribute('aria-label')?.match(/: (.+)\. /)?.[1]
    if ($('.switcher')) await press(field(), 'Esc')
    // The terminal is a side panel tab now (#1086): Mod+T opens one, with the keys.
    if (tab() === 'Chat') await press(document.body, 'Mod+T')
    // With the panel already open it asks what to open: T is a terminal.
    if ($('.sub-plus .menu')) await press(document.body, 'T')
    await settle(300)
    expect(tab()).toBe('Terminal')
    await opened()
    await type('dark mode')
    await press(field(), 'Enter')
    await settle(200)
    expect(tab()).toBe('Chat')
    expect($$('.msg').some((m) => m.textContent?.includes('Picked up “Dark mode for the settings window” from the backlog'))).toBe(true)
  })
})
