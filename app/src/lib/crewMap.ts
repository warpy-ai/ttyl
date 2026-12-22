// The crew map editor (#581): a workspace's map file as ttyld reads it
// (`GET /v1/workspaces/{n}/crew/map`), drafts checked without saving
// (`POST .../crew/map/check`), saved (`PUT`) or dropped for the default
// (`DELETE`). ttyld does the validation; this side only writes the text
// back from the form and keeps the draft in step.

import { useCallback, useEffect, useState } from 'react'
import type { Shell } from './bridge.ts'
import type { CrewEdge } from './crew.ts'

export interface CrewSplit {
  subagent: string | null
  helper: string | null
  mate: string | null
}

export interface CrewMapStage {
  stage: string
  role: string
  in: string | null
  out: string | null
  to: CrewEdge[]
  split: CrewSplit
}

export interface CrewMapFile {
  workspace: number
  text: string
  /** The workspace has its own file; otherwise the default map applies. */
  stored: boolean
  /** What `text` parses to; empty when it is invalid. */
  stages: CrewMapStage[]
  error: string | null
  warnings: string[]
  /** The roles a stage may use in this workspace. */
  roles: string[]
  /** When the router posts a stuck note: one of STUCK_AFTER (default `1h`). */
  stuck_after?: string
  /** When the stored file last changed (ms); none for the default map or a draft. */
  edited_at?: number | null
}

export const SPLITS = ['subagent', 'helper', 'mate'] as const

/** The `stuck_after:` values ttyld reads; `1h` is the default. */
export const STUCK_AFTER = ['30m', '1h', '4h', 'off'] as const
export const STUCK_DEFAULT = '1h'

const path = (workspace: number) => `/v1/workspaces/${workspace}/crew/map`

/** One line of the map's YAML subset: no newlines, no surrounding space. */
const flat = (s: string) => s.replace(/\s*\n\s*/g, ' ').trim()

/**
 * The map file for `stages`, in the layout ttyld's parser reads (see
 * crates/ttyld/src/core/crew.rs). Empty optional fields are left out;
 * an empty required one is written empty so ttyld names the problem.
 */
export function mapText(stages: CrewMapStage[], stuckAfter: string = STUCK_DEFAULT): string {
  const out: string[] = []
  if (stuckAfter !== STUCK_DEFAULT && (STUCK_AFTER as readonly string[]).includes(stuckAfter)) out.push(`stuck_after: ${stuckAfter}`)
  out.push('stages:')
  const kv = (indent: number, key: string, value: string | null) => {
    const v = value == null ? '' : flat(value)
    out.push(`${' '.repeat(indent)}${key}:${v ? ` ${v}` : ''}`)
  }
  for (const s of stages) {
    out.push(`  ${flat(s.stage)}:`)
    kv(4, 'role', s.role)
    if (s.in && flat(s.in)) kv(4, 'in', s.in)
    if (s.out && flat(s.out)) kv(4, 'out', s.out)
    const split = SPLITS.filter((k) => s.split[k] && flat(s.split[k]!))
    if (split.length > 0) {
      out.push('    split:')
      for (const k of split) kv(6, k, s.split[k])
    }
    out.push('    to:')
    for (const e of s.to) {
      out.push(`      - stage: ${flat(e.stage)}`)
      if (e.when && flat(e.when)) kv(8, 'when', e.when)
      if (e.guard && flat(e.guard)) kv(8, 'guard', e.guard)
      if (e.bounces != null && Number.isInteger(e.bounces) && e.bounces >= 0) kv(8, 'bounces', String(e.bounces))
    }
  }
  return out.join('\n') + '\n'
}

/** A new stage named after the ones already there, handing to `end`. */
export function newStage(stages: CrewMapStage[], role: string): CrewMapStage {
  let i = stages.length + 1
  while (stages.some((s) => s.stage === `stage${i}`)) i++
  return { stage: `stage${i}`, role, in: null, out: null, to: [{ stage: 'end', when: null, guard: null }], split: { subagent: null, helper: null, mate: null } }
}

/**
 * Renames stage `i`, and every edge that points at it, so a rename never
 * breaks the map. Edges follow only while the old name was unique and the
 * new one is free: a rename that collides with another stage (or two
 * names cleared to "") leaves the edges where they were, so the stages
 * never merge and later keystrokes rename only stage `i`.
 */
