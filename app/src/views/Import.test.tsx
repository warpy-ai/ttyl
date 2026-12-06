import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { Bridge } from '../lib/bridge.ts'
import { resetImportsForTests } from '../lib/import.ts'
import type { Candidate, ScanView, StreamEvent } from '../lib/types.ts'
import { ImportList } from './Import.tsx'
import { platform, setPlatformForTests } from '../lib/keys.ts'

// A Mac's keys and labels: lib/keys.test.ts covers every platform.
const desktop = platform
setPlatformForTests('mac')
afterAll(() => setPlatformForTests(desktop))

// The sheet's list in a browser-like page, against a stand-in for ttyld
// that answers each scan when the test says so.

beforeAll(() => {
  GlobalRegistrator.register()
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})
afterAll(() => GlobalRegistrator.unregister())

const NOW = Date.now()
const cand = (key: string, hoursAgo: number, o: Partial<Candidate> = {}): Candidate => ({
  key,
  path: `/Users/you/code/${key}`,
  name: key,
  repo: null,
  agents: [{ agent: 'claude', sessions: 3, recent: 2 }],
  sessions: 3,
  recent: 2,
  last_active: NOW - hoursAgo * 3_600_000,
  worktrees: 0,
  workspace: null,
  ticked: true,
  ...o,
})

const view = (id: string, candidates: Candidate[], asking: string[] = []): ScanView => ({ id, candidates, agents: [], took_ms: 30, truncated: false, asking })

/** ttyld as the list sees it: each scan waits for the test's answer. */
function fakeTtyld() {
  const listeners = new Set<(ev: StreamEvent) => void>()
  const scans: { id: string; resolve: (v: ScanView) => void }[] = []
  const posts: string[][] = []
  let refusal: string | null = null
  let held: (() => void)[] | null = null
  const bridge = {
    demo: false,
    api: (method: string, path: string, body?: { projects: { key: string }[] }) => {
      if (method === 'GET' && path.startsWith('/v1/import/candidates')) {
        const id = `scan_${scans.length + 1}`
        return new Promise<ScanView>((resolve) => scans.push({ id, resolve }))
      }
      if (method === 'GET') return Promise.resolve([])
      const keys = body!.projects.map((p) => p.key)
      posts.push(keys)
      if (refusal) return Promise.reject(new Error(refusal))
      // As core/import.rs takes them.
      if (keys.length > 64) return Promise.reject(new Error('name 1 to 64 projects to import'))
      if (held) return new Promise<null>((resolve) => held!.push(() => resolve(null)))
      return Promise.resolve(null)
    },
    onEvent: (cb: (ev: StreamEvent) => void) => (listeners.add(cb), () => void listeners.delete(cb)),
    onConnection: () => () => {},
  } as unknown as Bridge
  return {
    bridge,
    posts,
    scans,
    emit: (ev: StreamEvent) => act(() => listeners.forEach((l) => l(ev))),
    /** Scan `n` (from 1) answers with `candidates` under its id. */
    answer: async (n: number, candidates: Candidate[], asking: string[] = []) => {
      const scan = scans[n - 1]!
      await act(async () => scan.resolve(view(scan.id, candidates, asking)))
      await settle()
    },
    refuse: (why: string | null) => void (refusal = why),
    /** Imports wait to be taken until `takeImports`. */
    holdImports: () => void (held = []),
    takeImports: () => act(async () => held!.splice(0).forEach((take) => take())),
  }
}

let root: Root | null = null
let host: HTMLElement

beforeEach(() => {
  resetImportsForTests()
  host = document.createElement('div')
  document.body.append(host)
})
afterEach(() => {
  act(() => root?.unmount())
  root = null
  host.remove()
})

const settle = () => act(() => new Promise((r) => setTimeout(r, 30)))

async function mount(bridge: Bridge) {
  root = createRoot(host)
  act(() => root!.render(<ImportList bridge={bridge} />))
  await settle()
}

const rows = () => [...document.querySelectorAll<HTMLElement>('[role=option]')]
const name = (row: Element) => row.querySelector('b')!.textContent
const names = () => rows().map(name)
const ticked = () => rows().filter((r) => r.getAttribute('aria-selected') === 'true').map(name)
const states = () => rows().map((r) => r.querySelector('.state')?.textContent ?? null)
const cursor = () => {
  const row = document.querySelector('.import-row.cursor')
  return row && name(row)
}
const button = () => document.querySelector<HTMLButtonElement>('.import-foot button')!
const notes = () => [...document.querySelectorAll('.import-notes li')].map((l) => l.textContent)
const error = () => document.querySelector('.manage-error')?.textContent ?? null

/** A key, where the keyboard is. */
async function press(key: string, o: KeyboardEventInit = {}) {
  // A letter's physical key, as a browser reports it with the character.
  const code = /^[a-z]$/i.test(key) ? `Key${key.toUpperCase()}` : undefined
  act(() => void document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, code, bubbles: true, cancelable: true, ...o })))
  await settle()
}

