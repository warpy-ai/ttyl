// The import sheet (docs/PROJECTS-PHASE-5.md, 5.5): the projects ttyl found
// in other agents' sessions, which of them to bring in, and how each import
// goes. The session files' candidates come at once and each ACP agent's
// list folds in as a `scan` event; an import's progress comes as `import`
// events.

import { useEffect, useState, useSyncExternalStore } from 'react'
import type { Shell } from './bridge.ts'
import { agentView } from './agents.ts'
import { ago } from './inbox.ts'
import { projectName } from './roster.ts'
import type { Candidate, ImportProgress, ScanView, Unlisted } from './types.ts'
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

/** How a sent import stands: `undefined` progress is one still waiting its turn. */
export function progressLine(p: ImportProgress | undefined, names?: ReadonlyMap<number, string | null>): string {
  if (!p) return t('waiting…')
  if (p.state === 'failed') return t("couldn't import: {error}", { error: p.error ?? t('it failed') })
  if (p.state === 'running') return p.of ? t('importing… {done} of {of}', { done: p.done, of: p.of }) : t('importing…')
  return p.workspace
    ? tn(p.added, 'done: {n} new session in {project}', 'done: {n} new sessions in {project}', { project: projectName(p.workspace, names) })
    : tn(p.added, 'done: {n} new session', 'done: {n} new sessions')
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
 */
export async function startImport(bridge: Shell, keys: string[], taken: (keys: string[]) => void = () => {}): Promise<void> {
  if (!keys.length) return
  follow(bridge)
  const next = new Map(progress)
  for (const k of keys) next.set(k, null)
  changed(next)
  for (let at = 0; at < keys.length; at += PER_REQUEST) {
    const batch = keys.slice(at, at + PER_REQUEST)
    try {
      await bridge.api('POST', '/v1/import', { projects: batch.map((key) => ({ key })) })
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
