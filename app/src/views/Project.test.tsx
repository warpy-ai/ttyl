import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { Bridge } from '../lib/bridge.ts'
import { KEYS, platform, setPlatformForTests } from '../lib/keys.ts'
import type { DaemonState } from '../lib/store.ts'
import type { MateView, SessionView, StreamEvent, WorkspaceView } from '../lib/types.ts'
import { ProjectSheet } from './Project.tsx'

// A Mac's keys and labels: lib/keys.test.ts covers every platform.
const desktop = platform
setPlatformForTests('mac')
afterAll(() => setPlatformForTests(desktop))

// The project view in a browser-like page, against a stand-in for ttyld
// that answers from fixed lists and records what the view sends.

beforeAll(() => {
  GlobalRegistrator.register()
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})
afterAll(() => GlobalRegistrator.unregister())

const NOW = Date.now()
const mate = (number: number, extra: Partial<MateView> = {}) =>
  ({ id: `c_${number}`, number, name: ['', '', '', 'research', 'pm', '', '', 'eng', '', '', '', '', 'review'][number], status: 'waiting', slot: number, workspace: 2, created_at: number, ...extra }) as unknown as MateView
const session = (id: string, title: string, extra: Partial<SessionView> = {}) =>
  ({ id, title, state: 'waiting', agent: 'claude', mate_id: null, run_id: null, updated_at: NOW - 60_000, last_message: null, workspace: 2, ...extra }) as SessionView

// Project 2, shop: #7 eng leads, #4 pm and #12 review are its own, #3 research is a global guest.
const MATES = [mate(7, { session: 'se_login' }), mate(4, { session: 'se_roadmap' }), mate(12), mate(3, { global: true, workspace: 1, invited: [2] })]
const WS: WorkspaceView = { n: 2, name: 'shop', lead: 'c_7', dirs: ['/Users/you/code/shop'], dir: '/Users/you/code/shop' } as WorkspaceView
const BACKLOG = [
  session('se_loop', 'Fix checkout redirect loop', { state: 'backlog', agent: 'codex', imported: { agent: 'codex', folder: '/Users/you/code/shop', last_active: NOW - 2 * 86_400_000, gone: false } }),
  session('se_csv', 'CSV export for orders', { state: 'backlog', imported: { agent: 'claude', folder: '/Users/you/code/shop/api', last_active: NOW - 5 * 86_400_000, gone: true } }),
]
const OTHERS = [
  session('se_login', 'login fix', { state: 'active', mate_id: 'c_7', updated_at: NOW - 1000 }),
  session('se_roadmap', 'Q1 roadmap', { mate_id: 'c_4', updated_at: NOW - 2000 }),
  session('se_cart', 'flaky cart test', { state: 'done', mate_id: 'c_7', updated_at: NOW - 3 * 86_400_000 }),
]

function fakeTtyld() {
  const listeners = new Set<(ev: StreamEvent) => void>()
  const sent: [string, string, unknown][] = []
  const calls: string[] = []
  const bridge = {
    demo: false,
    api: (method: string, path: string, body?: unknown) => {
      if (method === 'GET' && path === '/v1/workspaces') return Promise.resolve([WS])
      if (method === 'GET' && path.includes('state=backlog')) return Promise.resolve(BACKLOG)
      if (method === 'GET' && path.startsWith('/v1/workspaces/2/sessions')) return Promise.resolve(OTHERS)
      sent.push([method, path, body])
      return Promise.resolve(null)
    },
    onEvent: (cb: (ev: StreamEvent) => void) => (listeners.add(cb), () => void listeners.delete(cb)),
    onConnection: () => () => {},
    hideProject: async () => void calls.push('hideProject'),
    openBox: async (id: string) => void calls.push(`openBox ${id}`),
    setTarget: (t: { kind: string; id?: string }[]) => void calls.push(`target ${t.map((x) => x.id ?? x.kind).join(',')}`),
    setWorkspace: (n: number) => void calls.push(`workspace ${n}`),
  } as unknown as Bridge
  return { bridge, sent, calls, emit: (ev: StreamEvent) => act(() => listeners.forEach((l) => l(ev))) }
}

