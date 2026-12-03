import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { Bridge, Shell } from './bridge.ts'
import * as stageModule from './stage.ts'
import * as keys from './keys.ts'
import { chord, chordId, hint, KEYS, SCOPES, type KeyDef, type KeyId, type Scope } from './keys.ts'
import { paletteActions, type PaletteHooks } from './palette.ts'
import type { ApprovalView, MateView, MessageView, RouteView, SessionView, StreamEvent } from './types.ts'

const ALL: readonly KeyDef[] = KEYS
const byId = new Map(ALL.map((k) => [k.id, k]))

/** The scope and its outer scopes, innermost first. */
function chain(s: Scope): Scope[] {
  const out: Scope[] = []
  for (let at: Scope | null = s; at; at = SCOPES[at].parent) out.push(at)
  return out
}

describe('the key table', () => {
  test('ids are unique', () => {
    expect(new Set(ALL.map((k) => k.id)).size).toBe(ALL.length)
  })

  test('no two entries in one scope share a key', () => {
    for (const s of Object.keys(SCOPES) as Scope[]) {
      const seen = new Map<string, string>()
      for (const k of ALL.filter((k) => k.scope === s))
        for (const c of k.keys.map((x) => chordId(chord(x)))) {
          expect(`${s} ${c}: ${seen.get(c) ?? k.id}`).toBe(`${s} ${c}: ${k.id}`)
          seen.set(c, k.id)
        }
    }
  })

  test('an inner entry reuses an outer key only by naming what it shadows', () => {
    for (const k of ALL) {
      // What each of its keys would do in the scopes around it, nearest first.
      const outer = new Set<string>()
      for (const c of k.keys.map((x) => chordId(chord(x)))) {
        for (const s of chain(k.scope).slice(1)) {
          const hit = ALL.find((o) => o.scope === s && o.keys.some((x) => chordId(chord(x)) === c))
          if (hit) {
            outer.add(hit.id)
            break
          }
        }
      }
      expect(`${k.id} shadows ${[...outer].join(', ') || 'nothing'}`).toBe(`${k.id} shadows ${k.shadows ?? 'nothing'}`)
    }
  })

  test("the inbox's ⌘L is Later there, and says it shadows ⌘L to the bar", () => {
    expect(byId.get('inbox-later')).toMatchObject({ keys: ['⌘L'], scope: 'inbox', shadows: 'focus-bar' })
    expect(byId.get('focus-bar')).toMatchObject({ keys: ['⌘L'], scope: 'window' })
  })

  test('a press matches by modifiers exactly, letters and digits by the physical key', () => {
    const press = (code: string, key: string, mods: Partial<keys.KeyPress> = {}) => ({ code, key, metaKey: false, altKey: false, shiftKey: false, ctrlKey: false, ...mods })
    expect(keys.matches(press('KeyK', 'k', { metaKey: true }), 'palette')).toBe(true)
    expect(keys.matches(press('KeyK', 'k', { metaKey: true, shiftKey: true }), 'palette')).toBe(false)
    expect(keys.keyIndex(press('Digit3', '3', { metaKey: true }), 'mate')).toBe(2)
    expect(keys.keyIndex(press('Numpad3', '3', { metaKey: true }), 'mate')).toBe(2)
    // ⌥3 types £ on a Mac: the physical key still says 3.
    expect(keys.keyIndex(press('Digit3', '£', { altKey: true }), 'ask-option')).toBe(2)
    expect(keys.matches(press('Period', '.', { metaKey: true }), 'stop')).toBe(true)
    expect(keys.matches(press('Enter', 'Enter', { metaKey: true }), 'send')).toBe(false)
  })
})

describe('palette hints come from the table', () => {
  const mate = (number: number) => ({ id: `c_${number}`, number, name: `m${number}`, status: 'waiting' }) as unknown as MateView
  const hooks = new Proxy({} as PaletteHooks, { get: () => () => {} })
  const rows = paletteActions({ mates: Array.from({ length: 10 }, (_, i) => mate(i + 1)), workspaces: [1, 2], active: 1, commands: [], lastRoute: '→ #1 m1' }, hooks)

  test('every palette action with a key shows it', () => {
    for (const k of ALL.filter((k) => k.palette)) {
      const shown = rows.filter((r) => r.id === k.palette || r.id.startsWith(`${k.palette}:`))
      expect(`${k.id}: ${shown.length}`).not.toBe(`${k.id}: 0`)
      for (const r of shown) if (r.keys) expect(k.keys).toContain(r.keys)
    }
    expect(rows.find((r) => r.id === 'talk:c_3')?.keys).toBe('⌘3')
    // A tenth mate has no key.
    expect(rows.find((r) => r.id === 'talk:c_10')?.keys).toBeUndefined()
    expect(rows.find((r) => r.id === 'route-undo')?.keys).toBe(hint('route-undo'))
  })

  test('no row shows a key the table lacks', () => {
    const all = new Set(ALL.flatMap((k) => k.keys))
    for (const r of rows) if (r.keys) expect(all).toContain(r.keys)
  })
})

