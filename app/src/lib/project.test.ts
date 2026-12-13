import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { Shell } from './bridge.ts'
import { HOLD_MS } from './shortcuts.ts'
import { mergeBacklog } from './backlog.ts'
import { keyOf, mateOnKey, matchesQuery, mergeOthers, projectModel, projectRoster } from './project.ts'
import type { Target } from './routing.ts'
import type { MateView, SessionView } from './types.ts'
import { platform, setPlatformForTests } from './keys.ts'

// A Mac's keys and labels: lib/keys.test.ts covers every platform.
const desktop = platform
setPlatformForTests('mac')
afterAll(() => setPlatformForTests(desktop))

const mate = (number: number, extra: Partial<MateView> = {}) =>
  ({ id: `c_${number}`, number, name: `m${number}`, status: 'waiting', workspace: 1, created_at: number, ...extra }) as unknown as MateView

describe("a project's roster order (docs/PROJECTS-PHASE-6.md, 6.2)", () => {
  test('the lead first, then its own mates by number, then invited guests by number', () => {
    const mates = [mate(12, { workspace: 2 }), mate(4, { workspace: 2 }), mate(7, { workspace: 2 }), mate(9, { global: true, invited: [2] }), mate(1, { global: true, invited: [2] })]
    const rows = projectRoster(2, 'c_7', mates)
    expect(rows.map((r) => [r.mate.number, r.key, r.lead, r.guest])).toEqual([
      [7, 1, true, false],
      [4, 2, false, false],
      [12, 3, false, false],
      [1, 4, false, true],
      [9, 5, false, true],
    ])
    expect(mateOnKey(rows, 3)?.id).toBe('c_12')
    expect(mateOnKey(rows, 6)).toBeUndefined()
    expect(keyOf(rows, 'c_9')).toBe(5)
  })

  test('with Crew on, the lead the router chat stands in for is left out and nobody leads (#578)', () => {
    const mates = [mate(1), mate(2), mate(3)]
    const rows = projectRoster(1, null, mates, 'c_1')
    expect(rows.map((r) => [r.mate.number, r.key, r.lead])).toEqual([
      [2, 1, false],
      [3, 2, false],
    ])
    // Crew off: back as it was.
    expect(projectRoster(1, null, mates, null).map((r) => [r.mate.number, r.lead])).toEqual([
      [1, true],
      [2, false],
      [3, false],
    ])
  })

  test("with no lead picked, the project's first mate leads; a guest picked as lead goes first", () => {
    const mates = [mate(5), mate(3), mate(8, { global: true, workspace: 2, invited: [1] })]
    expect(projectRoster(1, null, mates).map((r) => r.mate.number)).toEqual([3, 5, 8])
    expect(projectRoster(1, 'c_8', mates).map((r) => [r.mate.number, r.lead, r.guest])).toEqual([
      [8, true, true],
      [3, false, false],
      [5, false, false],
    ])
  })

  test('helpers and archived mates get no key; a tenth mate gets none either', () => {
    const own = Array.from({ length: 10 }, (_, i) => mate(i + 1))
    // An archived mate isn't in `GET /v1/mates`: a lead picked before it was
    // archived falls back to the first mate.
    const rows = projectRoster(1, 'c_archived', [...own, mate(20, { parent: 'c_1' })])
    expect(rows.map((r) => r.mate.number)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
    expect(rows.map((r) => r.key)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, null])
    expect(keyOf(rows, 'c_20')).toBeNull()
  })
})