let root: Root | null = null
let host: HTMLElement
beforeEach(() => {
  host = document.createElement('div')
  document.body.append(host)
})
afterEach(() => {
  act(() => root?.unmount())
  root = null
  host.remove()
})

const settle = () => act(() => new Promise((r) => setTimeout(r, 30)))

async function mount() {
  const t = fakeTtyld()
  root = createRoot(host)
  const state = { mates: MATES, helpers: [], rosters: new Map() } as unknown as DaemonState
  act(() => root!.render(<ProjectSheet bridge={t.bridge} state={state} n={2} />))
  await settle()
  return t
}

const column = () => document.querySelector('.project-col.on')!.getAttribute('aria-label')
const titles = (c: string) => [...document.querySelectorAll(`.project-col[aria-label="${c}"] .project-row b`)].map((b) => b.textContent!.replace(/\s+/g, ' ').trim())
const cursor = () => document.querySelector('.project-col.on .project-row.cursor b')?.textContent
const field = () => document.querySelector<HTMLInputElement>('.project-col.on .project-find')!

/** A key where the keyboard is: the active column's filter, or an open picker's field. */
async function press(key: string, o: KeyboardEventInit = {}) {
  const at = document.querySelector('.project-pick .palette-field') ?? field()
  const code = /^[a-z]$/i.test(key) ? `Key${key.toUpperCase()}` : /^[0-9]$/.test(key) ? `Digit${key}` : key
  act(() => void at.dispatchEvent(new KeyboardEvent('keydown', { key, code, bubbles: true, cancelable: true, ...o })))
  await settle()
}

/** Types into the active column's filter, as a keystroke's onChange would. */
async function type(text: string) {
  const el = field()
  const props = Object.entries(el).find(([k]) => k.startsWith('__reactProps$'))![1] as { onChange(e: unknown): void }
  act(() => props.onChange({ target: { value: text }, currentTarget: el }))
  await settle()
}

/** A key where DOM focus is now, with no frame between it and the next one. */
function keyNow(key: string, o: KeyboardEventInit = {}) {
  const at = document.activeElement!
  act(() => void at.dispatchEvent(new KeyboardEvent('keydown', { key, code: key, bubbles: true, cancelable: true, ...o })))
}

/** Types into whatever field has DOM focus now, as a keystroke's onChange would. */
function typeNow(text: string) {
  const el = document.activeElement as HTMLInputElement
  const props = Object.entries(el).find(([k]) => k.startsWith('__reactProps$'))?.[1] as { onChange?(e: unknown): void } | undefined
  if (!props?.onChange) throw new Error(`no field has focus: ${el.tagName}`)
  act(() => props.onChange!({ target: { value: text }, currentTarget: el }))
}

const filters = () => Object.fromEntries([...document.querySelectorAll('.project-col')].map((c) => [c.getAttribute('aria-label'), c.querySelector<HTMLInputElement>('.project-find')!.value]))