test("SPEC's table is the generator's output", async () => {
  const spec = await Bun.file(new URL('../../../docs/SPEC.md', import.meta.url)).text()
  expect(keys.withSpecTable(spec)).toBe(spec)
})

test('the shell registers the global keys', async () => {
  const rs = await Bun.file(new URL('../../src-tauri/src/lib.rs', import.meta.url)).text()
  for (const k of ALL.filter((k) => k.scope === 'global')) for (const x of k.keys) expect(rs).toContain(`"${x}"`)
})

// ---- each entry's handler fires for its keys --------------------------------
//
// The whole window runs against the browser demo. Each key is pressed where
// its scope is live, and the test reads which table entries the handlers
// matched it to.

const NAMED_CODE: Record<string, string> = { Enter: 'Enter', Escape: 'Escape', ArrowUp: 'ArrowUp', ArrowDown: 'ArrowDown', ArrowLeft: 'ArrowLeft', ArrowRight: 'ArrowRight', Tab: 'Tab', Backspace: 'Backspace', ' ': 'Space', '.': 'Period', '[': 'BracketLeft', ']': 'BracketRight' }

function eventFor(k: string): KeyboardEvent {
  const c = chord(k)
  const key = c.key ?? (c.code!.startsWith('Key') ? c.code!.slice(3).toLowerCase() : c.code!.startsWith('Digit') ? c.code!.slice(5) : '`')
  const code = c.code ?? NAMED_CODE[c.key!] ?? c.key!
  return new KeyboardEvent('keydown', { key, code, metaKey: c.meta, altKey: c.alt, shiftKey: c.shift, ctrlKey: c.ctrl, bubbles: true, cancelable: true })
}

