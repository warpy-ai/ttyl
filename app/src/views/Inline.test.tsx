// Each box ends with its own line to its mate, and Mod+K
// floats the workspace's bar up, the browser demo standing in for ttyld.

import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { Bridge, Shell } from '../lib/bridge.ts'
import * as stageModule from '../lib/stage.ts'
import { DEFAULT_APPEARANCE, type Appearance } from '../lib/theme.ts'
import type { MateView } from '../lib/types.ts'

type Call = { method: string; path: string; body: any }

describe('the composer line', () => {
  let root: Root
  const calls: Call[] = []
  const bridge = { api: async (method: string, path: string, body?: unknown) => void calls.push({ method, path, body }) } as unknown as Bridge
  const mate = { id: 'c_1', name: 'eng', number: 1, slot: 0, status: 'idle' } as unknown as MateView
  const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 10))))

  beforeAll(() => {
    GlobalRegistrator.register()
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    root = createRoot(document.body.appendChild(document.createElement('div')))
  })
  afterAll(() => (act(() => root.unmount()), GlobalRegistrator.unregister()))

  async function show(working: boolean) {
    const { InlineComposer } = await import('./InlineComposer.tsx')
    calls.length = 0
    act(() => root.render(createElement(InlineComposer, { bridge, mate, working })))
  }

  test('while the mate runs the line steps aside: the working row has Stop', async () => {
    const { InlineComposer } = await import('./InlineComposer.tsx')
    act(() => root.render(createElement(InlineComposer, { bridge, mate: { ...mate, status: 'running' }, working: true })))
    expect(document.querySelector('.inline-composer')).toBeNull()
  })

  test('a stalled mate shows Stop instead, which stops it', async () => {
    await show(true)
    expect(document.querySelector('.inline-composer textarea')).toBeNull()
    const stop = document.querySelector<HTMLButtonElement>('.inline-stop')!
    expect(stop.textContent).toBe('Stop · esc')
    await act(async () => stop.click())
    expect(calls).toEqual([{ method: 'POST', path: '/v1/mates/c_1/stop', body: undefined }])
  })

  test('Enter inside an IME composition picks the word and sends nothing', async () => {
    await show(false)
    const line = document.querySelector<HTMLTextAreaElement>('.inline-composer textarea')!
    const props = Object.entries(line).find(([k]) => k.startsWith('__reactProps$'))![1] as { onChange(e: unknown): void }
    act(() => line.focus())
    await act(async () => props.onChange({ target: { value: 'にほんご' } }))
    const enter = (init: KeyboardEventInit, keyCode?: number) => {
      const e = new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true, ...init })
      if (keyCode !== undefined) Object.defineProperty(e, 'keyCode', { value: keyCode })
      return act(async () => void line.dispatchEvent(e))
    }
    await enter({ isComposing: true })
    await enter({}, 229)
    await settle()
    expect(calls).toEqual([])
    expect(line.value).toBe('にほんご')
    await enter({})
    await settle()
    expect(calls).toEqual([{ method: 'POST', path: '/v1/messages', body: { targets: { ids: ['c_1'] }, text: 'にほんご', via: 'box' } }])
  })

  test('↑ on the first line walks back through your prompts, ↓ on the last comes back to the draft (#684)', async () => {
    const { InlineComposer } = await import('./InlineComposer.tsx')
    act(() => root.render(createElement(InlineComposer, { bridge, mate, working: false, history: ['newest', 'older'] })))
    const line = document.querySelector<HTMLTextAreaElement>('.inline-composer textarea')!
    const props = Object.entries(line).find(([k]) => k.startsWith('__reactProps$'))![1] as { onChange(e: unknown): void }
    await act(async () => props.onChange({ target: { value: 'my draft' } }))
    const arrow = (key: 'ArrowUp' | 'ArrowDown', caret: number) => {
      line.setSelectionRange(caret, caret)
      return act(async () => void line.dispatchEvent(new KeyboardEvent('keydown', { key, code: key, bubbles: true, cancelable: true })))
    }
    await arrow('ArrowUp', 0)
    expect(line.value).toBe('newest')
    await arrow('ArrowUp', 0)
    expect(line.value).toBe('older')
    // Past the oldest: nothing more to recall.
    await arrow('ArrowUp', 0)
    expect(line.value).toBe('older')
    await arrow('ArrowDown', line.value.length)
    await arrow('ArrowDown', line.value.length)
    expect(line.value).toBe('my draft')
    // A caret off the first line moves inside the text instead.
    await act(async () => props.onChange({ target: { value: 'one\ntwo' } }))
    await arrow('ArrowUp', 6)
    expect(line.value).toBe('one\ntwo')
  })

  test("a stray key the window hands over lands in this mate's line, with its character (#684)", async () => {
    const { TYPE_EVENT } = await import('../lib/typing.ts')
    act(() => root.render(null))
    await show(false)
    const line = document.querySelector<HTMLTextAreaElement>('.inline-composer textarea')!
    ;(document.activeElement as HTMLElement | null)?.blur?.()
    await act(async () => void window.dispatchEvent(new CustomEvent(TYPE_EVENT, { detail: { id: 'c_other', text: 'x' } })))
    expect(line.value).toBe('')
    await act(async () => void window.dispatchEvent(new CustomEvent(TYPE_EVENT, { detail: { id: 'c_1', text: 'h' } })))
    expect(line.value).toBe('h')
    expect(document.activeElement).toBe(line)
    expect(line.selectionStart).toBe(1)
  })
})

