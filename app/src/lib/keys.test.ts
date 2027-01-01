import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, jest, spyOn, test } from 'bun:test'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { Bridge, Shell } from './bridge.ts'
import { setLocaleForTests } from './i18n/index.ts'
import { isolate } from './testing.ts'
import * as stageModule from './stage.ts'
import { dropTabs, panelStore } from './panel.ts'
import * as keys from './keys.ts'
import { chord, chordId, hint, keyLabel, KEYS, pressOf, SCOPES, setPlatformForTests, type KeyDef, type KeyId, type KeyPress, type Platform, type Scope } from './keys.ts'
import { paletteActions, type PaletteHooks } from './palette.ts'
import type { ApprovalView, MateView, MessageView, RouteView, SessionView, StreamEvent } from './types.ts'

const ALL: readonly KeyDef[] = KEYS
const byId = new Map(ALL.map((k) => [k.id, k]))
const PLATFORMS: Platform[] = ['mac', 'linux', 'windows']
/** Each test starts on the platform the navigator reports, and none leaves a switched one to the files after it. */
isolate()

/** The scope and its outer scopes, innermost first. */
function chain(s: Scope): Scope[] {
  const out: Scope[] = []
  for (let at: Scope | null = s; at; at = SCOPES[at].parent) out.push(at)
  return out
}

/** A keydown with exactly these modifiers. */
const press = (code: string, key: string, mods: Partial<KeyPress> = {}): KeyPress => ({ code, key, metaKey: false, altKey: false, shiftKey: false, ctrlKey: false, ...mods })

