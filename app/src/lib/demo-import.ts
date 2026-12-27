// The import sheet's demo: candidates from
// Claude Code, Codex, Gemini CLI and Antigravity. The session files' answer
// comes at once; Cursor answers signed out after 1.5 s and Antigravity
// lists its sessions after 4 s, the newest project among them, above the
// cursor. An import moves along in steps and makes the project, so the
// next scan marks it "already a project".
//
// `?import=project` adds two folders of the demo's first project, `ttyl`:
// the checkout itself, which project 1 already covers, and `ios` under it,
// which no project covers. They are the fixture for Workspace Settings'
// Sessions tab (#1081), whose two groups are exactly those two cases.

import type { Candidate, ImportProgress, ScanView, StreamEvent } from './types.ts'

const HOUR = 3_600_000
const DAY = 24 * HOUR
/** When each ACP agent answers, after the files. */
const CURSOR_MS = 1500
const ANTIGRAVITY_MS = 4000
/** One step of a demo import, and the conversations it goes through. */
const STEP_MS = 700
const PER_STEP = 5

interface Hooks {
  emit(ev: StreamEvent): void
  /** Makes a project on `dir`, named `name`; its number. */
  createWorkspace(name: string, dir: string): number
}

/** `?import=project`: the first project's own folders are among the candidates. */
const scoped = (): boolean => (typeof location === 'undefined' ? false : new URLSearchParams(location.search).get('import') === 'project')