describe('each entry fires its handler', () => {
  let root: Root
  let shell: Shell
  /** The window's bridge: the stage over the demo shell. */
  let bridge: Bridge
  let stage: stageModule.Stage
  let emit: (ev: StreamEvent) => void
  let matchSpy: ReturnType<typeof spyOn<typeof keys, 'matches'>>
  let indexSpy: ReturnType<typeof spyOn<typeof keys, 'keyIndex'>>
  let n = 0

  const settle = (ms = 30) => act(async () => void (await new Promise((r) => setTimeout(r, ms))))
  const $ = <E extends Element = HTMLElement>(sel: string) => document.querySelector<E>(sel)
  const field = () => $<HTMLTextAreaElement>('.bar-wrap textarea')!

  /** Waits up to 3 seconds for `ok`, as a person would: a send flashes over the field for a moment. */
  async function until(ok: () => unknown) {
    for (let i = 0; i < 100 && !ok(); i++) await settle()
  }

  /**
   * Types `text` into the bar: its onChange, as a keystroke would call it.
   * (happy-dom's input event doesn't always reach React's change tracking.)
   */
  async function type(text: string) {
    // What a move before left in the field (a put-back, a draft) lands first.
    await settle(100)
    await until(field)
    const el = field()
    const props = Object.entries(el).find(([k]) => k.startsWith('__reactProps$'))![1] as { onChange(e: unknown): void }
    await act(async () => props.onChange({ target: { value: text }, currentTarget: el }))
    await settle(60)
  }

  /** Presses `k` on `target`; the entries the handlers matched it to. */
  async function press(target: EventTarget, k: string): Promise<Set<string>> {
    matchSpy.mockClear()
    indexSpy.mockClear()
    await act(async () => void target.dispatchEvent(eventFor(k)))
    const hits = new Set<string>()
    matchSpy.mock.calls.forEach((c, i) => matchSpy.mock.results[i]?.value === true && hits.add(c[1] as string))
    indexSpy.mock.calls.forEach((c, i) => (indexSpy.mock.results[i]?.value as number) >= 0 && hits.add(c[1] as string))
    await settle()
    return hits
  }

  async function target(mates: string[]) {
    await act(async () => shell.setTarget(mates.map((id) => ({ kind: 'mate' as const, id }))))
    await settle()
  }

  const approval = (mate: string): ApprovalView => ({ id: `a_t${++n}`, mate_id: mate, tool_name: 'Bash', description: 'Push it.', input_preview: 'git push' }) as ApprovalView
  const asking = (mate: string): MessageView =>
    ({ id: `m_t${++n}`, mate_id: mate, role: 'mate', text: 'Which one?', created_at: Date.now(), options: ['a', 'b', 'c'] }) as unknown as MessageView
  /** The proposals the test put on the card, so it can take them off. */
  const cards: RouteView[] = []
  const proposed = (): RouteView => {
    const r = { id: `rt_t${++n}`, rule: 'router', state: 'proposed', workspace: 1, decision: { propose: { name: 'billing', role: 'payments' } }, text: 'set up billing' } as RouteView
    cards.push(r)
    return r
  }

  async function inbox(open: boolean) {
    if (!!$('.inbox') !== open) await act(async () => bridge.inbox())
    await settle()
  }

  async function box(id: string) {
    await act(async () => void (await bridge.openBox(id, { focus: true })))
    await settle()
  }

  /** Back to the plain window: no palette, no sheet, no huddle. */
  async function calm() {
    for (const r of cards.splice(0)) await act(async () => emit({ type: 'route', route: { ...r, state: 'undone' } }))
    await act(async () => void (await Promise.all([bridge.hideImport(), bridge.hideManage(), bridge.hideOnboarding(), bridge.hideProject(), bridge.hideHuddle()])))
    const p = $('.palette-field')
    if (p) await act(async () => void p.dispatchEvent(eventFor('Esc')))
    await settle()
  }

  /** Brings the window to where `scope` is live; what to press the key on. */
  async function enter(scope: Scope): Promise<EventTarget> {
    switch (scope) {
      case 'global':
      case 'window':
        return document.body
      case 'bar':
        await inbox(false)
        await target([])
        await type('x')
        return field()
      case 'ask':
        return field()
      case 'proposal':
        await inbox(false)
        await target([])
        await type('')
        await act(async () => emit({ type: 'route', route: proposed() }))
        await settle()
        return field()
      case 'menu':
        await inbox(false)
        await target([])
        // The @ menu lists the mates. Esc shuts it for the text it was
        // open over, so each try types a mate's first letter after the @.
        const menu = () => $('.popover[role=listbox]:not(.stash-list)')
        for (let i = 0; i < 5 && !menu(); i++) {
          await type('')
          await type(`@${'rcdsi'[n++ % 5]}`)
          await until(menu)
        }
        return field()
      case 'inbox':
        await target([])
        await inbox(true)
        await type('')
        if ($('.ib-later')) await press(field(), 'Esc')
        return field()
      case 'later':
        await target([])
        await inbox(true)
        await type('')
        // ⌘L opens it on a mate's row: walk the rows, and the groups, to one.
        for (let i = 0; i < 40 && !$('.ib-later'); i++) {
          await press(field(), '⌘L')
          if (!$('.ib-later')) await press(field(), i % 5 === 4 ? '⇥' : '↓')
        }
        return field()
      case 'box':
      case 'terminal': {
        // scout has no terminal tabs, so its box shows the conversation.
        await box('c_demo6')
        const menu = $('.switcher input')
        if (menu) await press(menu, 'Esc')
        return document.body
      }
      case 'sessions':
        await box('c_demo6')
        if (!$('.switcher input')) await press(document.body, '⌘⇧S')
        return $('.switcher input')!
      case 'card':
        await box('c_demo3')
        await act(async () => emit({ type: 'approval', approval: approval('c_demo3') }))
        await settle()
        return document.body
      case 'palette':
        if (!$('.palette-field')) await act(async () => bridge.palette())
        await settle()
        return $('.palette-field')!
      case 'huddle':
        await act(async () => void (await bridge.showHuddle()))
        await settle()
        return document.body
      case 'sheet:import':
        await act(async () => void (await bridge.showImport()))
        await settle()
        return document.body
      case 'sheet:manage':
        await act(async () => void (await bridge.showManage()))
        await settle()
        return document.body
      case 'sheet:setup':
        await act(async () => void (await bridge.showOnboarding()))
        await settle()
        return document.body
      case 'sheet:project': {
        // ⏎ on a mate closes the sheet; ⏎, ⌘I and ⌘R open a picker over the column.
        if (!$('.project-sheet')) await act(async () => void (await bridge.showProject()))
        await settle()
        const picker = $('.project-pick .palette-field')
        if (picker) await press(picker, 'Esc')
        return $('.project-col.on .project-find')!
      }
    }
  }

  /** Where some entries need more than their scope. */
  async function enterFor(k: KeyDef): Promise<EventTarget> {
    const at = await enter(k.scope)
    switch (k.id as KeyId) {
      case 'ask-yes':
      case 'ask-no':
        await inbox(false)
        await type('')
        await act(async () => emit({ type: 'approval', approval: approval('c_demo3') }))
        await target(['c_demo3'])
        return field()
      case 'ask-option':
        await inbox(false)
        await type('')
        await target(['c_demo1'])
        await act(async () => emit({ type: 'message', message: asking('c_demo1') }))
        await until(() => $('.ask-strip, .chip.answer'))
        return field()
      case 'pick': {
        // A roster: a box's session menu asks who gets a session.
        const p = $('.palette-field')
        if (p) await press(p, 'Esc')
        const session = { id: `se_t${++n}`, title: 'a session', state: 'waiting', mate_id: 'c_demo12', workspace: 1 } as SessionView
        await act(async () => bridge.askReassign(session))
        await until(() => $('.palette-field'))
        return $('.palette-field')!
      }
      case 'import-move':
      case 'import-tick':
      case 'import-all':
      case 'import-send':
        return $('.import-rows')!
      default:
        return at
    }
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
    const { createDemoBridge } = await import('./demo.ts')
    const { Window } = await import('../views/Window.tsx')
    shell = createDemoBridge()
    // The test's own events join the demo's, as ttyld's would.
    const extra = new Set<(ev: StreamEvent) => void>()
    const onEvent = shell.onEvent.bind(shell)
    shell.onEvent = (cb) => {
      extra.add(cb)
      const off = onEvent(cb)
      return () => (extra.delete(cb), off())
    }
    emit = (ev) => extra.forEach((cb) => cb(ev))
    const createStage = stageModule.createStage
    spyOn(stageModule, 'createStage').mockImplementation((...a: Parameters<typeof createStage>) => {
      stage = createStage(...a)
      bridge = stage.bridge
      return stage
    })
    matchSpy = spyOn(keys, 'matches')
    indexSpy = spyOn(keys, 'keyIndex')
    const el = document.createElement('div')
    document.body.appendChild(el)
    root = createRoot(el)
    await act(async () => root.render(createElement(Window, { shell, sheet: null })))
    await settle(300)
  })

  afterAll(async () => {
    await act(async () => root.unmount())
    matchSpy.mockRestore()
    indexSpy.mockRestore()
    GlobalRegistrator.unregister()
  })

  /** No box open, no palette, no sheet: a fresh window. */
  async function fresh() {
    await calm()
    await act(async () => void (await Promise.all([...stage.get().open.keys()].map((id) => bridge.hideBox(id)))))
    await inbox(false)
    await settle()
  }

  test('⌘1 then ⌘⇧S, with the keyboard still in the input bar, opens that mate’s switcher', async () => {
    await fresh()
    await press(document.body, '⌘1')
    await until(() => $('.box'))
    await type('')
    await press(field(), '⌘⇧S')
    await until(() => $('.switcher input'))
    expect($('.switcher input')).not.toBeNull()
    expect($('.switcher')!.closest('.box')!.querySelector('.who')!.textContent).toContain('research')
    // Again from the bar, with the box focused now: the box doesn't answer
    // the same keypress too and shut the switcher the bar opened.
    await press($('.switcher input')!, 'Esc')
    await act(async () => void (await bridge.focusBar()))
    await press(field(), '⌘⇧S')
    await settle(200)
    expect($('.switcher input')).not.toBeNull()
    await fresh()
  }, 20_000)

  test('⌘K “Archive {name}…” on a box that isn’t open shows the prompt, over any terminal tab', async () => {
    await fresh()
    await act(async () => bridge.palette())
    await until(() => $('.palette-field'))
    const p = $<HTMLInputElement>('.palette-field')!
    const props = Object.entries(p).find(([k]) => k.startsWith('__reactProps$'))![1] as { onChange(e: unknown): void }
    await act(async () => props.onChange({ target: { value: 'archive #1' }, currentTarget: p }))
    await settle(60)
    await press(p, '⏎')
    // research's session already has a terminal tab: the prompt still shows.
    await settle(300)
    const head = [...document.querySelectorAll('.card .head')].find((h) => h.textContent?.includes('research'))
    expect(head?.textContent).toBe('Archive #1 research?')
    expect((head!.closest('.box-stream') as HTMLElement).style.display).not.toBe('none')
    await fresh()
  }, 20_000)
  // The shell's own keys never reach the window (the test above checks lib.rs).
  const SHELL_ONLY = new Set(['summon', 'talk'])
  // ⌥⌘V leaves the demo's bar transcribing for a while, so global goes last.
  // A routed send's ⌘R comes before the card's for 30 seconds, so the
  // proposal goes before the bar sends anything.
  const last = (s: Scope) => (s === 'global' ? 2 : s === 'proposal' ? -1 : 0)
  const order = (Object.keys(SCOPES) as Scope[]).sort((a, b) => last(a) - last(b))
  for (const scope of order) {
    const defs = ALL.filter((k) => k.scope === scope && !SHELL_ONLY.has(k.id))
    if (!defs.length) continue
    test(scope, async () => {
      await calm()
      const missed: string[] = []
      for (const k of defs)
        for (const key of k.keys) {
          const at = await enterFor(k)
          const hits = await press(at, key)
          if (!hits.has(k.id)) missed.push(`${k.id} ${key} (matched ${[...hits].join(', ') || 'nothing'})`)
        }
      expect(missed).toEqual([])
    }, 60_000)
  }
})