describe('the platform', () => {
  test('comes from the navigator', () => {
    expect(keys.platformOf({ platform: 'MacIntel' })).toBe('mac')
    expect(keys.platformOf({ platform: 'iPhone' })).toBe('mac')
    expect(keys.platformOf({ platform: 'Win32' })).toBe('windows')
    expect(keys.platformOf({ platform: 'Linux x86_64' })).toBe('linux')
    expect(keys.platformOf({ platform: '', userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' })).toBe('windows')
    expect(keys.platformOf({ platform: '', userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15' })).toBe('linux')
    expect(keys.platformOf(undefined)).toBe('linux')
  })

  test('the mod key is ⌘ on a Mac and Ctrl elsewhere; Super is the desktop’s', () => {
    const cmd = { metaKey: true, ctrlKey: false }
    const ctrl = { metaKey: false, ctrlKey: true }
    const seen = PLATFORMS.map((p) => (setPlatformForTests(p), `${p} ⌘ ${keys.modDown(cmd)} Ctrl ${keys.modDown(ctrl)}`))
    expect(seen).toEqual(['mac ⌘ true Ctrl false', 'linux ⌘ false Ctrl true', 'windows ⌘ false Ctrl true'])
  })

  test('a key reads as the platform spells it', () => {
    const cases: Array<[key: string, mac: string, elsewhere: string]> = [
      ['Mod+N', '⌘N', 'Ctrl+N'],
      ['Alt+Mod+A', '⌥⌘A', 'Ctrl+Alt+A'],
      ['Mod+Shift+W', '⌘⇧W', 'Ctrl+Shift+W'],
      ['Alt+Mod+1', '⌥⌘1', 'Ctrl+Alt+1'],
      ['Ctrl+Alt+Space', '⌃⌥Space', 'Ctrl+Alt+Space'],
      ['Ctrl+Shift+Tab', '⌃⇧⇥', 'Ctrl+Shift+Tab'],
      ['Mod+Enter', '⌘⏎', 'Ctrl+Enter'],
      ['Mod+Backspace', '⌘⌫', 'Ctrl+Backspace'],
      ['Mod+`', '⌘`', 'Ctrl+`'],
      ['Mod+.', '⌘.', 'Ctrl+.'],
      ['Alt+↑', '⌥↑', 'Alt+↑'],
      ['Shift+Tab', '⇧⇥', 'Shift+Tab'],
      ['Enter', '⏎', 'Enter'],
      ['Esc', 'Esc', 'Esc'],
      ['3', '3', '3'],
      // A modifier alone, for "Mod-click", and before a word, for "Mod+number".
      ['Mod', '⌘', 'Ctrl'],
      ['Mod+', '⌘', 'Ctrl+'],
      ['Alt+Mod+', '⌥⌘', 'Ctrl+Alt+'],
      ['Ctrl+', '⌃', 'Ctrl+'],
    ]
    for (const p of PLATFORMS) {
      setPlatformForTests(p)
      for (const [k, mac, elsewhere] of cases) expect(`${p} ${k} ${keyLabel(k)}`).toBe(`${p} ${k} ${p === 'mac' ? mac : elsewhere}`)
    }
  })

  test('Space reads in the language the window speaks', () => {
    setLocaleForTests('pt-BR')
    try {
      setPlatformForTests('mac')
      expect(keyLabel('Alt+Space')).toBe('⌥Espaço')
      setPlatformForTests('linux')
      expect(keyLabel('Alt+Space')).toBe('Alt+Espaço')
    } finally {
      setLocaleForTests('en')
    }
  })

  test('every key in the table is pressed as itself, on every platform', () => {
    for (const p of PLATFORMS) {
      setPlatformForTests(p)
      for (const k of ALL)
        for (const x of k.keys) {
          // Its own index, or an earlier key's that is the same press here (Mod+A and ⌃A off a Mac).
          const first = k.keys.findIndex((y) => chordId(chord(y)) === chordId(chord(x)))
          expect(`${p} ${k.id} ${x}: ${keys.keyIndex(pressOf(x), k.id as KeyId)}`).toBe(`${p} ${k.id} ${x}: ${first}`)
        }
    }
  })

  test('off a Mac the mod key is Ctrl, and ⌘ (Super) does nothing', () => {
    for (const p of ['linux', 'windows'] as const) {
      setPlatformForTests(p)
      expect(keys.matches(press('KeyK', 'k', { ctrlKey: true }), 'palette')).toBe(true)
      expect(keys.matches(press('KeyK', 'k', { metaKey: true }), 'palette')).toBe(false)
      expect(keys.keyIndex(press('Digit3', '3', { ctrlKey: true }), 'mate')).toBe(2)
      expect(keys.keyIndex(press('Digit3', '3', { ctrlKey: true, altKey: true }), 'project')).toBe(2)
      // Mod+A and ⌃A are one key here, and still tick every project.
      expect(keys.keyIndex(press('KeyA', 'a', { ctrlKey: true }), 'import-all')).toBe(0)
    }
    setPlatformForTests('mac')
    expect(keys.matches(press('KeyK', 'k', { ctrlKey: true }), 'palette')).toBe(false)
    expect(keys.keyIndex(press('KeyA', 'a', { ctrlKey: true }), 'import-all')).toBe(1)
  })

  test('AltGr types a character off a Mac, not a Ctrl+Alt shortcut', () => {
    const altGr = (code: string, key: string) => ({ ...press(code, key, { ctrlKey: true, altKey: true }), getModifierState: (m: string) => m === 'AltGraph' })
    for (const p of ['linux', 'windows'] as const) {
      setPlatformForTests(p)
      // AltGr+7 is { on a German keyboard; AltGr+V is @ on a Polish one.
      expect(keys.keyIndex(altGr('Digit7', '{'), 'project')).toBe(-1)
      expect(keys.matches(altGr('KeyV', '@'), 'voice-mode')).toBe(false)
      expect(keys.keyIndex(press('Digit7', '7', { ctrlKey: true, altKey: true }), 'project')).toBe(6)
    }
    // A Mac's Option can report AltGraph too: ⌥3 still answers.
    setPlatformForTests('mac')
    expect(keys.keyIndex({ ...press('Digit3', '£', { altKey: true }), getModifierState: () => true }, 'ask-option')).toBe(2)
  })

  test('holding the mod key alone shows the keys', () => {
    setPlatformForTests('mac')
    expect(keys.modAlone(press('MetaLeft', 'Meta', { metaKey: true }))).toBe(true)
    expect(keys.modAlone(press('ControlLeft', 'Control', { ctrlKey: true }))).toBe(false)
    expect(keys.modAlone(press('MetaLeft', 'Meta', { metaKey: true, shiftKey: true }))).toBe(false)
    for (const p of ['linux', 'windows'] as const) {
      setPlatformForTests(p)
      expect(keys.modAlone(press('ControlLeft', 'Control', { ctrlKey: true }))).toBe(true)
      expect(keys.modAlone(press('MetaLeft', 'Meta', { metaKey: true }))).toBe(false)
      expect(keys.modAlone(press('ControlLeft', 'Control', { ctrlKey: true, altKey: true }))).toBe(false)
    }
  })

  test('a terminal keeps the Ctrl keys its programs need', () => {
    const toProgram = (k: string) => keys.toProgram(pressOf(k))
    setPlatformForTests('mac')
    expect(['Mod+T', 'Mod+1', 'Mod+K', 'Mod+Shift+W', 'Ctrl+Tab', 'Ctrl+Shift+Tab'].filter(toProgram)).toEqual([])
    expect(['Ctrl+C', 'Ctrl+D', 'Ctrl+R', 'Ctrl+B', 'Ctrl+T', 'Alt+F', 'A'].every(toProgram)).toBe(true)
    for (const p of ['linux', 'windows'] as const) {
      setPlatformForTests(p)
      // ^C ^D ^R ^W ^L ^Z ^A ^E ^K ^U ^T ^P ^N: the shell's and the editor's.
      expect(['Ctrl+C', 'Ctrl+D', 'Ctrl+R', 'Ctrl+W', 'Ctrl+L', 'Ctrl+Z', 'Ctrl+A', 'Ctrl+E', 'Ctrl+K', 'Ctrl+U', 'Ctrl+T', 'Ctrl+P', 'Ctrl+N', 'Alt+F', 'A', 'Enter'].filter((k) => !toProgram(k))).toEqual([])
      // The window's keys with Shift, with Alt, or on a digit, ` or Tab.
      expect(['Mod+1', 'Mod+9', 'Alt+Mod+2', 'Mod+`', 'Mod+Shift+W', 'Mod+Shift+S', 'Ctrl+Tab', 'Ctrl+Shift+Tab', 'Alt+Mod+M'].filter(toProgram)).toEqual([])
    }
  })

  test('the keys a terminal tab answers reach the window on every platform', () => {
    for (const p of PLATFORMS) {
      setPlatformForTests(p)
      const answered = ALL.filter((k) => k.scope === 'terminal' || k.id === 'box-tab')
      const kept = answered.flatMap((k) => k.keys.filter((x) => keys.toProgram(pressOf(x))))
      expect(`${p}: ${kept.join(' ')}`).toBe(`${p}: `)
    }
  })
})

for (const p of PLATFORMS)
  describe(`the key table on ${p}`, () => {
    beforeEach(() => setPlatformForTests(p))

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

    test('a press matches by modifiers exactly, letters and digits by the physical key', () => {
      const mod: Partial<KeyPress> = p === 'mac' ? { metaKey: true } : { ctrlKey: true }
      expect(keys.matches(press('KeyK', 'k', mod), 'palette')).toBe(true)
      expect(keys.matches(press('KeyK', 'k', { ...mod, shiftKey: true }), 'palette')).toBe(false)
      expect(keys.keyIndex(press('Digit3', '3', mod), 'mate')).toBe(2)
      expect(keys.keyIndex(press('Numpad3', '3', mod), 'mate')).toBe(2)
      // ⌥3 types £ on a Mac: the physical key still says 3.
      expect(keys.keyIndex(press('Digit3', '£', { altKey: true }), 'ask-option')).toBe(2)
      expect(keys.matches(press('Period', '.', mod), 'stop')).toBe(true)
      expect(keys.matches(press('Enter', 'Enter', mod), 'send')).toBe(false)
    })
  })

for (const p of PLATFORMS)
  describe(`palette hints come from the table on ${p}`, () => {
    const mate = (number: number) => ({ id: `c_${number}`, number, name: `m${number}`, status: 'waiting' }) as unknown as MateView
    const hooks = new Proxy({} as PaletteHooks, { get: () => () => {} })
    // With a box ringed, so its panel views are listed too.
    const rows = () => paletteActions({ mates: Array.from({ length: 10 }, (_, i) => mate(i + 1)), workspaces: [1, 2], active: 1, commands: [], lastRoute: '→ #1 m1', panel: mate(1) }, hooks)
    beforeEach(() => setPlatformForTests(p))

    test('every palette action with a key shows it', () => {
      const all = rows()
      for (const k of ALL.filter((k) => k.palette)) {
        const shown = all.filter((r) => r.id === k.palette || r.id.startsWith(`${k.palette}:`))
        expect(`${k.id}: ${shown.length}`).not.toBe(`${k.id}: 0`)
        for (const r of shown) if (r.keys) expect(k.keys.map(keyLabel)).toContain(r.keys)
      }
      expect(all.find((r) => r.id === 'talk:c_3')?.keys).toBe(p === 'mac' ? '⌘3' : 'Ctrl+3')
      // A tenth mate has no key.
      expect(all.find((r) => r.id === 'talk:c_10')?.keys).toBeUndefined()
      expect(all.find((r) => r.id === 'route-undo')?.keys).toBe(hint('route-undo'))
    })

    test('no row shows a key the table lacks', () => {
      const all = rows()
      const known = new Set(ALL.flatMap((k) => k.keys.map(keyLabel)))
      for (const r of all) if (r.keys) expect(known).toContain(r.keys)
    })
  })

test('the keys sheet lists every key of the Project home and the Crew drawer', () => {
  const shown = new Set(keys.keySheet().groups.flatMap((g) => g.rows.map((r) => r.id)))
  expect(ALL.filter((k) => (k.scope === 'home' || k.scope === 'drawer') && !shown.has(k.id as KeyId)).map((k) => k.id)).toEqual([])
})

test('the sheet draws a key one cap per modifier, a run of digits sharing them', () => {
  setPlatformForTests('mac')
  expect([keys.keyCaps('router'), keys.keyCaps('home-tab'), keys.keyCaps('home-move', 2), keys.keyCaps('home-captain')]).toEqual([['⌘', '0'], ['⌥', '1–7'], ['↑', '↓'], ['⌘', 'K']])
  expect([keys.keyRange('mate'), keys.keyRange('project-view')]).toEqual(['⌘1–9', '⌘P'])
  setPlatformForTests('linux')
  expect([keys.keyCaps('router'), keys.keyCaps('home-tab'), keys.keyCaps('chat-with')]).toEqual([['Ctrl', '0'], ['Alt', '1–7'], ['Ctrl', 'Shift', '0']])
  expect(keys.keyRange('mate')).toBe('Ctrl+1–9')
})

test('? is the character typed, whatever Shift the layout needs for it', () => {
  for (const p of PLATFORMS) {
    setPlatformForTests(p)
    expect([keys.matches(press('Slash', '?', { shiftKey: true }), 'keys-sheet'), keys.matches(press('Minus', '?'), 'keys-sheet')]).toEqual([true, true])
    expect(keys.matches(press('Slash', '?', { altKey: true, shiftKey: true }), 'keys-sheet')).toBe(false)
  }
})

test('the shell registers the global keys, as a Mac spells them', async () => {
  const rs = await Bun.file(new URL('../../src-tauri/src/hotkeys.rs', import.meta.url)).text()
  setPlatformForTests('mac')
  for (const k of ALL.filter((k) => k.scope === 'global')) for (const x of k.keys) expect(rs).toContain(`"${keyLabel(x)}"`)
})

test('no file but this module spells ⌘ or reads metaKey', async () => {
  const glob = new Bun.Glob('**/*.{ts,tsx,css}')
  const found: string[] = []
  for await (const f of glob.scan({ cwd: new URL('..', import.meta.url).pathname })) {
    if (f === 'lib/keys.ts' || /\.test\.tsx?$/.test(f) || f.split('/').some((p) => p.startsWith('._'))) continue
    const text = await Bun.file(new URL(`../${f}`, import.meta.url)).text()
    text.split('\n').forEach((line, i) => /⌘|\bmetaKey\b/.test(line) && found.push(`${f}:${i + 1}`))
  }
  expect(found).toEqual([])
})

// ---- each entry's handler fires for its keys --------------------------------
//
// The whole window runs against the browser demo, on a Mac and off one.
// Each key is pressed where its scope is live, and the test reads which
// table entries the handlers matched it to.

/**
 * A keydown as a browser sends it: with the keyCode a terminal reads to
 * spell ^B or a tab, and AltGraph only for AltGr (happy-dom reads it as any Alt).
 */
function eventFor(k: string): KeyboardEvent {
  const p = pressOf(k)
  const keyCode = p.code === 'Tab' ? 9 : /^(Key[A-Z]|Digit\d)$/.test(p.code) ? p.code.charCodeAt(p.code.length - 1) : 0
  const e = new KeyboardEvent('keydown', { ...p, keyCode, bubbles: true, cancelable: true })
  const state = e.getModifierState.bind(e)
  Object.defineProperty(e, 'getModifierState', { value: (m: string) => m !== 'AltGraph' && state(m) })
  return e
}

for (const platform of ['mac', 'linux'] as const)
  describe(`each entry fires its handler on ${platform}`, () => {
    let root: Root
    let shell: Shell
    /** The window's bridge: the stage over the demo shell. */
    let bridge: Bridge
    let stage: stageModule.Stage
    let emit: (ev: StreamEvent) => void
    let matchSpy: ReturnType<typeof spyOn<typeof keys, 'matches'>>
    let indexSpy: ReturnType<typeof spyOn<typeof keys, 'keyIndex'>>
    let stageSpy: ReturnType<typeof spyOn<typeof stageModule, 'createStage'>>
    let n = 0
    const natives = { alert: globalThis.alert, confirm: globalThis.confirm, prompt: globalThis.prompt }

    let virtualTime = false
    const settle = (ms = 30) => act(async () => {
      if (virtualTime) jest.advanceTimersByTime(ms)
      else await new Promise((r) => setTimeout(r, ms))
    })
    const $ = <E extends Element = HTMLElement>(sel: string) => document.querySelector<E>(sel)
    const field = () => $<HTMLTextAreaElement>('.bar-wrap textarea')!

    /** Waits up to 3 seconds for `ok`, as a person would: a send flashes over the field for a moment. Whether it came. */
    async function waited(ok: () => unknown, ms = 3000): Promise<boolean> {
      for (const end = Date.now() + ms; !ok(); await settle()) if (Date.now() > end) return false
      return true
    }

    /** Like `waited`, but a test that never sees `ok` fails here, saying what it waited for. */
    async function until(ok: () => unknown) {
      if (!(await waited(ok))) throw new Error(`waited 3 s for ${ok.toString()}`)
    }

    /**
     * Types `text` into the bar: its onChange, as a keystroke would call it.
     * (happy-dom's input event doesn't always reach React's change tracking.)
     */
    async function type(text: string) {
      // What a move before left in the field (a put-back, a draft) lands first.
      await settle(100)
      await up()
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

    async function box(id: string) {
      await act(async () => void (await bridge.openBox(id, { focus: true })))
      await settle()
    }

    /** Mod+K: the first brings the bar up for the workspace, the next opens the palette (#683: the bar floats). */
    async function openPalette() {
      for (let i = 0; i < 2 && !$('.palette-field'); i++) await act(async () => bridge.palette())
      await until(() => $('.palette-field'))
    }

    /** Mod+K once if the bar is away: a send closes it (#684), and its keys act while it's up. */
    async function up() {
      if ($('.bar-wrap.away')) await act(async () => bridge.palette())
      await settle()
    }

    /** Back to the plain window: no palette, no sheet, no huddle. */
    async function calm() {
      for (const r of cards.splice(0)) await act(async () => emit({ type: 'route', route: { ...r, state: 'undone' } }))
      await act(async () => void (await Promise.all([bridge.hideImport(), bridge.hideManage(), bridge.hideOnboarding(), bridge.hideProject(), bridge.hideHuddle(), bridge.hideCrew()])))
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
          await target([])
          await up()
          await type('x')
          // The floating bar's sent line can stand in for the field a moment after a send.
          await until(field)
          return field()
        case 'ask':
          await up()
          return field()
        case 'proposal':
          await target([])
          await type('')
          await act(async () => emit({ type: 'route', route: proposed() }))
          await settle()
          return field()
        case 'menu':
          await target([])
          // The @ menu lists the mates. Esc shuts it for the text it was
          // open over, so each try types a mate's first letter after the @.
          const menu = () => $('.popover[role=listbox]:not(.stash-list)')
          for (let i = 0; i < 5 && !menu(); i++) {
            await type('')
            await type(`@${'rcdsi'[n++ % 5]}`)
            await waited(menu)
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
        case 'panel': {
          // With nothing open the panel lists what it can open, and its first row has the keyboard.
          await box('c_demo6')
          await act(async () => panelStore(bridge, 'c_demo6').apply((s) => dropTabs(s, s.tabs)))
          if (!$('.box.focused .sub-launch')) await press(document.body, 'Alt+Mod+B')
          await until(() => $('.box.focused .sub-launch button'))
          return $('.box.focused .sub-launch button')!
        }
        case 'sessions':
          await box('c_demo6')
          if (!$('.switcher input')) await press(document.body, 'Mod+Shift+S')
          return $('.switcher input')!
        case 'wheel': {
          // ⌘; in scout's line opens its steer wheel, which takes the keyboard.
          await box('c_demo6')
          const line = $<HTMLTextAreaElement>('.box [data-composer] textarea')!
          await act(async () => line.focus())
          if (!$('.steer-dialog')) await press(line, 'Mod+;')
          await until(() => $('.steer-dialog'))
          return $('.steer-dialog')!
        }
        case 'captain':
        case 'crew-wheel':
        case 'drawer':
        case 'board':
          // Crew only: not pressed here (see CREW_ONLY below).
          return document.body
        case 'card':
          await box('c_demo3')
          await act(async () => emit({ type: 'approval', approval: approval('c_demo3') }))
          await settle()
          return document.body
        case 'palette':
          await openPalette()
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
          // Enter on a mate closes the sheet; Enter, Mod+I and Mod+R open a picker over the column.
          if (!$('.project-sheet')) await act(async () => void (await bridge.showProject()))
          await settle()
          const picker = $('.project-pick .palette-field')
          if (picker) await press(picker, 'Esc')
          return $('.project-col.on .project-find')!
        }
        case 'home': {
          // The Project home takes the place of the boxes; its tab keys work wherever it has the keyboard.
          if (!$('.project-home')) await act(async () => void (await bridge.showCrew(null, 'threads')))
          await settle()
          return $('.project-home')!
        }
        case 'sheet:keys': {
          // ? in the Project home opens it.
          const home = await enter('home')
          if (!$('.keys-sheet')) await press(home, '?')
          return $('.keys-sheet')!
        }
      }
    }

    /** Where some entries need more than their scope. */
    async function enterFor(k: KeyDef): Promise<EventTarget> {
      const at = await enter(k.scope)
      switch (k.id as KeyId) {
        case 'ask-yes':
        case 'ask-no':
          await type('')
          await act(async () => emit({ type: 'approval', approval: approval('c_demo3') }))
          await target(['c_demo3'])
          return field()
        case 'ask-option':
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
        case 'steer-open': {
          const line = $<HTMLTextAreaElement>('.box [data-composer] textarea')!
          await act(async () => line.focus())
          return line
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

    beforeEach(() => setPlatformForTests(platform))

    beforeAll(async () => {
      setPlatformForTests(platform)
      GlobalRegistrator.register({ url: 'http://localhost:5173/' })
      // Bun's own alert, confirm and prompt read stdin and block the whole
      // process, test timeouts too. A box alerts when the demo refuses an
      // approval the test made up, so they answer as a dismissed dialog.
      Object.assign(globalThis, { alert: () => {}, confirm: () => false, prompt: () => null })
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
      // The demo starts in push to talk; here the hold key would start a hold no keyup ends, and the bar would stay listening.
      await shell.voiceSetMode('off')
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
      stageSpy = spyOn(stageModule, 'createStage').mockImplementation((...a: Parameters<typeof createStage>) => {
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
    }, 30_000) // Run alone, the first import of the demo and the window is cold: more than the 5 s a hook gets.

    afterAll(async () => {
      await act(async () => root.unmount())
      matchSpy.mockRestore()
      indexSpy.mockRestore()
      stageSpy.mockRestore()
      GlobalRegistrator.unregister()
      Object.assign(globalThis, natives)
    })

    /** No box open, no palette, no sheet: a fresh window. */
    async function fresh() {
      await calm()
      await act(async () => void (await Promise.all([...stage.get().open.keys()].map((id) => bridge.hideBox(id)))))
      await settle()
    }

    test('Mod+1 then Mod+Shift+S, with the keyboard still in the input bar, opens that mate’s switcher', async () => {
      await fresh()
      await press(document.body, 'Mod+1')
      await until(() => $('.box'))
      await type('')
      await press(field(), 'Mod+Shift+S')
      await until(() => $('.switcher input'))
      expect($('.switcher input')).not.toBeNull()
      expect($('.switcher')!.closest('.box')!.querySelector('.box-header .title')!.textContent).toContain('research')
      // Again from the bar, with the box focused now: the box doesn't answer
      // the same keypress too and shut the switcher the bar opened.
      await press($('.switcher input')!, 'Esc')
      await act(async () => void (await bridge.focusBar()))
      await press(field(), 'Mod+Shift+S')
      await settle(200)
      expect($('.switcher input')).not.toBeNull()
      await fresh()
    }, 20_000)

    test('Mod+K “Archive {name}…” on a box that isn’t open shows the prompt, over any terminal tab', async () => {
      await fresh()
      await openPalette()
      const p = $<HTMLInputElement>('.palette-field')!
      const props = Object.entries(p).find(([k]) => k.startsWith('__reactProps$'))![1] as { onChange(e: unknown): void }
      await act(async () => props.onChange({ target: { value: 'archive #1' }, currentTarget: p }))
      await settle(60)
      await press(p, 'Enter')
      // research's session already has a terminal tab: the prompt still shows.
      await settle(300)
      const head = [...document.querySelectorAll('.card .head')].find((h) => h.textContent?.includes('research'))
      expect(head?.textContent).toBe('Archive #1 research?')
      expect((head!.closest('.box-stream') as HTMLElement).style.display).not.toBe('none')
      await fresh()
    }, 20_000)

    test('Mod+K “inbox” opens the Inbox column and Mod+B shuts it; “terminal” and “stream” switch the ringed box', async () => {
      await fresh()
      if (stage.get().inboxColumn) await act(async () => void (await bridge.toggleInboxColumn()))
      async function palette(q: string) {
        await openPalette()
        const p = $<HTMLInputElement>('.palette-field')!
        const props = Object.entries(p).find(([k]) => k.startsWith('__reactProps$'))![1] as { onChange(e: unknown): void }
        await act(async () => props.onChange({ target: { value: q }, currentTarget: p }))
        await settle(60)
        await press(p, 'Enter')
      }
      await palette('inbox')
      expect(!!$('.window-inbox')).toBe(true)
      await press(document.body, 'Mod+B')
      expect(!!$('.window-inbox')).toBe(false)

      // research's session has one shell: "terminal" shows that one in the
      // side panel (#1086) rather than opening another.
      await target([])
      await box('c_demo1')
      const view = () => $('.box.focused .session-switch > .icon-btn')?.getAttribute('aria-label')?.match(/: (.+)\. /)?.[1]
      const opened = async () => (await bridge.api<unknown[]>('GET', '/v1/mates/c_demo1/terms')).length
      const had = await opened()
      expect($('.box .tsurf')).toBeNull()
      await palette('terminal')
      await until(() => document.querySelector('.box .tsurf .xterm'))
      expect([view(), await opened(), document.querySelectorAll('.box .tsurf').length]).toEqual(['Terminal', had, 1])
      // "stream" puts the keys back in the chat; the tab stays where it is.
      await palette('stream')
      await settle(60)
      expect([view(), !!$('.box .tsurf')]).toEqual(['Chat', true])
      await fresh()
    }, 20_000)

    test('the title bar leaves room for the traffic lights on a Mac, and has its own buttons elsewhere', async () => {
      await fresh()
      const asked: string[] = []
      bridge.windowControl = async (action) => void asked.push(action)
      const buttons = [...document.querySelectorAll<HTMLElement>('.window-title .window-controls button')]
      for (const b of buttons) await act(async () => b.click())
      const mac = platform === 'mac'
      expect(!!$('.window-title .window-lights')).toBe(mac)
      expect(buttons.map((b) => b.getAttribute('aria-label'))).toEqual(mac ? [] : ['Minimize', 'Maximize', 'Close'])
      expect(asked).toEqual(mac ? [] : ['minimize', 'maximize', 'close'])
    })

    test('in a terminal tab a key goes to the program or the window, never both', async () => {
      await fresh()
      const sent: string[] = []
      const write = bridge.termWrite
      bridge.termWrite = (_id, data) => void sent.push(data)
      const column = () => $('.window-sidebar-btn')!.getAttribute('aria-pressed')
      const tabs = () => document.querySelectorAll('.box .term-view').length
      // The terminal is a side panel tab now (#1086): Mod+T opens one, and it
      // takes the keyboard.
      await box('c_demo1')
      await press(document.body, 'Mod+T')
      await until(() => document.activeElement?.closest('.xterm'))
      const term = document.activeElement!
      expect(term.closest('.xterm')).not.toBeNull()
      const before = tabs()

      // tmux's prefix and the shell's ^T are the program's off a Mac; ⌘B and ⌘T are the window's on one.
      await press(term, 'Mod+B')
      await press(term, 'Mod+T')
      await settle(100)
      if (platform === 'mac') {
        expect([column(), tabs(), sent]).toEqual(['true', before + 1, []])
        await press(document.body, 'Mod+B')
      } else {
        expect([column(), tabs(), sent]).toEqual(['false', before, ['\x02', '\x14']])
      }

      // ⌃Tab walks the tabs on every platform, and sends the program no tab.
      const shown = () => [...document.querySelectorAll<HTMLElement>('.box .term-view')].find((x) => x.style.display !== 'none')
      const from = shown()
      sent.length = 0
      await press(document.activeElement!, 'Ctrl+Tab')
      expect([shown() !== from, sent]).toEqual([true, []])
      bridge.termWrite = write
      await fresh()
    }, 20_000)
    // The shell's own keys never reach the window (the test above checks lib.rs).
    const SHELL_ONLY = new Set(['summon', 'talk'])
    // The Captain panel, its steer wheel, the Crew drawer and the Board show only with Crew on, which this
    // window's demo is not: RouterChat.test.tsx, SteerWheel.test.tsx, Crew.test.tsx and BoardChannels.test.tsx press their keys there.
    const CREW_ONLY = new Set<Scope>(['captain', 'crew-wheel', 'drawer', 'board'])
    // Alt+Mod+V leaves the demo's bar transcribing for a while, so global goes last.
    // A routed send's Mod+R comes before the card's for 30 seconds, so the
    // proposal goes before the bar sends anything.
    const last = (s: Scope) => (s === 'global' ? 2 : s === 'proposal' ? -1 : 0)
    const order = (Object.keys(SCOPES) as Scope[]).sort((a, b) => last(a) - last(b))
    for (const scope of order) {
      const defs = ALL.filter((k) => k.scope === scope && !SHELL_ONLY.has(k.id) && !CREW_ONLY.has(k.scope))
      if (!defs.length) continue
      const checkScope = async () => {
        await calm()
        const missed: string[] = []
        for (const k of defs)
          for (const key of k.keys) {
            const at = await enterFor(k)
            const hits = await press(at, key)
            if (!hits.has(k.id)) missed.push(`${k.id} ${key} (matched ${[...hits].join(', ') || 'nothing'})`)
          }
        expect(missed).toEqual([])
      }
      test(scope, async () => {
        if (scope !== 'bar') {
          await checkScope()
          return
        }
        // Each successful send holds the input behind its acknowledgement.
        // Advance the same UI timers while exercising the rest of the bar keys.
        jest.useFakeTimers({ now: Date.now() })
        virtualTime = true
        try {
          await checkScope()
        } finally {
          virtualTime = false
          jest.useRealTimers()
        }
      }, 60_000)
    }
  })

describe('Send a message with', () => {
  const had = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  beforeEach(() => {
    const store = new Map<string, string>()
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) },
    })
  })
  afterEach(() => {
    if (had) Object.defineProperty(globalThis, 'localStorage', had)
    else delete (globalThis as { localStorage?: unknown }).localStorage
  })

  const enter = press('Enter', 'Enter')
  const withMod = (m: Partial<KeyPress>) => press('Enter', 'Enter', { ...(keys.platform === 'mac' ? { metaKey: true } : { ctrlKey: true }), ...m })

  test('Enter sends and Mod+Enter sends to the background by default', () => {
    expect(keys.sendKey()).toBe('enter')
    expect(keys.matches(enter, 'send')).toBe(true)
    expect(keys.matches(withMod({}), 'background')).toBe(true)
    expect(keys.matches(withMod({}), 'send')).toBe(false)
  })

  test('with Mod+Enter to send, Enter makes a new line and the background send moves to Alt+Mod+Enter', () => {
    keys.setSendKey('mod-enter')
    expect(keys.matches(enter, 'send')).toBe(false)
    expect(keys.matches(enter, 'newline')).toBe(true)
    expect(keys.matches(withMod({}), 'send')).toBe(true)
    expect(keys.matches(withMod({}), 'background')).toBe(false)
    expect(keys.matches(withMod({ altKey: true }), 'background')).toBe(true)
    expect(keys.hint('background')).toBe(keyLabel('Alt+Mod+Enter'))
    expect(keys.shownCaps(byId.get('send')!)).toEqual([keyLabel('Mod+Enter')])
  })
})
