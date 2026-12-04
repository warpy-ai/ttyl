// Whether a long tool call is still doing something. While a tool call is
// open, the live turn (src/activity.ts) sends ttyld a `busy` beat every
// minute, saying whether the tool's processes used CPU since the last one.
// ttyld's watchdog won't treat a mate as stalled while a working tool keeps
// it quiet. A wedged agent with no tool open gets no such pass.
//
// Only processes two or more levels below this worker count: the agent
// itself (one level down) is left out, so a hung agent's idle timers and
// GC don't pass for work. Tools run as its children: bash, cargo, and so on.

import { execFileSync } from 'node:child_process'

/** How often a beat goes out while a tool call is open. */
export const BUSY_EVERY_MS = 60_000
/** The CPU seconds per beat that count as work, well above a sleeper's noise. */
export const MIN_WORK_SECONDS = 1

export interface Proc {
  pid: number
  ppid: number
  /** CPU seconds used so far. */
  cpu: number
}

/** `ps`'s `time` column, `[[dd-]hh:]mm:ss[.cc]`, in seconds. */
export function psSeconds(s: string): number {
  const [d, rest] = s.includes('-') ? s.split('-', 2) : ['0', s]
  const parts = rest.split(':').map(Number)
  let secs = 0
  for (const p of parts) secs = secs * 60 + p
  const total = Number(d) * 86_400 + secs
  return Number.isFinite(total) ? total : 0
}

export function readPs(): Proc[] {
  const out = execFileSync('ps', ['-A', '-o', 'pid=,ppid=,time='], { encoding: 'utf8', timeout: 5_000 })
  const procs: Proc[] = []
  for (const line of out.split('\n')) {
    const [pid, ppid, time] = line.trim().split(/\s+/)
    if (!pid || !ppid || !time) continue
    procs.push({ pid: Number(pid), ppid: Number(ppid), cpu: psSeconds(time) })
  }
  return procs
}

/** CPU seconds of each process at least `minDepth` levels below `root`. */
export function treeCpu(procs: Proc[], root: number, minDepth = 2): Map<number, number> {
  const children = new Map<number, Proc[]>()
  for (const p of procs) {
    const list = children.get(p.ppid)
    if (list) list.push(p)
    else children.set(p.ppid, [p])
  }
  const out = new Map<number, number>()
  const walk = (pid: number, depth: number) => {
    for (const c of children.get(pid) ?? []) {
      if (c.pid === pid) continue
      if (depth >= minDepth) out.set(c.pid, c.cpu)
      walk(c.pid, depth + 1)
    }
  }
  walk(root, 1)
  return out
}

/**
 * A check that says whether the tools below `root` worked since the last
 * call. The first call sets the baseline. A `ps` that fails counts as work,
 * so a missing `ps` can't get a working tool killed.
 */
export function workSampler(root: number = process.pid, ps: () => Proc[] = readPs, min = MIN_WORK_SECONDS): () => boolean {
  let last: Map<number, number> | null = null
  return () => {
    let now: Map<number, number>
    try {
      now = treeCpu(ps(), root)
    } catch {
      return true
    }
    const before = last
    last = now
    if (!before) return false
    let used = 0
    for (const [pid, cpu] of now) used += Math.max(0, cpu - (before.get(pid) ?? 0))
    return used >= min
  }
}
