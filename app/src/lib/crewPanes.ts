// The Crew view's three panes (Crew graph, Inspected, Runs): how big the two
// side panes are and whether each is open. Kept per workspace so the layout a
// person set up is the one they find again (#1024).
import { useState } from 'react'

export interface CrewPanes {
  /** The Inspected pane's width, px. */
  side: number
  /** The Runs pane's height, px. */
  runs: number
  sideOpen: boolean
  runsOpen: boolean
}

export const PANE_DEFAULT: CrewPanes = { side: 340, runs: 168, sideOpen: true, runsOpen: true }
/** A drag or key never takes a pane below these. */
export const SIDE_MIN = 240
export const RUNS_MIN = 72
/** Room the graph keeps: a drag stops before the Inspected pane takes more than the box less this. */
export const MAIN_MIN_W = 360
/** Keep room for the heading, ten compact graph rows, and the splitter. */
export const MAIN_MIN_H = 384

const key = (workspace: number) => `ttyl.crew.panes.${workspace}`

export const clampSide = (v: number, box = 0) => Math.round(Math.max(SIDE_MIN, Math.min(v, box > 0 ? Math.max(SIDE_MIN, box - MAIN_MIN_W) : 900)))
export const clampRuns = (v: number, box = 0) => Math.round(Math.max(RUNS_MIN, Math.min(v, box > 0 ? Math.max(RUNS_MIN, box - MAIN_MIN_H) : 600)))

export function loadPanes(workspace: number): CrewPanes {
  try {
    const raw = JSON.parse(localStorage.getItem(key(workspace)) ?? 'null') as Partial<CrewPanes> | null
    if (!raw || typeof raw !== 'object') return PANE_DEFAULT
    const num = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : d)
    return {
      side: clampSide(num(raw.side, PANE_DEFAULT.side)),
      runs: clampRuns(num(raw.runs, PANE_DEFAULT.runs)),
      sideOpen: raw.sideOpen !== false,
      runsOpen: raw.runsOpen !== false,
    }
  } catch {
    return PANE_DEFAULT
  }
}

export function usePanes(workspace: number): [CrewPanes, (p: Partial<CrewPanes>) => void] {
  const [at, setAt] = useState(() => ({ workspace, panes: loadPanes(workspace) }))
  // Another workspace: its own layout.
  const panes = at.workspace === workspace ? at.panes : loadPanes(workspace)
  const set = (p: Partial<CrewPanes>) => {
    const next = { ...panes, ...p }
    setAt({ workspace, panes: next })
    try {
      localStorage.setItem(key(workspace), JSON.stringify(next))
    } catch {
      // No storage: the layout lasts until the view closes.
    }
  }
  return [panes, set]
}

/** The least a graph may shrink to before it scrolls instead; below it the 11px card text stops being readable. */
export const FIT_MIN = 0.6

/**
 * The scale that puts a graph of `natural` size whole inside `box`: the smaller
 * of what the width and the height allow, never above 1 (no growing) and never
 * below `FIT_MIN` (past that the box scrolls). An unmeasured box leaves it at 1.
 */
export function fitScale(box: { w: number; h: number }, natural: { w: number; h: number }, min = FIT_MIN): number {
  if (!(box.w > 0) || !(box.h > 0) || !(natural.w > 0) || !(natural.h > 0)) return 1
  return Math.max(min, Math.min(1, box.w / natural.w, box.h / natural.h))
}
