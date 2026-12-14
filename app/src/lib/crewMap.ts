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
    async (text: string) => {
      const saved = await bridge.api<CrewMapFile>('PUT', path(workspace), { text })
      setFile(saved)
      return saved
    },
    [bridge, workspace],
  )
  const reset = useCallback(async () => {
    setFile(await bridge.api<CrewMapFile>('DELETE', path(workspace)))
  }, [bridge, workspace])
  return { file, error, reload, check, save, reset }
}
