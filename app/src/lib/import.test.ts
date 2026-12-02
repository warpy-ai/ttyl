import { afterAll, beforeEach, describe, expect, test } from 'bun:test'
import type { Shell } from './bridge.ts'
import { setAgents, type AgentView } from './agents.ts'
import {
  agentsLine,
  alreadyLabel,
  currentImports,
  importing,
  importLabel,
  isTicked,
  newer,
  progressLine,
  resetImportsForTests,
  rowMeta,
  scanNotes,
  shortPath,
  startImport,
  tickAll,
  tickedKeys,
} from './import.ts'
import { matchPalette, paletteActions, type PaletteHooks } from './palette.ts'
import type { Candidate, ImportProgress, ScanView, StreamEvent } from './types.ts'

const DAY = 86_400_000
const NOW = 1_764_600_000_000

const agent = (id: string, label: string) => ({ id, label }) as AgentView
setAgents([agent('claude', 'Claude Code'), agent('codex', 'Codex'), agent('antigravity', 'Antigravity'), agent('cursor', 'Cursor')])
afterAll(() => setAgents([]))

function cand(key: string, o: Partial<Candidate> = {}): Candidate {
  return {
    key,
    path: `/Users/you/code/${key}`,
    name: key,
    repo: `acme/${key}`,
    agents: [{ agent: 'claude', sessions: 3, recent: 2 }],
    sessions: 3,
    recent: 2,
    last_active: NOW - DAY,
    worktrees: 0,
    workspace: null,
    ticked: true,
    ...o,
  }
}

const view = (o: Partial<ScanView> = {}): ScanView => ({ id: 'scan_1', candidates: [], agents: [], took_ms: 30, truncated: false, ...o })

describe('which candidates are ticked', () => {
  const none = new Map<string, ImportProgress | null>()
  // ttyld ticks one that is new and active in the last 30 days.
  const list = [cand('shop'), cand('site', { workspace: 2, ticked: false }), cand('notes', { recent: 0, ticked: false })]

  test('ttyld’s tick until the owner changes it', () => {
    expect(tickedKeys(list, new Map(), none)).toEqual(['shop'])
    const own = new Map([
      ['shop', false],
      ['notes', true],
    ])
    expect(tickedKeys(list, own, none)).toEqual(['notes'])
    expect(isTicked(list[1]!, own, none)).toBe(false)
  })

  test('⌘A ticks every one, and again unticks them all', () => {
    const all = tickAll(list, new Map(), none)
    expect(tickedKeys(list, all, none)).toEqual(['shop', 'site', 'notes'])
    expect(tickedKeys(list, tickAll(list, all, none), none)).toEqual([])
  })

  test('a candidate an ACP agent adds later starts with ttyld’s tick', () => {
    const own = new Map([['shop', false]])
    expect(tickedKeys([...list, cand('design-system')], own, none)).toEqual(['design-system'])
  })
})

describe('what a row says', () => {
  test('the button counts the ticked', () => {
    expect(importLabel(5)).toBe('Import 5 projects')
    expect(importLabel(1)).toBe('Import 1 project')
    expect(importLabel(0)).toBe('Import')
  })

  test('the agents’ line names each agent with its count', () => {
    const c = cand('shop', {
      agents: [
        { agent: 'claude', sessions: 34, recent: 21 },
        { agent: 'codex', sessions: 3, recent: 2 },
        { agent: 'pi', sessions: 1, recent: 1 },
      ],
    })
    expect(agentsLine(c)).toBe('Claude Code 34 · Codex 3 · pi 1')
  })

  test('“already a project” where one covers it, by its name or number', () => {
    expect(alreadyLabel(cand('site', { workspace: 2 }), new Map([[2, 'site']]))).toBe('already a project: site')
    expect(alreadyLabel(cand('site', { workspace: 3 }), new Map())).toBe('already a project: workspace 3')
    expect(alreadyLabel(cand('shop'))).toBeNull()
  })

  test('the folder, the last 30 days and when it last moved', () => {
    expect(rowMeta(cand('shop', { recent: 21, worktrees: 2 }), NOW)).toBe('~/code/shop · 21 in 30 days · 1d · 2 worktrees')
    // An ACP session with no date.
    expect(rowMeta(cand('shop', { last_active: 0 }), NOW)).toBe('~/code/shop · 2 in 30 days')
    expect(shortPath('/Users/you')).toBe('~')
    expect(shortPath('/opt/work/app')).toBe('/opt/work/app')
  })
})