export function createDemoImport({ emit, createWorkspace }: Hooks) {
  /** Projects that cover a candidate, by key: workspace 2 is the demo's `site`, 1 its `ttyl`. */
  const covered = new Map<string, number>([
    ['inode:16777232:5120', 2],
    ['inode:16777232:3301', 1],
  ])
  let scans = 0

  const candidate = (c: Omit<Candidate, 'ticked' | 'workspace' | 'workspaces'>): Candidate => {
    const workspace = covered.get(c.key) ?? null
    // ttyld 1080 lists every covering project; the demo's folders are each in one.
    return { ...c, workspace, workspaces: workspace ? [workspace] : [], ticked: !workspace && c.recent > 0 }
  }

  /** The candidates, newest first: the files' alone, or with Antigravity's sessions. */
  function candidates(now: number, antigravity: boolean): Candidate[] {
    const shopAgents = [
      { agent: 'claude', sessions: 34, recent: 21 },
      { agent: 'codex', sessions: 3, recent: 2 },
      ...(antigravity ? [{ agent: 'antigravity', sessions: 2, recent: 2 }] : []),
    ]
    const list = [
      candidate({
        key: 'inode:16777232:4410',
        path: '/Users/you/code/shop',
        name: 'shop',
        repo: 'acme/shop',
        agents: shopAgents,
        sessions: shopAgents.reduce((n, a) => n + a.sessions, 0),
        recent: shopAgents.reduce((n, a) => n + a.recent, 0),
        last_active: now - 2 * HOUR,
        worktrees: 2,
      }),
      candidate({
        key: 'inode:16777232:7731',
        path: '/Users/you/code/billing-api',
        name: 'billing-api',
        repo: 'acme/billing-api',
        agents: [
          { agent: 'codex', sessions: 12, recent: 9 },
          { agent: 'claude', sessions: 5, recent: 5 },
        ],
        sessions: 17,
        recent: 14,
        last_active: now - 26 * HOUR,
        worktrees: 0,
      }),
      candidate({
        key: 'inode:16777232:5120',
        path: '/Users/you/code/site',
        name: 'site',
        repo: 'acme/site',
        agents: [
          { agent: 'claude', sessions: 18, recent: 6 },
          { agent: 'gemini', sessions: 2, recent: 2 },
        ],
        sessions: 20,
        recent: 8,
        last_active: now - 3 * DAY,
        worktrees: 0,
      }),
      candidate({
        key: 'inode:16777232:9002',
        path: '/Users/you/notes',
        name: 'notes',
        repo: null,
        agents: [{ agent: 'gemini', sessions: 3, recent: 0 }],
        sessions: 3,
        recent: 0,
        last_active: now - 45 * DAY,
        worktrees: 0,
      }),
    ]
    if (scoped())
      list.push(
        candidate({
          key: 'inode:16777232:3301',
          path: '/Users/you/code/ttyl',
          name: 'ttyl',
          repo: 'warpy-ai/ttyl',
          agents: [
            { agent: 'codex', sessions: 9, recent: 7 },
            { agent: 'gemini', sessions: 4, recent: 1 },
          ],
          sessions: 13,
          recent: 8,
          last_active: now - 4 * HOUR,
          worktrees: 1,
        }),
        candidate({
          key: 'inode:16777232:3418',
          path: '/Users/you/code/ttyl/ios',
          name: 'ios',
          repo: null,
          agents: [{ agent: 'claude', sessions: 6, recent: 6 }],
          sessions: 6,
          recent: 6,
          last_active: now - 9 * HOUR,
          worktrees: 0,
        }),
      )
    if (antigravity)
      list.push(
        candidate({
          key: 'inode:16777232:6604',
          path: '/Users/you/code/design-system',
          name: 'design-system',
          repo: 'acme/design-system',
          agents: [{ agent: 'antigravity', sessions: 4, recent: 4 }],
          sessions: 4,
          recent: 4,
          last_active: now - HOUR,
          worktrees: 0,
        }),
      )
    return list.sort((a, b) => b.last_active - a.last_active)
  }

  /** `GET /v1/import/candidates?stream=true`: the files now, each ACP agent after. */
  function scan(): ScanView {
    const id = `scan_demo${++scans}`
    const began = Date.now()
    const view = (asking: string[], cursorDone: boolean, antigravity: boolean): ScanView => ({
      id,
      candidates: candidates(began, antigravity),
      agents: [],
      took_ms: Date.now() - began + 32,
      truncated: false,
      asking,
      unlisted: cursorDone ? [{ agent: 'cursor', why: 'signed_out' }] : [],
    })
    setTimeout(() => emit({ type: 'scan', scan: view(['antigravity'], true, false) }), CURSOR_MS)
    setTimeout(() => emit({ type: 'scan', scan: view([], true, true) }), ANTIGRAVITY_MS)
    return view(['antigravity', 'cursor'], false, false)
  }

  /** `POST /v1/import`: each project in turn, in steps, then its project. */
  function start(keys: string[]) {
    const all = candidates(Date.now(), true)
    let at = 0
    for (const key of keys) {
      const c = all.find((x) => x.key === key)
      if (!c) continue
      const p: ImportProgress = { key, workspace: c.workspace ?? null, state: 'running', done: 0, of: Math.min(c.recent, 100), added: 0, refreshed: 0 }
      const steps = Math.ceil(p.of / PER_STEP)
      at += STEP_MS
      setTimeout(() => {
        p.workspace ??= createWorkspace(c.name, c.path)
        covered.set(key, p.workspace)
        emit({ type: 'import', progress: { ...p } })
      }, at)
      for (let i = 1; i <= steps; i++) {
        at += STEP_MS
        const done = Math.min(p.of, i * PER_STEP)
        setTimeout(() => emit({ type: 'import', progress: { ...p, done, added: done } }), at)
      }
      at += STEP_MS
      setTimeout(() => emit({ type: 'import', progress: { ...p, state: 'done', done: p.of, added: p.of } }), at)
    }
  }

  return {
    api(method: string, path: string, body: unknown): unknown {
      if (method === 'GET' && path.startsWith('/v1/import/candidates')) return scan()
      if (method === 'POST' && path === '/v1/import') {
        const keys = ((body as { projects?: { key: string }[] })?.projects ?? []).map((p) => p.key)
        if (!keys.length) throw new Error('name 1 to 64 projects to import')
        start(keys)
        return null
      }
      throw new Error(`no route ${method} ${path}`)
    },
  }
}