describe('the window: inline lines and the Mod+K bar', () => {
  let root: Root
  let shell: Shell
  let bridge: Bridge
  let stageSpy: ReturnType<typeof spyOn<typeof stageModule, 'createStage'>>
  const sent: Call[] = []
  const stops: string[] = []
  const settle = (ms = 30) => act(async () => void (await new Promise((r) => setTimeout(r, ms))))
  const $ = <E extends Element = HTMLElement>(sel: string) => document.querySelector<E>(sel)
  async function until(ok: () => unknown) {
    for (const end = Date.now() + 3000; !ok(); await settle()) if (Date.now() > end) throw new Error(`waited 3 s for ${ok.toString()}`)
  }
  const esc = (el: Element) => act(async () => void el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true })))
  const look = async (a: Partial<Appearance>) => {
    const { setAppearance } = await import('../lib/appearance.ts')
    await act(async () => setAppearance({ api: async (_m: string, _p: string, body?: unknown) => body } as never, { ...DEFAULT_APPEARANCE, ...a }))
  }

  beforeAll(async () => {
    GlobalRegistrator.register({ url: 'http://localhost:5173/' })
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    Object.assign(globalThis, { alert: () => {}, confirm: () => false, prompt: () => null })
    const animate = Element.prototype.animate
    Element.prototype.animate = function (...a: Parameters<typeof animate>) {
      const run = animate.apply(this, a)
      run.finished.catch(() => {})
      return run
    }
    const { startAppearance } = await import('../lib/appearance.ts')
    startAppearance()
    await look({ input: 'inline' })
    const { createDemoBridge } = await import('../lib/demo.ts')
    const { Window } = await import('./Window.tsx')
    shell = createDemoBridge()
    const api = shell.api.bind(shell)
    shell.api = ((method: string, path: string, body?: unknown) => {
      if (method === 'POST' && path === '/v1/messages') sent.push({ method, path, body })
      if (method === 'POST' && path.endsWith('/stop')) stops.push(path)
      return api(method, path, body as never)
    }) as Shell['api']
    const createStage = stageModule.createStage
    stageSpy = spyOn(stageModule, 'createStage').mockImplementation((...a: Parameters<typeof createStage>) => {
      const stage = createStage(...a)
      bridge = stage.bridge
      return stage
    })
    root = createRoot(document.body.appendChild(document.createElement('div')))
    await act(async () => root.render(createElement(Window, { shell, sheet: null })))
    await settle(300)
  }, 30_000)

  afterAll(async () => {
    await act(async () => root.unmount())
    await look({})
    stageSpy.mockRestore()
    GlobalRegistrator.unregister()
  })

  test('the bar is away, and each box ends with a line to its mate and its model in the corner', async () => {
    expect(document.documentElement.dataset.input).toBe('inline')
    expect($('.window-bar .bar-wrap.away')).not.toBeNull()
    await act(async () => void (await bridge.openBox('c_demo1', { focus: true })))
    await until(() => $('.box [data-composer="c_demo1"]'))
    expect($('.box .box-meta .model-corner .model-pick')).not.toBeNull()
    // The keyboard comes to the box's own line, not the bar that is away.
    const line = $<HTMLTextAreaElement>('[data-composer="c_demo1"] textarea')!
    expect(line.placeholder).toBe('Ask research a follow-up')
    await act(async () => void (await bridge.focusBar()))
    expect(document.activeElement).toBe(line)
  })

  test('with no line to take the keyboard, sending the bar away lets go of it', async () => {
    // code is working: its box ends in the working row with Stop, not a line.
    await act(async () => void (await bridge.openBox('c_demo2', { focus: true })))
    await until(() => [...document.querySelectorAll('.box')].find((b) => b.querySelector('.working-row') && !b.querySelector('[data-composer]')))
    await act(async () => bridge.palette())
    await until(() => $('.window-bar .bar-wrap.floating:not(.away)'))
    expect(document.activeElement).toBe($('.window-bar .bar-wrap textarea'))
    await esc($('.window-bar .bar-wrap textarea')!)
    await until(() => $('.window-bar .bar-wrap.away'))
    await settle(100)
    expect(document.activeElement?.closest('.bar-wrap')).toBeNull()
  })

  test('Esc in a working box stops its mate once, and not when something already took the key', async () => {
    stops.length = 0
    const taken = (e: KeyboardEvent) => e.preventDefault()
    window.addEventListener('keydown', taken, true)
    await esc(document.body)
    window.removeEventListener('keydown', taken, true)
    expect(stops).toEqual([])
    await esc(document.body)
    await settle()
    expect(stops).toEqual(['/v1/mates/c_demo2/stop'])
  })

  test('with the bar away, what it has to say still shows: Mod+1–9 on an empty key', async () => {
    expect($('.window-bar .bar-wrap.away')).not.toBeNull()
    await act(async () => bridge.numberKey('mate', 9))
    await until(() => $('.window-bar .bar-wrap.away .cmd-note'))
    expect($('.cmd-note')!.textContent).toMatch(/^No mate on .+9 in /)
    // The keyboard stays where it was, not in the hidden field.
    expect(document.activeElement?.closest('.bar-wrap')).toBeNull()
  })

  test("Mod+1 while the bar is away leaves the router's draft on the router, and @ comes after it", async () => {
    await act(async () => shell.setTarget([]))
    await act(async () => bridge.palette())
    await until(() => $('.window-bar .bar-wrap.floating:not(.away)'))
    const field = $<HTMLTextAreaElement>('.window-bar .bar-wrap textarea')!
    const typeIn = (value: string) => {
      const props = Object.entries(field).find(([k]) => k.startsWith('__reactProps$'))![1] as { onChange(e: unknown): void }
      return act(async () => props.onChange({ target: { value }, currentTarget: field }))
    }
    await typeIn('deploy the site to staging')
    await esc(field)
    await until(() => $('.window-bar .bar-wrap.away'))
    await act(async () => bridge.numberKey('mate', 1))
    await until(() => $('[data-composer="c_demo1"] textarea'))
    const line = $<HTMLTextAreaElement>('[data-composer="c_demo1"] textarea')!
    act(() => line.focus())
    await act(async () => void line.dispatchEvent(new KeyboardEvent('keydown', { key: '@', code: 'Digit2', shiftKey: true, bubbles: true, cancelable: true })))
    await until(() => $('.window-bar .bar-wrap.floating:not(.away)'))
    await until(() => field.value === 'deploy the site to staging @')
    await typeIn('')
    await esc(field)
    await esc(field)
    await until(() => $('.window-bar .bar-wrap.away'))
  })

  test("a printable key with no field focused goes to the focused box's line; a shortcut doesn't (#684)", async () => {
    // The focused box's line: a mate that isn't working.
    let line: HTMLTextAreaElement | null = null
    for (let i = 1; !line && i <= 12; i++) {
      await act(async () => void (await bridge.openBox(`c_demo${i}`, { focus: true })))
      await settle()
      line = $<HTMLTextAreaElement>(`[data-composer="c_demo${i}"] textarea`)
    }
    const props = Object.entries(line!).find(([k]) => k.startsWith('__reactProps$'))![1] as { onChange(e: unknown): void }
    await act(async () => props.onChange({ target: { value: '' } }))
    act(() => line!.blur())
    const press = (init: KeyboardEventInit) => act(async () => void document.body.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })))
    await press({ key: 'œ', code: 'KeyQ', altKey: true })
    expect(line!.value).toBe('')
    await press({ key: 'w', code: 'KeyW' })
    await until(() => line!.value === 'w')
    expect(document.activeElement).toBe(line)
    await act(async () => props.onChange({ target: { value: '' } }))
  })

  test('Mod+K floats the bar up for the workspace, a second Mod+K is the palette, Esc closes each', async () => {
    await act(async () => shell.setTarget([{ kind: 'mate', id: 'c_demo1' }]))
    await act(async () => bridge.palette())
    await until(() => $('.window-bar .bar-wrap.floating:not(.away)'))
    const field = $<HTMLTextAreaElement>('.window-bar .bar-wrap textarea')!
    expect(document.activeElement).toBe(field)
    // To the router, not to the box you were in.
    expect(field.placeholder).toContain('Ask this project')
    await act(async () => bridge.palette())
    await until(() => $('.palette-field'))
    await esc($('.palette-field')!)
    await until(() => !$('.palette-field'))
    expect($('.window-bar .bar-wrap.away')).toBeNull()
    await esc(field)
    await until(() => $('.window-bar .bar-wrap.away'))
    expect(document.activeElement?.closest('.bar-wrap')).toBeNull()
  })

  test("a box's line asks its own mate, as the box sends", async () => {
    await act(async () => void (await bridge.openBox('c_demo1', { focus: true })))
    const line = $<HTMLTextAreaElement>('[data-composer="c_demo1"] textarea')!
    const props = Object.entries(line).find(([k]) => k.startsWith('__reactProps$'))![1] as { onChange(e: unknown): void }
    await act(async () => props.onChange({ target: { value: 'and the tests?' } }))
    sent.length = 0
    await act(async () => void line.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true })))
    await until(() => sent.length)
    expect(sent[0]!.body).toEqual({ targets: { ids: ['c_demo1'] }, text: 'and the tests?', via: 'box' })
    expect(line.value).toBe('')
  })

  test('the floating bar sends through the router', async () => {
    await act(async () => bridge.palette())
    await until(() => $('.window-bar .bar-wrap.floating:not(.away)'))
    const field = $<HTMLTextAreaElement>('.window-bar .bar-wrap textarea')!
    const props = Object.entries(field).find(([k]) => k.startsWith('__reactProps$'))![1] as { onChange(e: unknown): void }
    await act(async () => props.onChange({ target: { value: 'why is CI red?' }, currentTarget: field }))
    sent.length = 0
    await act(async () => void field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true })))
    await until(() => sent.length)
    expect(sent[0]!.body).toMatchObject({ text: 'why is CI red?', targets: { ids: [] } })
    expect(sent[0]!.body.via).not.toBe('box')
    // A routed send keeps the bar up while its chip has Mod+Z / Mod+R to offer (#691 review).
    await until(() => $('.window-bar .bar-wrap:not(.away) .route-strip'))
    await esc($('.window-bar .bar-wrap textarea')!)
    await until(() => $('.window-bar .bar-wrap.away'))
  })

  test('a send with no route to show closes the bar, as Esc does (#684)', async () => {
    await act(async () => shell.setTarget([]))
    await act(async () => bridge.palette())
    await until(() => $('.window-bar .bar-wrap.floating:not(.away)'))
    const field = $<HTMLTextAreaElement>('.window-bar .bar-wrap textarea')!
    // All mates: a send to everyone, no route chip.
    await act(async () => void field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', code: 'Tab', bubbles: true, cancelable: true })))
    await until(() => field.placeholder.includes('every mate'))
    const props = Object.entries(field).find(([k]) => k.startsWith('__reactProps$'))![1] as { onChange(e: unknown): void }
    await act(async () => props.onChange({ target: { value: 'standup in five' }, currentTarget: field }))
    sent.length = 0
    await act(async () => void field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true })))
    await until(() => sent.length)
    await until(() => $('.window-bar .bar-wrap.away'))
    // The sent line stands in for the field a moment: let it come back for the next test.
    await until(() => $('.window-bar .bar-wrap textarea'))
  })

  test('the floating bar is the workspace card: its tabs, Tab walks them, no + or mic, and attach is in Mod+K', async () => {
    await act(async () => shell.setTarget([]))
    await act(async () => bridge.palette())
    await until(() => $('.window-bar .bar-wrap.floating:not(.away)'))
    const tabs = () => [...document.querySelectorAll<HTMLButtonElement>('.float-tabs [role=tab]')]
    expect(tabs().map((b) => b.textContent)).toEqual(['Router', 'All mates', '@call', '@unhinged'])
    expect(tabs()[0]!.getAttribute('aria-selected')).toBe('true')
    expect($('.float-head .float-name')!.textContent).toBe('Workspace')
    expect($('.window-bar .plus-btn')).toBeNull()
    expect($('.window-bar .mic')).toBeNull()
    expect($('.window-bar .bar-rail')).toBeNull()
    expect($('.float-keys')!.textContent).toContain('tab target')
    const field = $<HTMLTextAreaElement>('.window-bar .bar-wrap textarea')!
    await act(async () => void field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', code: 'Tab', bubbles: true, cancelable: true })))
    await until(() => tabs()[1]!.getAttribute('aria-selected') === 'true')
    expect(field.placeholder).toContain('every mate in workspace')
    await act(async () => tabs()[0]!.click())
    await until(() => tabs()[0]!.getAttribute('aria-selected') === 'true')
    await act(async () => bridge.palette())
    await until(() => $('.palette-field'))
    expect(document.querySelector('.palette')!.textContent).toContain('Add files or photos')
    await esc($('.palette-field')!)
    await esc(field)
    await until(() => $('.window-bar .bar-wrap.away'))
  })

  test("typing in a box's line shows its keys, and @ re-aims it in the workspace bar", async () => {
    // A mate that isn't working (the router's send above may have woken research).
    for (let i = 1; !$('[data-composer] textarea') && i <= 12; i++) await act(async () => void (await bridge.openBox(`c_demo${i}`, { focus: true })))
    const line = $<HTMLTextAreaElement>('[data-composer] textarea')!
    act(() => line.focus())
    expect($('.inline-keys')).toBeNull()
    const props = Object.entries(line).find(([k]) => k.startsWith('__reactProps$'))![1] as { onChange(e: unknown): void }
    await act(async () => props.onChange({ target: { value: 'hm' } }))
    expect($('.inline-keys')!.textContent).toContain('re-aim')
    await act(async () => props.onChange({ target: { value: '' } }))
    await act(async () => void line.dispatchEvent(new KeyboardEvent('keydown', { key: '@', code: 'Digit2', shiftKey: true, bubbles: true, cancelable: true })))
    await until(() => $('.window-bar .bar-wrap.floating:not(.away)'))
    await until(() => $<HTMLTextAreaElement>('.window-bar .bar-wrap textarea')?.value === '@')
    // The first Esc shuts the @ menu, the next sends the bar away.
    await esc($('.window-bar .bar-wrap textarea')!)
    await esc($('.window-bar .bar-wrap textarea')!)
    await until(() => $('.window-bar .bar-wrap.away'))
  })

  test("@ from a box's line keeps the router's draft and puts the @ after it", async () => {
    // Mod+K, type to the router, Esc: the draft stays for next time.
    await act(async () => shell.setTarget([]))
    await act(async () => bridge.palette())
    await until(() => $('.window-bar .bar-wrap.floating:not(.away)'))
    const field = $<HTMLTextAreaElement>('.window-bar .bar-wrap textarea')!
    const typeIn = (value: string) => {
      const props = Object.entries(field).find(([k]) => k.startsWith('__reactProps$'))![1] as { onChange(e: unknown): void }
      return act(async () => props.onChange({ target: { value }, currentTarget: field }))
    }
    await typeIn('deploy the site to staging')
    await esc(field)
    await until(() => $('.window-bar .bar-wrap.away'))
    // @ on a box's line re-aims it in the bar, on top of the draft.
    for (let i = 1; !$('[data-composer] textarea') && i <= 12; i++) await act(async () => void (await bridge.openBox(`c_demo${i}`, { focus: true })))
    const line = $<HTMLTextAreaElement>('[data-composer] textarea')!
    act(() => line.focus())
    await act(async () => void line.dispatchEvent(new KeyboardEvent('keydown', { key: '@', code: 'Digit2', shiftKey: true, bubbles: true, cancelable: true })))
    await until(() => $('.window-bar .bar-wrap.floating:not(.away)'))
    await until(() => field.value === 'deploy the site to staging @')
    // The @ menu is open on it.
    await settle(500)
    expect(field.value).toBe('deploy the site to staging @')
    await typeIn('')
    await esc(field)
    await esc(field)
    await until(() => $('.window-bar .bar-wrap.away'))
  })

  test('a look saved docked still floats the bar, and the boxes keep their line (#683)', async () => {
    await look({ input: 'docked' } as never)
    await settle(60)
    expect(document.documentElement.dataset.input).toBe('inline')
    expect($('.window-bar.floating')).not.toBeNull()
    expect($('.window-bar .bar-wrap.away')).not.toBeNull()
    expect($('[data-composer]')).not.toBeNull()
    expect($('.model-corner')).not.toBeNull()
  })
})
