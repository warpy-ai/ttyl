// The import sheet: the projects ttyl found
// in other agents' sessions, which of them to bring in, and how each import
// goes. The session files' candidates come at once and each ACP agent's
// list folds in as a `scan` event; an import's progress comes as `import`
// events.

import { useEffect, useState, useSyncExternalStore } from 'react'
import type { Shell } from './bridge.ts'
import { agentView } from './agents.ts'
import { ago } from './inbox.ts'
import { projectName } from './roster.ts'
import type { Candidate, ImportedFrom, ImportProgress, ResumeHistoryReason, ScanView, Unlisted } from './types.ts'
import { t, tn } from './i18n/index.ts'

/**
 * The later of two views of one scan: each `scan` event folds in one more
 * agent, so the view with fewer agents still asking is the newer. A tie
 * keeps `a`, the one that just arrived.
 */
export function newer(a: ScanView, b: ScanView | null | undefined): ScanView {
  return b && (b.asking?.length ?? 0) < (a.asking?.length ?? 0) ? b : a
}

/**
 * A streamed scan's view as it fills in; `null` until the files' answer.
 * Each list asks for a scan of its own: ttyld shares the ACP agents' answers
 * among the scans that overlap.
 */
export function useScan(bridge: Shell): { view: ScanView | null; error: string | null } {
  const [view, setView] = useState<ScanView | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    let id: string | null = null
    // An agent can answer before the GET does: its event waits here.
    const early = new Map<string, ScanView>()
    const off = bridge.onEvent((ev) => {
      if (ev?.type !== 'scan') return
      if (id === null) early.set(ev.scan.id ?? '', newer(ev.scan, early.get(ev.scan.id ?? '')))
      else if (ev.scan.id === id) setView((v) => newer(ev.scan, v))
    })
    bridge.api<ScanView>('GET', '/v1/import/candidates?stream=true').then(
      (v) => {
        if (!live) return
        id = v.id ?? ''
        setView(newer(v, early.get(id)))
      },
      (e) => live && setError(String((e as Error).message ?? e)),
    )
    return () => {
      live = false
      off()
    }
  }, [bridge])
  return { view, error }
}

type Imports = ReadonlyMap<string, ImportProgress | null>

/**
 * Whether `c` is ticked: never while its import goes, else the owner's own
 * tick, else ttyld's (new and active in the last 30 days).
 */
export const isTicked = (c: Candidate, own: ReadonlyMap<string, boolean>, imports: Imports): boolean =>
  !importing(imports, c.key) && (own.get(c.key) ?? c.ticked)

/** The ticked candidates' keys, in the list's order: what ⏎ sends. */
export const tickedKeys = (candidates: Candidate[], own: ReadonlyMap<string, boolean>, imports: Imports): string[] =>
  candidates.filter((c) => isTicked(c, own, imports)).map((c) => c.key)

/** Space: flips `c`'s tick, unless its import goes. */
export const flip = (c: Candidate, own: ReadonlyMap<string, boolean>, imports: Imports): ReadonlyMap<string, boolean> =>
  importing(imports, c.key) ? own : new Map(own).set(c.key, !isTicked(c, own, imports))

/** Mod+A: ticks every candidate whose import isn't going, or unticks them all when every one is ticked. */
export function tickAll(candidates: Candidate[], own: ReadonlyMap<string, boolean>, imports: Imports): ReadonlyMap<string, boolean> {
  const free = candidates.filter((c) => !importing(imports, c.key))
  const all = free.every((c) => isTicked(c, own, imports))
  const next = new Map(own)
  for (const c of free) next.set(c.key, !all)
  return next
}

/** The import button: "Import 5 projects". */
export const importLabel = (n: number): string => (n ? tn(n, 'Import {n} project', 'Import {n} projects') : t('Import'))

/** An agent's name, as ttyld's catalog has it. */
const agentName = (id: string): string => agentView(id)?.label ?? id

/** The agents' line, for a row's title and a screen reader: "Claude Code 12 · Codex 3". */
export const agentsLine = (c: Candidate): string => c.agents.map((a) => `${agentName(a.agent)} ${a.sessions}`).join(' · ')

/** "already a project: shop" when a project covers the candidate. */
export function alreadyLabel(c: Candidate, names?: ReadonlyMap<number, string | null>): string | null {
  return c.workspace ? t('already a project: {name}', { name: projectName(c.workspace, names) }) : null
}

/**
 * The same, in a project's own tab: a row this project already covers says
 * what ticking it does, instead of promising a project (#1081, ask 4).
 */
export function scopedAlreadyLabel(c: Candidate, scope: ImportScope, names?: ReadonlyMap<number, string | null>): string | null {
  if (covers(c, scope.workspace)) return t('already in this project — ticking it brings in anything new')
  const others = coveringWorkspaces(c).filter((n) => n !== scope.workspace)
  return others.length ? t('already a project: {name}', { name: projectName(others[0]!, names) }) : null
}

