import { afterAll, beforeEach, describe, expect, test } from 'bun:test'
import type { Shell } from './bridge.ts'
import { setAgents, type AgentView } from './agents.ts'
import {
  agentsLine,
  alreadyLabel,
  bringInLabel,
  covers,
  coveringWorkspaces,
  related,
  resumeBadge,
  scopedAlreadyLabel,
  scopedGroups,
  tallyParts,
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
import type { Candidate, ImportedFrom, ImportProgress, ScanView, StreamEvent } from './types.ts'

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

describe('one project’s view of the scan', () => {
  // ttyld 1080 lists every covering project; an older one says only the lowest.
  test('the projects a candidate belongs to, on a new ttyld and an old one', () => {
    expect(coveringWorkspaces(cand('shop', { workspace: 3, workspaces: [3, 7] }))).toEqual([3, 7])
    expect(coveringWorkspaces(cand('shop', { workspace: 3 }))).toEqual([3])
    expect(coveringWorkspaces(cand('shop'))).toEqual([])
    // The second project of two sees itself covered, which `workspace` alone hides.
    expect(covers(cand('shop', { workspace: 3, workspaces: [3, 7] }), 7)).toBe(true)
    expect(covers(cand('shop', { workspace: 3 }), 7)).toBe(false)
  })

  test('a folder is related to one that holds it, sits in it, or is it', () => {
    expect(related('/a/b', '/a/b')).toBe(true)
    expect(related('/a/b/c', '/a/b')).toBe(true)
    expect(related('/a/b', '/a/b/c')).toBe(true)
    expect(related('/a/b', '/a/bc')).toBe(false)
    expect(related('/a/b/', '/a/b')).toBe(true)
    expect(related('', '/a/b')).toBe(false)
    // A project may hold its folder shortened; ttyld reports the full path.
    expect(related('/Users/you/code/shop/web', '~/code/shop')).toBe(true)
    expect(related('/Users/you/code/shop', '~/code/shopping')).toBe(false)
  })

  const scope = { workspace: 7, dirs: ['/Users/you/code/shop', '/Users/you/code/web'] }
  const list = [
    cand('shop', { workspace: 3, workspaces: [3, 7] }),
    cand('site', { workspace: 2, workspaces: [2] }),
    cand('web-admin', { path: '/Users/you/code/web/admin' }),
    cand('notes', { path: '/Users/you/notes' }),
  ]

  test('its own folders first, then the folders around it no project covers', () => {
    const groups = scopedGroups(list, scope)
    expect(groups.map((g) => [g.id, g.rows.map((c) => c.key)])).toEqual([
      ['mine', ['shop']],
      ['nearby', ['web-admin']],
    ])
    expect(groups[0]!.title).toBe('In this project’s folders')
    expect(groups[1]!.note).toBe('Bringing one in adds the folder to this project as well as its sessions.')
  })

  test('an empty group is left out', () => {
    expect(scopedGroups([list[1]!], scope).map((g) => g.id)).toEqual([])
    expect(scopedGroups([list[2]!], scope).map((g) => g.id)).toEqual(['nearby'])
  })

  test('a row this project covers says what ticking it does, not that it becomes a project', () => {
    expect(scopedAlreadyLabel(list[0]!, scope)).toBe('already in this project — ticking it brings in anything new')
    // Another project's folder keeps naming that project.
    expect(scopedAlreadyLabel(list[1]!, scope, new Map([[2, 'site']]))).toBe('already a project: site')
    expect(scopedAlreadyLabel(list[2]!, scope)).toBeNull()
  })

  test('the tab’s button counts folders', () => {
    expect(bringInLabel(2)).toBe('Bring in 2 folders')
    expect(bringInLabel(1)).toBe('Bring in 1 folder')
    expect(bringInLabel(0)).toBe('Bring in')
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

  test('what it left alone, so a reimport doesn’t read as nothing', async () => {
    const done = (o: Partial<ImportProgress>) => progressLine(progress('shop', { state: 'done', workspace: 3, ...o }), new Map([[3, 'shop']]))
    // An older ttyld reports neither, and the line stays as it was.
    expect(done({ added: 4 })).toBe('done: 4 new sessions in shop')
    expect(done({ added: 4, refreshed: 2, unchanged: 11, pending: 1 })).toBe(
      "done: 4 new sessions in shop, 2 refreshed, 11 already here, 1 couldn't be read yet — the next import tries again",
    )
    // Nothing new, and the eleven it correctly left alone are said so.
    expect(done({ added: 0, unchanged: 11 })).toBe('done: 0 new sessions in shop, 11 already here')
    expect(done({ added: 1, left_out: 2 })).toBe('done: 1 new session in shop, 2 left out')
    expect(tallyParts(progress('shop', { state: 'done' }))).toEqual([])
  })

  test('a destination sends the project with each key (#1068)', async () => {
    const { shell, calls } = fakeShell()
    await startImport(shell, ['shop', 'site'], () => {}, () => 7)
    expect(calls).toEqual([['POST', '/v1/import', { projects: [{ key: 'shop', workspace: 7 }, { key: 'site', workspace: 7 }] }]])

    const per = fakeShell()
    await startImport(per.shell, ['shop', 'site'], () => {}, (k) => (k === 'shop' ? 7 : null))
    expect(per.calls).toEqual([['POST', '/v1/import', { projects: [{ key: 'shop', workspace: 7 }, { key: 'site' }] }]])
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

describe('resumable or history-only (#1080)', () => {
  const from = (o: Partial<ImportedFrom> = {}): ImportedFrom => ({ agent: 'claude', folder: '/Users/you/code/shop', last_active: NOW, gone: false, ...o })

  test('each outlook, with the reason it is history only', () => {
    expect(resumeBadge(from({ resume: { kind: 'native' } }))).toEqual({ native: true, label: 'can carry on where it left off' })
    expect(resumeBadge(from({ gone: true, resume: { kind: 'history', why: 'folder_gone' } }))?.label).toBe('history only: the folder is gone')
    expect(resumeBadge(from({ resume: { kind: 'history', why: 'history_pending' } }))?.label).toBe('history only: its history hasn’t been read yet')
    expect(resumeBadge(from({ resume: { kind: 'history', why: 'carried_on' } }))?.label).toBe('history only: a mate already carried it on')
  })

  test('an older ttyld says only that the folder is gone, and nothing is promised without it', () => {
    expect(resumeBadge(from({ gone: true }))?.label).toBe('history only: the folder is gone')
    expect(resumeBadge(from())).toBeNull()
    expect(resumeBadge(null)).toBeNull()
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