describe('a streamed scan', () => {
  test('the view with fewer agents still asking is the newer, whichever came first', () => {
    const files = view({ asking: ['antigravity', 'cursor'] })
    const cursor = view({ asking: ['antigravity'] })
    const done = view({ asking: [] })
    expect(newer(files, cursor)).toBe(cursor)
    expect(newer(cursor, files)).toBe(cursor)
    expect(newer(done, cursor)).toBe(done)
    expect(newer(files, undefined)).toBe(files)
  })

  test('quiet lines: who is still asked, who couldn’t list and why, a cut-short list', () => {
    expect(scanNotes(view())).toEqual([])
    expect(scanNotes(view({ asking: ['antigravity'] }))).toEqual(['asking Antigravity…'])
    expect(
      scanNotes(
        view({
          asking: ['antigravity', 'opencode', 'cursor'],
          unlisted: [
            { agent: 'cursor', why: 'signed_out' },
            { agent: 'opencode', why: 'timed_out' },
          ],
          truncated: true,
        }),
      ),
    ).toEqual([
      'asking Antigravity, opencode and Cursor…',
      "Cursor couldn't list its sessions: signed out.",
      "opencode couldn't list its sessions: no answer in time.",
      "The list may be incomplete: a limit ran out or a folder didn't answer.",
    ])
  })
})

/** A shell whose `api` records each call, refuses from call `failFrom` (from 1) on, and whose stream the test drives. */
function fakeShell(failFrom = Infinity) {
  const calls: [string, string, unknown][] = []
  const listeners = new Set<(ev: StreamEvent) => void>()
  const shell = {
    api: async (method: string, path: string, body?: unknown) => {
      calls.push([method, path, body])
      if (calls.length >= failFrom) throw new Error('ttyld is gone')
      return null
    },
    onEvent: (cb: (ev: StreamEvent) => void) => (listeners.add(cb), () => void listeners.delete(cb)),
  } as unknown as Shell
  const send = (progress: ImportProgress) => listeners.forEach((l) => l({ type: 'import', progress }))
  return { shell, calls, send }
}

describe('an import', () => {
  beforeEach(() => resetImportsForTests())

  const progress = (key: string, o: Partial<ImportProgress>): ImportProgress => ({ key, state: 'running', done: 0, of: 0, added: 0, refreshed: 0, ...o })

  test('sends the ticked keys and follows each one’s progress', async () => {
    const { shell, calls, send } = fakeShell()
    const imports = currentImports
    await startImport(shell, ['shop', 'site'])
    expect(calls).toEqual([['POST', '/v1/import', { projects: [{ key: 'shop' }, { key: 'site' }] }]])
    expect(progressLine(imports().get('shop') ?? undefined)).toBe('waiting…')
    expect(importing(imports(), 'shop')).toBe(true)

    send(progress('shop', { workspace: 3, done: 20, of: 64 }))
    expect(progressLine(imports().get('shop') ?? undefined)).toBe('importing… 20 of 64')
    send(progress('shop', { workspace: 3, state: 'done', done: 64, of: 64, added: 61 }))
    expect(progressLine(imports().get('shop') ?? undefined, new Map([[3, 'shop']]))).toBe('done: 61 new sessions in shop')
    expect(importing(imports(), 'shop')).toBe(false)
    send(progress('site', { state: 'failed', error: 'the scan no longer finds that project' }))
    expect(progressLine(imports().get('site') ?? undefined)).toBe("couldn't import: the scan no longer finds that project")
    expect(importing(imports(), 'notes')).toBe(false)
  })

  test('a refused request takes the rows back', async () => {
    const { shell } = fakeShell(1)
    await expect(startImport(shell, ['shop'])).rejects.toThrow('ttyld is gone')
    expect(currentImports().has('shop')).toBe(false)
  })

  test('more than 64 projects go 64 to a request; a refused one takes back its rows and the rest', async () => {
    const keys = Array.from({ length: 150 }, (_, i) => `p${i}`)
    const { shell, calls } = fakeShell(2)
    const taken: string[][] = []

    await expect(startImport(shell, keys, (k) => taken.push(k))).rejects.toThrow('ttyld is gone')

    expect(calls.map(([, , body]) => (body as { projects: unknown[] }).projects.length)).toEqual([64, 64])
    expect(taken).toEqual([keys.slice(0, 64)])
    expect([...currentImports().keys()]).toEqual(keys.slice(0, 64))
  })
})

describe('⌘K', () => {
  test('Import projects… opens the import sheet', () => {
    const calls: string[] = []
    const hooks = new Proxy({} as PaletteHooks, { get: (_t, key) => () => calls.push(String(key)) })
    const all = paletteActions({ mates: [], workspaces: [1], active: 1, commands: [] }, hooks)
    const entry = all.find((a) => a.id === 'import')!
    expect([entry.label, entry.group]).toEqual(['Import projects…', 'Workspaces'])
    expect(matchPalette(all, 'import').map((a) => a.id)).toEqual(['import'])
    entry.run()
    expect(calls).toEqual(['importProjects'])
  })
})