describe('the project model (docs/PROJECTS-PHASE-6.md, 6.3)', () => {
  const session = (id: string, extra: Partial<SessionView> = {}) =>
    ({ id, title: id, state: 'waiting', agent: 'claude', mate_id: null, run_id: null, updated_at: 0, last_message: null, workspace: 2, ...extra }) as SessionView
  const ws = { n: 2, name: 'shop', lead: 'c_7', dirs: ['/Users/you/code/shop'], dir: '/Users/you/code/shop' }
  const mates = [mate(12, { workspace: 2 }), mate(4, { workspace: 2, session: 'se_4' }), mate(7, { workspace: 2, session: 'se_7' }), mate(3, { global: true, invited: [2], session: 'se_elsewhere' })]
  const imported = (last: number) => ({ agent: 'codex', folder: '/Users/you/code/shop', last_active: last, gone: false })

  test('the roster in key order with each mate’s current session here; the backlog by last activity; the rest newest first', () => {
    const backlog = [
      session('b_old', { state: 'backlog', updated_at: 900, imported: imported(100) }),
      session('b_new', { state: 'backlog', updated_at: 100, imported: imported(800) }),
      session('b_mine', { state: 'backlog', updated_at: 500 }),
    ]
    const others = [session('se_4', { mate_id: 'c_4', updated_at: 50 }), session('se_7', { mate_id: 'c_7', state: 'active', updated_at: 70 }), session('done', { mate_id: 'c_7', state: 'done', updated_at: 60 })]
    const m = projectModel(ws, mates, backlog, others)
    expect(m).toMatchObject({ n: 2, name: 'shop', dirs: ['/Users/you/code/shop'] })
    expect(m.roster.map((r) => [r.mate.number, r.key, r.lead, r.guest, r.session?.id ?? null])).toEqual([
      [7, 1, true, false, 'se_7'],
      [4, 2, false, false, 'se_4'],
      [12, 3, false, false, null],
      // A guest working in another project has no session here.
      [3, 4, false, true, null],
    ])
    expect(m.backlog.map((s) => s.id)).toEqual(['b_new', 'b_mine', 'b_old'])
    expect(m.sessions.map((s) => s.id)).toEqual(['se_7', 'done', 'se_4'])
  })

  test('each list keeps its own state and project', () => {
    const m = projectModel(ws, mates, [session('b', { state: 'backlog' }), session('w'), session('b1', { state: 'backlog', workspace: 1 })], [session('s'), session('b2', { state: 'backlog' }), session('s1', { workspace: 1 })])
    expect(m.backlog.map((s) => s.id)).toEqual(['b'])
    expect(m.sessions.map((s) => s.id)).toEqual(['s'])
    // A project with no name reads as its number.
    expect(projectModel({ n: 5, name: null, dir: null }, [], [], []).name).toBe('workspace 5')
  })

  test('a pickup moves the session from the backlog to the sessions on its event', () => {
    const shelf = session('b', { state: 'backlog', updated_at: 10, imported: imported(10) })
    let backlog = [shelf, session('b2', { state: 'backlog', updated_at: 5 })]
    let others = [session('se_7', { mate_id: 'c_7', updated_at: 20 })]
    const picked = { ...shelf, state: 'waiting' as const, mate_id: 'c_4', updated_at: 30 }
    backlog = mergeBacklog(backlog, picked, 2)
    others = mergeOthers(others, picked, 2)
    const m = projectModel(ws, mates, backlog, others)
    expect(m.backlog.map((s) => s.id)).toEqual(['b2'])
    expect(m.sessions.map((s) => [s.id, s.mate_id])).toEqual([
      ['b', 'c_4'],
      ['se_7', 'c_7'],
    ])
    // Shelved again (an undo), it goes back.
    const shelved = { ...picked, state: 'backlog' as const, mate_id: null, updated_at: 10 }
    expect(mergeOthers(others, shelved, 2).map((s) => s.id)).toEqual(['se_7'])
    expect(mergeBacklog(backlog, shelved, 2).map((s) => s.id)).toEqual(['b', 'b2'])
    // Another project's session leaves the lists alone.
    expect(mergeOthers(others, session('x', { workspace: 1 }), 2)).toBe(others)
  })

  test('a filter needs every word in the title, the agent or the mate', () => {
    expect(matchesQuery('', 'anything')).toBe(true)
    expect(matchesQuery('login FIX', 'Fix the login redirect', 'Codex')).toBe(true)
    expect(matchesQuery('login codex', 'Fix the login redirect', 'Codex', '#4 pm')).toBe(true)
    expect(matchesQuery('login gemini', 'Fix the login redirect', 'Codex', null)).toBe(false)
  })
})

// ---- the keys in the window, against the browser demo ------------------------
//
// The demo's site (project 2) has #4, #7 and #12, with #7 leading; ttyl
// (project 1) has the rest, #1 created first.

function key(k: string, mods: Partial<KeyboardEventInit> = {}, type = 'keydown'): KeyboardEvent {
  const code = /^[0-9]$/.test(k) ? `Digit${k}` : k === 'Meta' ? 'MetaLeft' : k
  return new KeyboardEvent(type, { key: k, code, bubbles: true, cancelable: true, ...mods })
}