describe('the project view', () => {
  test('the header, the roster in key order, the backlog and the sessions', async () => {
    await mount()
    expect(document.querySelector('.project-name')?.textContent).toBe('shop')
    expect(document.querySelector('.counts')?.textContent).toBe('4 mates · 2 in backlog · 3 sessions')
    expect([...document.querySelectorAll('.project-col.roster .project-row')].map((r) => r.querySelector('.k')!.textContent + ' ' + r.querySelector('b')!.textContent)).toEqual([
      '1 #7 eng',
      '2 #4 pm',
      '3 #12 review',
      '4 #3 research',
    ])
    expect(document.querySelector('.project-col.roster .project-row .lead-badge')).not.toBeNull()
    expect(document.querySelector('.project-col.roster .project-row:last-child .tag')?.textContent).toBe('guest')
    expect(titles('Backlog')).toEqual(['Fix checkout redirect loop', 'CSV export for orders'])
    // Not the project's first folder, and gone: an older ttyld says only that, and the badge follows (#1080).
    expect(document.querySelectorAll('.project-col.backlog .project-row')[1]!.textContent).toContain(
      '/Users/you/code/shop/api · history only: the folder is gone',
    )
    // The one whose folder is there says nothing until ttyld reports its outlook.
    expect(document.querySelectorAll('.project-col.backlog .project-row')[0]!.textContent).not.toContain('history only')
    expect(titles('Sessions')).toEqual(['login fix', 'Q1 roadmap', 'flaky cart test'])
  })

  test('⇥ and ⇧⇥ move between columns, ↑↓ between rows', async () => {
    await mount()
    expect(column()).toBe('Roster')
    await press('Tab')
    expect(column()).toBe('Backlog')
    await press('Tab')
    expect(column()).toBe('Sessions')
    await press('ArrowDown')
    expect(cursor()).toBe('Q1 roadmap')
    await press('Tab')
    expect(column()).toBe('Roster')
    await press('Tab', { shiftKey: true })
    expect(column()).toBe('Sessions')
    expect(cursor()).toBe('Q1 roadmap')
  })

  test('a key straight after ⇥ or ⇧⇥ lands in the new column’s filter, with no pause', async () => {
    await mount()
    keyNow('Tab')
    keyNow('Tab')
    typeNow('deploy')
    expect(column()).toBe('Sessions')
    expect(filters()).toEqual({ Roster: '', Backlog: '', Sessions: 'deploy' })
    keyNow('Tab', { shiftKey: true })
    typeNow('loop')
    expect(column()).toBe('Backlog')
    expect(filters()).toEqual({ Roster: '', Backlog: 'loop', Sessions: 'deploy' })
  })

  test('a key straight after the sheet opens, or after a picker closes, lands in the column’s filter', async () => {
    const t = fakeTtyld()
    root = createRoot(host)
    const state = { mates: MATES, helpers: [], rosters: new Map() } as unknown as DaemonState
    act(() => root!.render(<ProjectSheet bridge={t.bridge} state={state} n={2} />))
    typeNow('eng')
    expect(filters().Roster).toBe('eng')
    await settle()
    typeNow('')
    keyNow('Tab')
    keyNow('Enter')
    expect(document.querySelector('.project-pick')).not.toBeNull()
    keyNow('Escape')
    typeNow('csv')
    expect(document.querySelector('.project-pick')).toBeNull()
    expect(filters()).toEqual({ Roster: '', Backlog: 'csv', Sessions: '' })
  })

  test('typing filters the column: every word in the title, the agent or the mate', async () => {
    await mount()
    await press('Tab')
    await press('Tab')
    await type('cart eng')
    expect(titles('Sessions')).toEqual(['flaky cart test'])
    await type('pm')
    expect(titles('Sessions')).toEqual(['Q1 roadmap'])
    // The other columns keep their rows.
    expect(titles('Backlog').length).toBe(2)
    await press('Tab', { shiftKey: true })
    await type('codex')
    expect(titles('Backlog')).toEqual(['Fix checkout redirect loop'])
  })

  test('⏎ in Backlog, then 2, picks it up with the second mate; its event moves the row to Sessions', async () => {
    const t = await mount()
    await press('Tab')
    await press('Enter')
    expect([...document.querySelectorAll('.project-pick .row .palette-label')].map((r) => r.textContent)).toEqual(['#7 eng', '#4 pm', '#12 review', '#3 research'])
    await press('2')
    expect(t.sent).toEqual([['POST', '/v1/sessions/se_loop/pickup', { mate_id: 'c_4' }]])
    expect(document.querySelector('.project-pick')).toBeNull()
    await t.emit({ type: 'session', session: { ...BACKLOG[0]!, state: 'waiting', mate_id: 'c_4', updated_at: Date.now() } })
    // ttyld bumps the session the mate leaves too, so it sorts above the picked one.
    await t.emit({ type: 'session', session: { ...OTHERS[1]!, updated_at: Date.now() + 1 } })
    expect(titles('Backlog')).toEqual(['CSV export for orders'])
    expect(titles('Sessions').slice(0, 2)).toEqual(['Q1 roadmap', 'Fix checkout redirect loop'])
    // The cursor waits on the picked-up session: ⇥ ⏎ opens it.
    await press('Tab')
    expect(cursor()).toBe('Fix checkout redirect loop')
  })

  test('1–9 straight from the Backlog pick up to that key’s mate, unless a filter is typed', async () => {
    const t = await mount()
    await press('Tab')
    await press('ArrowDown')
    await press('3')
    expect(t.sent).toEqual([['POST', '/v1/sessions/se_csv/pickup', { mate_id: 'c_12' }]])
    await type('loop')
    await press('1')
    expect(t.sent.length).toBe(1)
  })

  test('⏎ in Sessions resumes a session that isn’t its mate’s current one and opens its box', async () => {
    const t = await mount()
    await press('Tab', { shiftKey: true })
    await press('ArrowDown')
    await press('ArrowDown')
    expect(cursor()).toBe('flaky cart test')
    await press('Enter')
    expect(t.sent).toEqual([['POST', '/v1/mates/c_7/sessions/se_cart/resume', undefined]])
    expect(t.calls).toEqual(['hideProject', 'target c_7', 'openBox c_7'])
  })

  test('⏎ on a current session opens its box without a resume', async () => {
    const t = await mount()
    await press('Tab', { shiftKey: true })
    await press('Enter')
    expect(t.sent).toEqual([])
    expect(t.calls).toEqual(['hideProject', 'target c_7', 'openBox c_7'])
  })

  test('⌘R in Sessions opens the reassign roster without the mate that has it, and 2 sends it', async () => {
    const t = await mount()
    await press('Tab', { shiftKey: true })
    await press('r', { metaKey: true })
    expect([...document.querySelectorAll('.project-pick .row .palette-label')].map((r) => r.textContent)).toEqual(['#4 pm', '#12 review', '#3 research'])
    await press('2')
    expect(t.sent).toEqual([['POST', '/v1/sessions/se_login/reassign', { mate_id: 'c_4' }]])
  })

  test('the roster’s keys: ⏎ opens the box, ⌘⇧L makes lead, ⌘⌫ removes only a guest, ⌘N starts a new mate here', async () => {
    const t = await mount()
    await press('ArrowDown')
    await press('l', { metaKey: true, shiftKey: true })
    expect(t.sent).toEqual([['PATCH', '/v1/workspaces/2', { lead: 'c_4' }]])
    await press('Backspace', { metaKey: true })
    expect(t.sent.length).toBe(1)
    expect(document.querySelector('.project-foot .error')?.textContent).toContain('only a guest')
    await press('ArrowDown')
    await press('ArrowDown')
    await press('Backspace', { metaKey: true })
    expect(t.sent.at(-1)).toEqual(['DELETE', '/v1/workspaces/2/roster/c_3', undefined])
    await press('Enter')
    expect(t.calls).toEqual(['hideProject', 'target c_3', 'openBox c_3'])
    await press('n', { metaKey: true })
    expect(t.calls.slice(3)).toEqual(['hideProject', 'workspace 2', 'target new'])
  })

  test('⌘I lists the global mates that can join', async () => {
    const t = await mount()
    await press('i', { metaKey: true })
    // #3 is already here: no global mate is left to invite.
    expect(document.querySelector('.project-pick')).toBeNull()
    expect(document.querySelector('.project-foot .error')?.textContent).toContain('No global mate to invite')
    expect(t.sent).toEqual([])
  })

  test('every key the view handles is in keys.ts', async () => {
    const src = await Bun.file(new URL('./Project.tsx', import.meta.url)).text()
    const used = new Set([...src.matchAll(/'(project-[a-z-]+)'/g)].map((m) => m[1]!))
    const table = new Set<string>(KEYS.filter((k) => k.scope === 'sheet:project' || k.id === 'project-view').map((k) => k.id))
    for (const id of used) expect(table).toContain(id)
    for (const id of table) if (id !== 'project-view') expect(used).toContain(id)
  })
})
