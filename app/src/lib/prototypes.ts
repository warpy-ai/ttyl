// The Prototypes board (crates/ttyld core/prototypes.rs): pages a project
// tries out side by side, each drawn and changed by the model you pick. This
// keeps the list and the pages being written, and the board's camera.

import { useCallback, useEffect, useState } from 'react'
import type { Bridge } from './bridge.ts'
import type { Place, PrototypeRun, PrototypeState, PrototypeView, StreamEvent } from './types.ts'
import { agentOf, modelHoldIn, modelLabel, offeredAgents, type AgentView } from './agents.ts'
import { t } from './i18n/index.ts'

export interface Board {
  /** Oldest first; `null` until loaded. */
  list: PrototypeView[] | null
  /** The page as far as its run has written it, by prototype. */
  drafts: Record<string, string>
}

const OVER: PrototypeState[] = ['done', 'failed', 'stopped']
export const isOver = (r: PrototypeRun | undefined) => !r || OVER.includes(r.state)

/** The run going on it now. */
export const goingRun = (p: PrototypeView): PrototypeRun | undefined => {
  const last = p.runs.at(-1)
  return isOver(last) ? undefined : last
}

/** The board after `ev`. Another project's prototypes, and other events, change nothing. */
export function applyEvent(b: Board, ev: StreamEvent, workspace: number): Board {
  if (!b.list) return b
  if (ev.type === 'prototype') {
    const p = ev.prototype
    if (p.workspace_id !== workspace) return b
    const at = b.list.findIndex((x) => x.id === p.id)
    const list = at < 0 ? [...b.list, p] : b.list.map((x, i) => (i === at ? p : x))
    return { list, drafts: goingRun(p) ? b.drafts : without(b.drafts, p.id) }
  }
  if (ev.type === 'prototype_removed') return { list: b.list.filter((x) => x.id !== ev.id), drafts: without(b.drafts, ev.id) }
  if (ev.type === 'prototype_draft') {
    const p = b.list.find((x) => x.id === ev.id)
    // A piece of a run that was stopped, or that another one followed.
    if (!p || goingRun(p)?.id !== ev.run) return b
    return { list: b.list, drafts: { ...b.drafts, [ev.id]: (b.drafts[ev.id] ?? '').slice(0, ev.at) + ev.append } }
  }
  return b
}

function without(drafts: Record<string, string>, id: string): Record<string, string> {
  if (!(id in drafts)) return drafts
  const { [id]: _, ...rest } = drafts
  return rest
}

export function usePrototypes(bridge: Bridge, workspace: number) {
  const [board, setBoard] = useState<Board>({ list: null, drafts: {} })
  const [error, setError] = useState<string | null>(null)
  const put = useCallback((ev: StreamEvent) => setBoard((b) => applyEvent(b, ev, workspace)), [workspace])
  useEffect(() => {
    let live = true
    // What arrives while the list is on its way is applied over it.
    let early: StreamEvent[] | null = []
    const load = () => {
      early ??= []
      bridge.api<PrototypeView[]>('GET', `/v1/prototypes?workspace=${workspace}`).then(
        (list) => {
          if (!live) return
          const drafts = Object.fromEntries(list.flatMap((p) => (p.draft ? [[p.id, p.draft]] : [])))
          const events = early ?? []
          early = null
          setError(null)
          setBoard(events.reduce((b, e) => applyEvent(b, e, workspace), { list, drafts } as Board))
        },
        (e) => live && setError(String((e as Error).message ?? e)),
      )
    }
    const off = bridge.onEvent((ev) => {
      if (ev.type !== 'prototype' && ev.type !== 'prototype_removed' && ev.type !== 'prototype_draft') return
      if (early) early.push(ev)
      else put(ev)
    })
    const offConn = bridge.onConnection((up) => up && load())
    load()
    return () => {
      live = false
      off()
      offConn()
    }
  }, [bridge, workspace, put])
  return { ...board, error, put }
}

// ---- words ------------------------------------------------------------

/** Who drew version `n`; a page a mate published has no run. */
export const runOf = (p: PrototypeView, n: number): PrototypeRun | undefined => [...p.runs].reverse().find((r) => r.version === n)

/** ttyld names Claude's own default `claude`; the pickers know it as no model. */
export const toPick = (model: string): string | null => (model === 'claude' ? null : model)
export const fromPick = (model: string | null): string => model ?? 'claude'

/** A model's name on the board: `Opus 5.6`, `Codex · gpt-5.5`, `Claude`. */
export const boardModel = (model: string): string => (model === 'claude' ? 'Claude' : modelLabel(model))