export function renameStage(stages: CrewMapStage[], i: number, to: string): CrewMapStage[] {
  const from = stages[i]?.stage
  if (from === undefined || from === to) return stages
  const named = (n: string) => stages.filter((s) => s.stage === n).length
  const follow = named(from) === 1 && named(to) === 0
  return stages.map((s, j) => ({
    ...s,
    stage: j === i ? to : s.stage,
    to: follow ? s.to.map((e) => (e.stage === from ? { ...e, stage: to } : e)) : s.to,
  }))
}

/** Moves item `i` of `list` by `by` places, clamped to the ends. */
export function move<T>(list: T[], i: number, by: number): T[] {
  const j = Math.max(0, Math.min(list.length - 1, i + by))
  if (i === j) return list
  const out = [...list]
  const [x] = out.splice(i, 1)
  out.splice(j, 0, x)
  return out
}

/** The checks a guard can name; anything else stays prose for the people reading the map (`cmd: …` runs a command). */
export const KNOWN_GUARDS = ['pr_open', 'ci_green', 'needs_done'] as const

/** Edit distance, for "did you mean". */
function distance(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, j) => j)
  for (let i = 1; i <= a.length; i++) {
    let prev = row[0]!
    row[0] = i
    for (let j = 1; j <= b.length; j++) {
      const hold = row[j]!
      row[j] = Math.min(row[j]! + 1, row[j - 1]! + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1))
      prev = hold
    }
  }
  return row[b.length]!
}

/** A guard word that is one slip from a real check: `ci_pass` for `ci_green`. */
export interface GuardProblem {
  stage: string
  /** Index of the edge in the stage's `to`. */
  edge: number
  word: string
  suggest: string
  /** The whole guard with the fix applied, when the fix isn't a word swap. */
  fix?: string
  /** The line of the file it is on, when the text has it. */
  line: number | null
}

/**
 * The guard words that nearly name a check but don't: ttyld reads a guard
 * it doesn't know as prose and enforces nothing, so a typo would pass
 * silently. Words that look nothing like a check are plain prose and fine.
 */