// ---- one project's own view of the scan (#1081) --------------------------

/** The project a tab imports into, and the folders its mates work in. */
export interface ImportScope {
  workspace: number
  /** `dirs` plus what the project's sources resolve to. */
  dirs: string[]
}

/** Every project whose folders resolve to the candidate; older ttyld builds say only the lowest. */
export const coveringWorkspaces = (c: Candidate): number[] => (c.workspaces?.length ? c.workspaces : c.workspace ? [c.workspace] : [])

/** Whether project `n` already covers the candidate. */
export const covers = (c: Candidate, n: number): boolean => coveringWorkspaces(c).includes(n)

/**
 * `a` is `b`, sits inside it, or holds it. Both are shortened first, so a
 * project whose folder reads `~/code/shop` still matches a candidate ttyld
 * reports as `/Users/you/code/shop`.
 */
export function related(a: string, b: string): boolean {
  const [x, y] = [shortPath(a).replace(/\/+$/, ''), shortPath(b).replace(/\/+$/, '')]
  return !!x && !!y && (x === y || x.startsWith(`${y}/`) || y.startsWith(`${x}/`))
}

/** A group of rows in the project's tab. */
export interface ImportGroup {
  id: 'mine' | 'nearby'
  title: string
  note: string
  rows: Candidate[]
}

/**
 * The scan as one project sees it: the candidates its own folders cover,
 * then the folders under or around them that no project covers yet, each
 * offered as "add this folder to the project and bring its sessions in".
 * Both keep the scan's order, newest first.
 */
export function scopedGroups(candidates: Candidate[], scope: ImportScope): ImportGroup[] {
  const mine = candidates.filter((c) => covers(c, scope.workspace))
  const nearby = candidates.filter((c) => !coveringWorkspaces(c).length && scope.dirs.some((d) => related(c.path, d)))
  const groups: ImportGroup[] = []
  if (mine.length)
    groups.push({
      id: 'mine',
      title: t('In this project’s folders'),
      note: t('What other agents ran where this project’s mates work. Bringing one in adds its sessions to this project’s backlog.'),
      rows: mine,
    })
  if (nearby.length)
    groups.push({
      id: 'nearby',
      title: t('Folders around it that no project covers'),
      note: t('Bringing one in adds the folder to this project as well as its sessions.'),
      rows: nearby,
    })
  return groups
}

/** The tab's import button: "Bring in 5 folders". */
export const bringInLabel = (n: number): string => (n ? tn(n, 'Bring in {n} folder', 'Bring in {n} folders') : t('Bring in'))

/** A folder under the home folder as `~/…`. */
export const shortPath = (path: string): string => path.replace(/^\/Users\/[^/]+(?=\/|$)/, '~')

/** The row's second line: folder, the last 30 days and when it last moved. */
export function rowMeta(c: Candidate, now: number): string {
  const parts = [shortPath(c.path), t('{n} in 30 days', { n: c.recent })]
  // An ACP agent's session can come with no date.
  if (c.last_active > 0) parts.push(ago(c.last_active, now))
  if (c.worktrees) parts.push(tn(c.worktrees, '{n} worktree', '{n} worktrees'))
  return parts.join(' · ')
}

/** "Antigravity and Cursor". */
function both(names: string[]): string {
  return names.length < 2 ? (names[0] ?? '') : t('{list} and {last}', { list: names.slice(0, -1).join(', '), last: names.at(-1)! })
}

const WHY: Record<Unlisted['why'], () => string> = {
  signed_out: () => t('signed out'),
  timed_out: () => t('no answer in time'),
  failed: () => t('it failed'),
}

/** The quiet lines over the list: who is still asked, who couldn't list, and a cut-short scan. */
export function scanNotes(v: ScanView): string[] {
  const out: string[] = []
  if (v.asking?.length) out.push(t('asking {agents}…', { agents: both(v.asking.map(agentName)) }))
  for (const u of v.unlisted ?? []) out.push(t("{agent} couldn't list its sessions: {why}.", { agent: agentName(u.agent), why: WHY[u.why]() }))
  if (v.truncated) out.push(t("The list may be incomplete: a limit ran out or a folder didn't answer."))
  return out
}

/**
 * What an ended import left alone, from #1080: the refreshed, the ones
 * already here, and the ones it couldn't read. Empty on an older ttyld,
 * which reports none of them.
 */
export function tallyParts(p: ImportProgress): string[] {
  const out: string[] = []
  // Each form holds for any count in English; pt-BR writes them count-free.
  if (p.refreshed) out.push(t('{n} refreshed', { n: p.refreshed }))
  if (p.unchanged) out.push(t('{n} already here', { n: p.unchanged }))
  if (p.left_out) out.push(t('{n} left out', { n: p.left_out }))
  if (p.pending) out.push(t("{n} couldn't be read yet", { n: p.pending }))
  return out
}