describe('⌘1–⌘9 and ⌥⌘1–⌥⌘9 in the window', () => {
  let root: Root
  const targets: Target[][] = []
  const settle = (ms = 30) => act(async () => void (await new Promise((r) => setTimeout(r, ms))))
  const field = () => document.querySelector<HTMLTextAreaElement>('.bar-wrap textarea')!
  const press = async (k: string, mods: Partial<KeyboardEventInit> = {}) => {
    await act(async () => void field().dispatchEvent(key(k, mods)))
    await settle(60)
  }
  const targeted = () => targets.at(-1)?.flatMap((t) => (t.kind === 'mate' ? [t.id] : []))
  const hints = () => [...document.querySelectorAll('.tab-card kbd')].map((e) => e.textContent)
  const project = () => Number(document.querySelector('[aria-current][data-ws]')?.getAttribute('data-ws'))
  // A box by its mate's name, as its header shows it.
  const titled = (t: Element, name: string) => t.querySelector('.box-header .title')?.textContent?.trim() === name
  const boxOpen = (name: string) => [...document.querySelectorAll('.tile')].some((t) => titled(t, name))

  beforeAll(async () => {
    GlobalRegistrator.register({ url: 'http://localhost:5173/' })
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    const animate = Element.prototype.animate
    Element.prototype.animate = function (...a: Parameters<typeof animate>) {
      const run = animate.apply(this, a)
      run.finished.catch(() => {})
      return run
    }
    localStorage.clear()
    const { createDemoBridge } = await import('./demo.ts')
    const { Window } = await import('../views/Window.tsx')
    const shell: Shell = createDemoBridge()
    const setTarget = shell.setTarget.bind(shell)
    shell.setTarget = (t) => (targets.push(t), setTarget(t))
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

  test('⌥⌘2 switches to project 2, where ⌘1 is its lead and ⌘3 its third mate', async () => {
    await press('2', { metaKey: true, altKey: true })
    expect(project()).toBe(2)
    await press('1', { metaKey: true })
    expect(targeted()).toEqual(['c_demo7'])
    expect(boxOpen('docs')).toBe(true)
    await press('3', { metaKey: true })
    expect(targeted()).toEqual(['c_demo12'])
  })

  test("⌘4 in project 2 reaches nobody, never project 1's mate, and says so", async () => {
    const before = targets.length
    await press('4', { metaKey: true })
    expect(targets.length).toBe(before)
    expect(document.querySelector('.cmd-note')?.textContent).toBe('No mate on ⌘4 in site.')
  })

  test("holding ⌘ shows the current tab's card with each key after the hold, and letting go hides it", async () => {
    await act(async () => void window.dispatchEvent(key('Meta', { metaKey: true })))
    await settle(HOLD_MS / 2)
    expect(hints()).toEqual([])
    await settle(HOLD_MS)
    expect(hints()).toEqual(['⌘1', '⌘2', '⌘3'])
    await act(async () => void window.dispatchEvent(key('Meta', {}, 'keyup')))
    await settle()
    expect(hints()).toEqual([])
    // A ⌘ shortcut on the way is not a look at the keys.
    await act(async () => void window.dispatchEvent(key('Meta', { metaKey: true })))
    await act(async () => void window.dispatchEvent(key('k', { metaKey: true })))
    await settle(HOLD_MS * 1.5)
    expect(hints()).toEqual([])
    await act(async () => void window.dispatchEvent(key('Meta', {}, 'keyup')))
    await act(async () => void window.dispatchEvent(key('Escape')))
    await settle()
  })

  test('⌥⌘1 goes back to project 1, where ⌘1 is its own lead', async () => {
    await press('1', { metaKey: true, altKey: true })
    expect(project()).toBe(1)
    await press('1', { metaKey: true })
    expect(targeted()).toEqual(['c_demo1'])
  })

  test('⌥⌘ on a project that does not exist stays put and says so', async () => {
    await press('8', { metaKey: true, altKey: true })
    expect(project()).toBe(1)
    expect(document.querySelector('.cmd-note')?.textContent).toContain('workspace 8')
  })

  test("each box's header says its status in one coloured phrase; no box wears an outline", async () => {
    // Project 1: ⌘3 is #3 inbox (ask), ⌘2 is #2 code (running). Then focus code's box.
    await press('3', { metaKey: true })
    await press('2', { metaKey: true })
    const box = (name: string) => [...document.querySelectorAll('.window .tile')].find((t) => titled(t, name))!
    await act(async () => void box('code').dispatchEvent(new MouseEvent('mousedown', { bubbles: true })))
    await settle(60)
    const tone = (name: string) => box(name).querySelector('.panel-status')?.classList[1] ?? null
    expect(box('code').querySelector('.box.focused')).not.toBeNull()
    expect(document.querySelector('.window .tile .status-outline')).toBeNull()
    expect(tone('code')).toBe('working')
    // The header says it works and for how long; the working row says on what (the demo's code mate is on its last edit, or writing about it).
    expect(box('code').querySelector('.box-header .panel-status')!.textContent).toMatch(/^Working · \d+[smh]/)
    expect((box('code').querySelector('.working-row') as HTMLElement).title).toMatch(/^(Edit routing\.ts|Writing) · \d+[smh]/)
    expect(tone('inbox')).toBe('ask')
    expect(['done', 'idle']).toContain(tone('research')!)
  })

  test('⌘2 rings its box while the caret stays in the bar, and each box shows its ⌘ key', async () => {
    await press('1', { metaKey: true })
    await press('2', { metaKey: true })
    await settle(60)
    const box = (name: string) => [...document.querySelectorAll('.window .tile')].find((t) => titled(t, name))!
    expect(box('code').querySelector('.box.focused')).not.toBeNull()
    expect(box('research').querySelector('.box.focused')).toBeNull()
    expect(document.activeElement?.tagName).toBe('TEXTAREA')
    expect(box('code').querySelector('.box-key')?.textContent).toBe('⌘2')
    expect(box('research').querySelector('.box-key')?.textContent).toBe('⌘1')
  })
})

describe('the roster order the phone shares (docs/PROJECTS-PHASE-6.md, 6.6)', () => {
  // ios/TtylKit's ProjectTests read the same file, so the two can't drift.
  const fixture = JSON.parse(readFileSync(join(import.meta.dir, 'project-roster.json'), 'utf8')) as {
    mates: MateView[]
    cases: { why: string; n: number; lead: string | null; want: [string, boolean, boolean][] }[]
  }
  for (const c of fixture.cases)
    test(c.why, () => {
      expect(projectRoster(c.n, c.lead, fixture.mates).map((r) => [r.mate.id, r.lead, r.guest])).toEqual(c.want)
    })
})