export function stateWord(s: PrototypeState): string {
  switch (s) {
    case 'waiting':
      return t('Waiting for room…')
    case 'thinking':
      return t('Thinking…')
    case 'writing':
      return t('Drawing…')
    case 'checking':
      return t('Checking…')
    case 'fixing':
      return t('Fixing errors…')
    case 'done':
      return t('Done')
    case 'failed':
      return t('Failed')
    case 'stopped':
      return t('Stopped')
  }
}

const MODELS_KEY = 'ttyl.prototype-models'

/** The models picked last for a new prototype, still offered; else the first agent's own default. */
export function lastModels(agents: AgentView[], saved = localStorage.getItem(MODELS_KEY)): string[] {
  let models: unknown = null
  try {
    models = JSON.parse(saved ?? 'null')
  } catch {
    // Not ours: start over.
  }
  const offered = offeredAgents(agents)
  const ok = (Array.isArray(models) ? models : []).filter((m): m is string => typeof m === 'string' && offered.some((a) => a.id === agentOf(toPick(m)).id) && !modelHoldIn(agents, toPick(m)))
  if (ok.length) return ok
  const first = offered[0]?.models[0]
  return [first ? fromPick(first.id) : 'claude']
}
export const saveModels = (models: string[]) => localStorage.setItem(MODELS_KEY, JSON.stringify(models))

export const SIZES = [
  { id: 'desktop', w: 1280, h: 800 },
  { id: 'tablet', w: 820, h: 1180 },
  { id: 'phone', w: 390, h: 844 },
] as const
export type SizeId = (typeof SIZES)[number]['id']
export const sizeName = (id: SizeId) => (id === 'desktop' ? t('Desktop') : id === 'tablet' ? t('Tablet') : t('Phone'))

// ---- the camera -------------------------------------------------------

/** The board seen at `z` with its origin at `x`, `y` on screen. */
export interface Camera {
  x: number
  y: number
  z: number
}

export const MIN_Z = 0.05
export const MAX_Z = 2
const clampZ = (z: number) => Math.min(MAX_Z, Math.max(MIN_Z, z))

/** Zooms to `z`, keeping what is under the point `at` there. */
export function zoomAt(c: Camera, z: number, at: { x: number; y: number }): Camera {
  const to = clampZ(z)
  const k = to / c.z
  return { z: to, x: at.x - (at.x - c.x) * k, y: at.y - (at.y - c.y) * k }
}

export const toBoard = (c: Camera, at: { x: number; y: number }) => ({ x: (at.x - c.x) / c.z, y: (at.y - c.y) / c.z })

/** Shows all of `places`, centred, with room for the labels, the card and the toolbar; never past life size. */
export function fit(places: Place[], view: { w: number; h: number }, room = { x: 48, top: 56, bottom: 96 }): Camera {
  if (!places.length) return { x: view.w / 2, y: view.h / 2, z: 0.5 }
  const x0 = Math.min(...places.map((p) => p.x))
  const y0 = Math.min(...places.map((p) => p.y))
  const x1 = Math.max(...places.map((p) => p.x + p.w))
  const y1 = Math.max(...places.map((p) => p.y + p.h))
  const w = Math.max(1, view.w - 2 * room.x)
  const h = Math.max(1, view.h - room.top - room.bottom)
  const z = Math.min(1, clampZ(Math.min(w / (x1 - x0), h / (y1 - y0))))
  return { z, x: room.x + (w - (x1 - x0) * z) / 2 - x0 * z, y: room.top + (h - (y1 - y0) * z) / 2 - y0 * z }
}

/** Where a new one goes: beside the rightmost, top to top. */
export function beside(places: Place[]): { x: number; y: number; next?: Place } {
  const next = places.reduce<Place | undefined>((a, p) => (!a || p.x + p.w > a.x + a.w ? p : a), undefined)
  return next ? { x: next.x + next.w + GAP, y: next.y, next } : { x: 0, y: 0 }
}
/** ttyld's own gap between two (core/prototypes.rs). */
const GAP = 80

/** Whether any of `p` is on screen, or within half a screen of it. */
export function near(c: Camera, p: Place, view: { w: number; h: number }): boolean {
  const x = p.x * c.z + c.x
  const y = p.y * c.z + c.y
  return x < view.w * 1.5 && x + p.w * c.z > -view.w / 2 && y < view.h * 1.5 && y + p.h * c.z > -view.h / 2
}