export function guardProblems(stages: CrewMapStage[], text = ''): GuardProblem[] {
  const out: GuardProblem[] = []
  const lines = text.split('\n')
  for (const s of stages)
    s.to.forEach((e, edge) => {
      if (!e.guard) return
      // Backticked commands and everything after a `cmd:` are the command's words, not guard names.
      const prose = e.guard.replace(/`[^`]*`/g, ' ').split(/\bcmd\s*:/)[0]!
      // ttyld splits a guard on commas only: `ci_green pr_open` is one unknown word, read as prose.
      for (const clause of prose.split(',').map((c) => c.trim())) {
        const parts = clause.split(/\s+/)
        if (parts.length < 2 || !parts.every((w) => (KNOWN_GUARDS as readonly string[]).includes(w))) continue
        const from = Math.max(0, lines.findIndex((l) => l.trim() === `${s.stage}:`))
        const at = lines.findIndex((l, n) => n >= from && /guard\s*:/.test(l) && l.includes(parts[0]!))
        const suggest = parts.join(', ')
        out.push({ stage: s.stage, edge, word: clause, suggest, fix: e.guard.split(',').map((c) => (c.trim() === clause ? ` ${suggest}` : c)).join(',').trim(), line: at < 0 ? null : at + 1 })
      }
      for (const word of prose.split(/[\s,]+/).filter(Boolean)) {
        if ((KNOWN_GUARDS as readonly string[]).includes(word)) continue
        // One slip away (`ci_gren`), or a snake_case word that starts like a check (`ci_pass`, `pr_merged`): a typo, not prose.
        const head = word.includes('_') ? word.split('_')[0] : null
        const near = KNOWN_GUARDS.map((k) => ({ k, d: distance(word, k), same: head !== null && k.startsWith(`${head}_`) })).sort((a, b) => Number(b.same) - Number(a.same) || a.d - b.d)[0]!
        if ((near.d > 2 && !near.same) || word.length < 4) continue
        // The word's line within this stage's block, not the first stage that has the same slip.
        const from = Math.max(0, lines.findIndex((l) => l.trim() === `${s.stage}:`))
        const at = lines.findIndex((l, n) => n >= from && /guard\s*:/.test(l) && l.includes(word))
        out.push({ stage: s.stage, edge, word, suggest: near.k, line: at < 0 ? null : at + 1 })
      }
    })
  return out
}

/** The line ttyld's error names (`line 12: …`). */
export function errorLine(error: string | null | undefined): number | null {
  const m = /^line (\d+):/.exec(error ?? '')
  return m ? Number(m[1]) : null
}

/** Indexes of stage `i`'s rules that go back to an earlier stage: the rework loops a bounce limit counts. */
export function backEdges(stages: CrewMapStage[], i: number): number[] {
  const at = (n: string) => stages.findIndex((x) => x.stage === n)
  return (stages[i]?.to ?? []).flatMap((e, k) => (at(e.stage) >= 0 && at(e.stage) <= i ? [k] : []))
}

/** The bounce limit stage `i` sets on its rework rules: the one they share, or null when none has one or they differ. */
export function stageBounces(stages: CrewMapStage[], i: number): number | null {
  const vals = backEdges(stages, i).map((k) => stages[i]!.to[k]!.bounces ?? null)
  return vals.length > 0 && vals.every((v) => v === vals[0]) ? vals[0]! : null
}

/** Sets the bounce limit on every rework rule of stage `i`; null clears it. */
export function setStageBounces(stages: CrewMapStage[], i: number, n: number | null): CrewMapStage[] {
  const back = new Set(backEdges(stages, i))
  return stages.map((s, j) => (j === i ? { ...s, to: s.to.map((e, k) => (back.has(k) ? { ...e, bounces: n } : e)) } : s))
}

/** Whether the text has comments a form edit would drop. */
export const hasComments = (text: string) => text.split('\n').some((l) => l.trimStart().startsWith('#'))

/** The workspace's map file, and calls to check, save or reset it. */
export function useCrewMap(bridge: Shell, workspace: number, on = true) {
  const [file, setFile] = useState<CrewMapFile | null>(null)
  const [error, setError] = useState(false)
  const reload = useCallback(async () => {
    try {
      setFile(await bridge.api<CrewMapFile>('GET', path(workspace)))
      setError(false)
    } catch {
      setError(true)
    }
  }, [bridge, workspace])
  useEffect(() => {
    if (!on) return
    setFile(null)
    void reload()
  }, [on, reload])
  const check = useCallback((text: string) => bridge.api<CrewMapFile>('POST', `${path(workspace)}/check`, { text }), [bridge, workspace])
  const save = useCallback(
    async (text: string, baseCard?: string) => {
      const saved = await bridge.api<CrewMapFile>('PUT', path(workspace), baseCard ? { text, base_card: baseCard } : { text })
      setFile(saved)
      return saved
    },
    [bridge, workspace],
  )
  const reset = useCallback(async () => {
    setFile(await bridge.api<CrewMapFile>('DELETE', path(workspace)))
  }, [bridge, workspace])
  return { file, error, reload, check, save, reset, setFile }
}

// ---- map mode, pinned lines, scans (#785, API #783) --------------------------

export type MapMode = 'auto' | 'propose' | 'manual'
export const MAP_MODES: readonly MapMode[] = ['auto', 'propose', 'manual']

/** A line the owner wrote by hand; scans keep it. `key` is `stage.role`, `stage.to.<target>.when` and so on. */
export interface CrewMapPin {
  key: string
  stage: string
  line: string
}

export interface CrewMapSettings {
  mode: MapMode
  pins: CrewMapPin[]
  /** When a trigger or a Rescan last scanned, in ms. */
  scanned_at?: number
  /** The proposal card still open, with the map it holds; a route change from Captain also has the map it was drafted against as `base`. */
  proposal?: { card: string; text: string; base?: string | null } | null
  /** An automatic change, or the route change in `undo_route`, can be undone. */
  can_undo?: boolean
  /** The accepted route change undo puts back, as a line. */
  undo_route?: string | null
}

/** `POST .../crew/map/scan`: the draft, read only. */
export interface CrewMapScan {
  text: string
  changed: boolean
  valid: boolean
  error: string | null
  stages: CrewMapStage[]
  reasons: { stage: string; reason: string }[]
  pinned: CrewMapPin[]
  dropped?: string[]
  note?: string | null
}

export type RescanOutcome = 'applied' | 'proposed' | 'invalid' | 'unchanged'
export type ProposalAnswer = 'accept' | 'edit' | 'not_now'

export type DiffLine = { op: '+' | '-'; text: string }

/**
 * The lines `to` adds and drops against `from`, in order: a longest common
 * subsequence, so a moved line shows as one drop and one add. Blank lines
 * and a trailing newline don't count.
 */
export function lineDiff(from: string, to: string): DiffLine[] {
  const a = from.split('\n').filter((l) => l.trim())
  const b = to.split('\n').filter((l) => l.trim())
  const m = a.length
  const n = b.length
  const lcs: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0))
  for (let i = m - 1; i >= 0; i--) for (let j = n - 1; j >= 0; j--) lcs[i]![j] = a[i] === b[j] ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!)
  const out: DiffLine[] = []
  let i = 0
  let j = 0
  while (i < m && j < n) {
    if (a[i] === b[j]) (i++, j++)
    else if (lcs[i + 1]![j]! >= lcs[i]![j + 1]!) out.push({ op: '-', text: a[i++]! })
    else out.push({ op: '+', text: b[j++]! })
  }
  while (i < m) out.push({ op: '-', text: a[i++]! })
  while (j < n) out.push({ op: '+', text: b[j++]! })
  return out
}

const settingsPath = (workspace: number) => `${path(workspace)}/settings`

/** Settings with what an older ttyld leaves out filled in. */
const settingsOf = (s: CrewMapSettings): CrewMapSettings => ({ ...s, mode: s.mode ?? 'propose', pins: s.pins ?? [], proposal: s.proposal ?? null, can_undo: !!s.can_undo })

/**
 * The Crew map tab's other half (#785): the workspace's map mode and pinned
 * lines, the proposal waiting and whether an automatic change can be undone
 * (both from the settings, however far the router chat has moved on), and a
 * read-only scan for the stages' reasons. `refresh` after the map changes
 * under it.
 */
export function useCrewMapPlan(bridge: Shell, workspace: number, on = true) {
  const [settings, setSettings] = useState<CrewMapSettings | null>(null)
  const [scan, setScan] = useState<CrewMapScan | null>(null)
  const load = useCallback(async () => {
    const [s, d] = await Promise.all([
      bridge.api<CrewMapSettings>('GET', settingsPath(workspace)).catch(() => null),
      bridge.api<CrewMapScan>('POST', `${path(workspace)}/scan`, {}).catch(() => null),
    ])
    if (s) setSettings(settingsOf(s))
    setScan(d && d.text !== undefined ? d : null)
  }, [bridge, workspace])
  useEffect(() => {
    if (!on) return
    setSettings(null)
    setScan(null)
    void load()
    // A card posted or answered meanwhile (a trigger scanned, the router chat answered it).
    return bridge.onEvent?.((ev) => {
      if (ev?.type === 'router_chat' && ev.workspace === workspace && String((ev.message as { state?: string } | undefined)?.state ?? '').startsWith('map_')) void load()
    })
  }, [on, load, bridge, workspace])
  const putSettings = useCallback(
    async (body: { mode?: MapMode; unpin?: string[] }) => {
      setSettings(settingsOf(await bridge.api<CrewMapSettings>('PUT', settingsPath(workspace), body)))
    },
    [bridge, workspace],
  )
  const rescan = useCallback(() => bridge.api<{ outcome: RescanOutcome; card?: string }>('POST', `${path(workspace)}/rescan`, {}), [bridge, workspace])
  const answer = useCallback(
    (card: string, a: ProposalAnswer) => bridge.api<{ state: string; map: CrewMapFile }>('POST', `/v1/workspaces/${workspace}/router/map/${encodeURIComponent(card)}`, { answer: a }),
    [bridge, workspace],
  )
  const undo = useCallback(() => bridge.api<CrewMapFile>('POST', `${path(workspace)}/undo`, {}), [bridge, workspace])
  return { settings, scan, proposal: settings?.proposal ?? null, canUndo: !!settings?.can_undo, undoRoute: settings?.undo_route ?? null, refresh: load, putSettings, rescan, answer, undo }
}
