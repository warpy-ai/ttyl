import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { Bridge } from '../lib/bridge.ts'
import { setAgents, type AgentView } from '../lib/agents.ts'
import { resetImportsForTests } from '../lib/import.ts'
import { platform, setPlatformForTests } from '../lib/keys.ts'
import type { Candidate, ImportProgress, ScanView, SessionView, StreamEvent, WorkspaceView } from '../lib/types.ts'
import { WorkspaceSessions } from './WorkspaceSessions.tsx'

// Workspaces → Sessions against a stand-in for ttyld: what the tab lists for
// one project, what it sends, and what it says came in (#1081).

const desktop = platform
setPlatformForTests('mac')
afterAll(() => setPlatformForTests(desktop))

beforeAll(() => {
  GlobalRegistrator.register()
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  setAgents([{ id: 'claude', label: 'Claude Code' }, { id: 'codex', label: 'Codex' }] as AgentView[])
})
afterAll(() => (GlobalRegistrator.unregister(), setAgents([])))

const NOW = Date.now()
const DAY = 86_400_000

/** Project 2, shop, working in two folders. */
const WS: WorkspaceView = { n: 2, name: 'shop', dirs: ['/Users/you/code/shop', '/Users/you/code/web'], dir: '/Users/you/code/shop', repos: [] } as unknown as WorkspaceView

const cand = (key: string, o: Partial<Candidate> = {}): Candidate => ({
  key,
  path: `/Users/you/code/${key}`,
  name: key,
  repo: null,
  agents: [{ agent: 'claude', sessions: 3, recent: 2 }],
  sessions: 3,
  recent: 2,
  last_active: NOW - DAY,
  worktrees: 0,
  workspace: null,
  ticked: true,
  ...o,
})

const SCAN: ScanView = {
  id: 'scan_1',
  took_ms: 20,
  truncated: false,
  agents: [],
  asking: [],
  candidates: [
    // This project's own folder, and one another project covers too.
    cand('shop', { workspace: 2, workspaces: [2] }),
    // Under the project's second folder, no project covers it.
    cand('web-admin', { path: '/Users/you/code/web/admin' }),
    // Someone else's project, and a folder nowhere near this one.
    cand('site', { workspace: 5, workspaces: [5] }),
    cand('notes', { path: '/Users/you/notes' }),
  ],
}

const session = (id: string, title: string, imported: SessionView['imported']): SessionView =>
  ({ id, title, state: 'backlog', agent: imported!.agent, mate_id: null, run_id: null, updated_at: NOW - DAY, last_message: null, workspace: 2, imported }) as SessionView

const BACKLOG = [
  session('se_loop', 'Fix checkout redirect loop', { agent: 'codex', folder: '/Users/you/code/shop', last_active: NOW - 2 * DAY, gone: false, kept: true, untouched: true, resume: { kind: 'native' } }),
  session('se_csv', 'CSV export for orders', { agent: 'claude', folder: '/Users/you/code/shop/api', last_active: NOW - 5 * DAY, gone: true, kept: true, untouched: true, resume: { kind: 'history', why: 'folder_gone' } }),
  session('se_wait', 'Rework the queue', { agent: 'claude', folder: '/Users/you/code/shop', last_active: NOW - 6 * DAY, gone: false, kept: false, untouched: true, resume: { kind: 'history', why: 'history_pending' } }),
]

function fakeTtyld() {
  const listeners = new Set<(ev: StreamEvent) => void>()
  const sent: [string, string, unknown][] = []
  const bridge = {
    demo: false,
    api: (method: string, path: string, body?: unknown) => {
      sent.push([method, path, body])
      if (method === 'GET' && path === '/v1/workspaces') return Promise.resolve([WS])
      if (method === 'GET' && path.startsWith('/v1/import/candidates')) return Promise.resolve(SCAN)
      if (method === 'GET' && path.includes('state=backlog')) return Promise.resolve(BACKLOG)
      return Promise.resolve(null)
    },
    onEvent: (cb: (ev: StreamEvent) => void) => (listeners.add(cb), () => void listeners.delete(cb)),
    onConnection: () => () => {},
  } as unknown as Bridge
  return { bridge, sent, emit: (ev: StreamEvent) => act(() => listeners.forEach((l) => l(ev))) }
}