describe('the import list', () => {
  test('a refused import keeps its rows ticked, to send again', async () => {
    const ttyld = fakeTtyld()
    await mount(ttyld.bridge)
    await ttyld.answer(1, [cand('shop', 1), cand('site', 2)])
    ttyld.refuse('ttyld is gone')

    await press('Enter')

    expect(ttyld.posts).toEqual([['shop', 'site']])
    expect(error()).toBe('ttyld is gone')
    expect(ticked()).toEqual(['shop', 'site'])
    expect(button().textContent).toContain('Import 2 projects')
    expect(states()).toEqual([null, null])

    ttyld.refuse(null)
    await press('Enter')

    expect(ttyld.posts).toEqual([
      ['shop', 'site'],
      ['shop', 'site'],
    ])
    expect(error()).toBeNull()
    expect(ticked()).toEqual([])
    expect(states()).toEqual(['waiting…', 'waiting…'])
  })

  test('⌘A then ⏎ imports more projects than one request takes, 64 at a time', async () => {
    const ttyld = fakeTtyld()
    await mount(ttyld.bridge)
    const many = Array.from({ length: 70 }, (_, i) => cand(`p${i}`, i + 1, { ticked: false }))
    await ttyld.answer(1, many)

    await press('A', { metaKey: true })
    expect(button().textContent).toContain('Import 70 projects')
    await press('Enter')

    expect(ttyld.posts.map((p) => p.length)).toEqual([64, 6])
    expect(ttyld.posts.flat()).toEqual(many.map((c) => c.key))
    expect(error()).toBeNull()
    expect(ticked()).toEqual([])
  })

  test('space on the Import button is the button’s, not a row’s', async () => {
    const ttyld = fakeTtyld()
    await mount(ttyld.bridge)
    await ttyld.answer(1, [cand('shop', 1), cand('site', 2)])
    act(() => button().focus())

    await press(' ')

    expect(ticked()).toEqual(['shop', 'site'])
  })

  test('a row on its way can’t be ticked, so the ticks agree with the button', async () => {
    const ttyld = fakeTtyld()
    ttyld.holdImports()
    await mount(ttyld.bridge)
    await ttyld.answer(1, [cand('shop', 1), cand('site', 2, { ticked: false })])
    await press('Enter')
    expect(ttyld.posts).toEqual([['shop']])

    await press(' ')
    await press('a', { metaKey: true })

    expect(ticked()).toEqual(['site'])
    expect(button().textContent).toContain('Import 1 project')
    await ttyld.takeImports()
    await settle()
    expect(ticked()).toEqual(['site'])
    expect(states()).toEqual(['waiting…', null])

    // Its import ends: it stays unticked, whatever ⌘A did meanwhile.
    await press('a', { metaKey: true })
    await ttyld.emit({ type: 'import', progress: { key: 'shop', workspace: 3, state: 'done', done: 2, of: 2, added: 2, refreshed: 0 } })
    expect(ticked()).toEqual([])
    expect(states()).toEqual(['done: 2 new sessions in workspace 3', null])
  })

  test('the cursor stays on its row when an agent adds a newer project above it', async () => {
    const ttyld = fakeTtyld()
    await mount(ttyld.bridge)
    await ttyld.answer(1, [cand('shop', 2), cand('site', 3)], ['antigravity'])
    expect(cursor()).toBe('shop')

    await ttyld.emit({ type: 'scan', scan: view('scan_1', [cand('design-system', 1), cand('shop', 2), cand('site', 3)]) })
    await press(' ')

    expect(cursor()).toBe('shop')
    expect(ticked()).toEqual(['design-system', 'site'])
  })

  test('a project with no date shows no age', async () => {
    const ttyld = fakeTtyld()
    await mount(ttyld.bridge)

    await ttyld.answer(1, [cand('shop', 1, { last_active: 0 })])

    expect(document.querySelector('.sub-line')?.textContent).toBe('~/code/shop · 2 in 30 days')
  })
})

describe('a streamed scan in the list', () => {
  test('an agent’s answer that beats the scan’s, and an older one after it, leave the newest view', async () => {
    const ttyld = fakeTtyld()
    await mount(ttyld.bridge)
    const files = [cand('shop', 2)]
    const all = [cand('design-system', 1), cand('shop', 2)]

    // Antigravity, the last to answer, comes before the files' answer;
    // Cursor's view, which still asks Antigravity, comes after it.
    await ttyld.emit({ type: 'scan', scan: view('scan_1', all) })
    await ttyld.answer(1, files, ['antigravity', 'cursor'])
    await ttyld.emit({ type: 'scan', scan: view('scan_1', files, ['antigravity']) })
    await ttyld.emit({ type: 'scan', scan: view('scan_9', [cand('elsewhere', 1)]) })

    expect(names()).toEqual(['design-system', 'shop'])
    expect(notes()).toEqual([])
  })

  test('a list opened again while the first scan is on its way hears from every agent', async () => {
    const ttyld = fakeTtyld()
    const all = [cand('design-system', 1), cand('shop', 2)]
    await mount(ttyld.bridge)
    act(() => root!.unmount())
    // Antigravity answers the first scan while no list is open.
    await ttyld.emit({ type: 'scan', scan: view('scan_1', all) })

    await mount(ttyld.bridge)
    for (let n = 1; n <= ttyld.scans.length; n++) await ttyld.answer(n, [cand('shop', 2)], ['antigravity'])
    // ttyld tells each later scan once.
    for (const scan of ttyld.scans.slice(1)) await ttyld.emit({ type: 'scan', scan: view(scan.id, all) })

    expect(names()).toEqual(['design-system', 'shop'])
    expect(notes()).toEqual([])
  })
})