/** How a sent import stands: `undefined` progress is one still waiting its turn. */
export function progressLine(p: ImportProgress | undefined, names?: ReadonlyMap<number, string | null>): string {
  if (!p) return t('waiting…')
  if (p.state === 'failed') return t("couldn't import: {error}", { error: p.error ?? t('it failed') })
  if (p.state === 'running') return p.of ? t('importing… {done} of {of}', { done: p.done, of: p.of }) : t('importing…')
  const head = p.workspace
    ? tn(p.added, 'done: {n} new session in {project}', 'done: {n} new sessions in {project}', { project: projectName(p.workspace, names) })
    : tn(p.added, 'done: {n} new session', 'done: {n} new sessions')
  const rest = tallyParts(p)
  // A pending history isn't lost: the next import of the same project retries it.
  const tail = p.pending ? ` — ${t('the next import tries again')}` : ''
  return rest.length ? `${head}, ${rest.join(', ')}${tail}` : head
}

// ---- resumable or history-only (#1080, ask 5) ---------------------------

const HISTORY_WHY: Record<ResumeHistoryReason, () => string> = {
  folder_gone: () => t('history only: the folder is gone'),
  history_pending: () => t('history only: its history hasn’t been read yet'),
  carried_on: () => t('history only: a mate already carried it on'),
}

/** An imported session's badge: whether a pickup could carry the agent's own conversation on. */
export interface ResumeBadge {
  native: boolean
  label: string
}

/**
 * The badge for an imported session, or `null` when nothing is known: an
 * older ttyld reports only `gone`, and says nothing about the rest.
 */
export function resumeBadge(from: ImportedFrom | null | undefined): ResumeBadge | null {
  if (!from) return null
  const outlook = from.resume ?? (from.gone ? ({ kind: 'history', why: 'folder_gone' } as const) : null)
  if (!outlook) return null
  return outlook.kind === 'native' ? { native: true, label: t('can carry on where it left off') } : { native: false, label: HISTORY_WHY[outlook.why]() }
}

// ---- imports as they go: kept while the sheet is closed ------------------

/** Each candidate's latest progress, by key; `null` once sent, until ttyld says more. */
let progress = new Map<string, ImportProgress | null>()
const listeners = new Set<() => void>()
let following: Shell | null = null

const changed = (next: Map<string, ImportProgress | null>) => {
  progress = next
  for (const l of listeners) l()
}

/** Starts keeping `import` events, once: an import goes on when the sheet closes. */
function follow(bridge: Shell) {
  if (following === bridge) return
  following = bridge
  bridge.onEvent((ev) => {
    if (ev?.type === 'import') changed(new Map(progress).set(ev.progress.key, ev.progress))
  })
}

/** Every candidate's import so far. */
export const currentImports = (): Imports => progress

const subscribe = (l: () => void) => (listeners.add(l), () => void listeners.delete(l))

/** The same, re-rendering as an import moves. */
export function useImports(bridge: Shell): Imports {
  useEffect(() => follow(bridge), [bridge])
  return useSyncExternalStore(subscribe, currentImports)
}

/** Whether a sent import of `key` hasn't ended. */
export const importing = (imports: Imports, key: string): boolean => {
  if (!imports.has(key)) return false
  const p = imports.get(key)
  return !p || p.state === 'running'
}

/** The most projects one `POST /v1/import` names (core/import.rs). */
const PER_REQUEST = 64

/**
 * Sends `keys` to `POST /v1/import`, 64 to a request, and their rows wait
 * for ttyld's progress. `taken` hears the keys of each request ttyld took.
 * A refused request takes back its rows and the rest, and throws.
 *
 * `into` names the project each key goes into (#1068): the project's own tab
 * sends its own number for every row, and a sheet that grows a per-row
 * destination answers per key. Without it ttyld makes a project of its own,
 * as it always has. A folder a project already covers goes to that project
 * whatever is sent (core/import.rs, `import_project`).
 */
export async function startImport(
  bridge: Shell,
  keys: string[],
  taken: (keys: string[]) => void = () => {},
  into: (key: string) => number | null | undefined = () => null,
): Promise<void> {
  if (!keys.length) return
  follow(bridge)
  const next = new Map(progress)
  for (const k of keys) next.set(k, null)
  changed(next)
  for (let at = 0; at < keys.length; at += PER_REQUEST) {
    const batch = keys.slice(at, at + PER_REQUEST)
    try {
      await bridge.api('POST', '/v1/import', {
        projects: batch.map((key) => {
          const workspace = into(key)
          return workspace ? { key, workspace } : { key }
        }),
      })
    } catch (e) {
      const back = new Map(progress)
      for (const k of keys.slice(at)) back.delete(k)
      changed(back)
      throw e
    }
    taken(batch)
  }
}

/** For the tests: forgets every import. */
export function resetImportsForTests() {
  following = null
  changed(new Map())
}