let root: Root | null = null
let host: HTMLElement
let ttyld: ReturnType<typeof fakeTtyld>

beforeEach(() => {
  resetImportsForTests()
  ttyld = fakeTtyld()
  host = document.createElement('div')
  document.body.append(host)
})
afterEach(() => {
  act(() => root?.unmount())
  root = null
  host.remove()
})

async function mount() {
  await act(async () => {
    root = createRoot(host)
    root.render(<WorkspaceSessions bridge={ttyld.bridge} workspace={WS} />)
  })
}

const rows = () => [...document.querySelectorAll('.import-row')].map((r) => r.querySelector('b')!.textContent)
const groups = () => [...document.querySelectorAll('.import-group b')].map((b) => b.textContent)
const list = () => document.querySelector('.import-rows') as HTMLElement
const press = async (key: string, mod = false) =>
  await act(async () => void list().dispatchEvent(new KeyboardEvent('keydown', { key, metaKey: mod, bubbles: true, cancelable: true })))
const posts = () => ttyld.sent.filter(([m, p]) => m === 'POST' && p === '/v1/import')

describe('the project’s Sessions tab', () => {
  test('groups its own folders and the folders around it, and leaves other projects out', async () => {
    await mount()
    expect(groups()).toEqual(['In this project’s folders', 'Folders around it that no project covers'])
    expect(rows()).toEqual(['shop', 'web-admin'])
    expect(document.querySelector('.import-row .state.already')?.textContent).toBe('already in this project — ticking it brings in anything new')
  })

  test('⏎ brings the ticked folders into this project, not into a new one', async () => {
    await mount()
    await press('Enter')
    expect(posts()).toEqual([['POST', '/v1/import', { projects: [{ key: 'shop', workspace: 2 }, { key: 'web-admin', workspace: 2 }] }]])
  })

  test('↑↓ move, space ticks and ⌘A ticks every row', async () => {
    await mount()
    // ttyld ticks both; space unticks the row the cursor is on.
    await press('ArrowDown')
    await press(' ')
    await press('Enter')
    expect(posts()[0]![2]).toEqual({ projects: [{ key: 'shop', workspace: 2 }] })

    resetImportsForTests()
    await press('a', true)
    await press('a', true)
    await press('ArrowUp')
    await press(' ')
    await press('Enter')
    expect(posts()[1]![2]).toEqual({ projects: [{ key: 'shop', workspace: 2 }] })
  })

  test('an import’s tally says what it left alone, so a reimport doesn’t read as nothing', async () => {
    await mount()
    await press('Enter')
    ttyld.emit({
      type: 'import',
      progress: { key: 'shop', workspace: 2, state: 'done', done: 13, of: 13, added: 0, refreshed: 2, unchanged: 11, pending: 1, left_out: 0 } satisfies ImportProgress,
    })
    expect(document.querySelector('.import-row .state.done')?.textContent).toBe(
      "done: 0 new sessions in shop, 2 refreshed, 11 already here, 1 couldn't be read yet — the next import tries again",
    )
  })

  test('what came in says whether a pickup could carry the conversation on', async () => {
    await mount()
    expect([...document.querySelectorAll('.set-ws-imported-rows li')].map((li) => [li.querySelector('b')!.textContent, li.querySelector('.resume')!.textContent])).toEqual([
      ['Fix checkout redirect loop', 'can carry on where it left off'],
      ['CSV export for orders', 'history only: the folder is gone'],
      ['Rework the queue', 'history only: its history hasn’t been read yet'],
    ])
    expect(document.querySelectorAll('.set-ws-imported-rows .resume.native')).toHaveLength(1)
    expect(document.querySelectorAll('.set-ws-imported-rows .resume.history')).toHaveLength(2)
  })

  test('the tab only reads the agents’ history: it asks ttyld to import and nothing else', async () => {
    await mount()
    await press('Enter')
    // Every call the tab makes: the scan, the projects, this project's
    // backlog, and the import. No transcript is written or moved.
    expect(ttyld.sent.map(([m, p]) => `${m} ${p.split('&')[0]}`).sort()).toEqual([
      'GET /v1/import/candidates?stream=true',
      'GET /v1/workspaces',
      'GET /v1/workspaces/2/sessions?state=backlog',
      'POST /v1/import',
    ])
  })
})
