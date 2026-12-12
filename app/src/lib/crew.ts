// The Crew tab's data (#588): ttyld's per-workspace event log (#559), read
// as a tail first and then after the newest seq, plus the pure parts the
// views share: merging pages, filtering, and the line an event reads as.

import { useEffect, useRef, useState } from 'react'
import type { Shell } from './bridge.ts'
import { t } from './i18n/index.ts'

/** The Crew tab's id among the side panel's tabs. */
export const CREW_TAB = 'crew'

/** One entry of the log (`ttyl_api::CrewEvent`). */
export interface CrewEvent {
  seq: number
  at: number
  kind: string
  mate_id: string | null
  run: string | null
  detail: string
}

/** `GET /v1/crew/debug`, the parts the tab reads. */
export interface CrewTail {
  crew: boolean
  events: CrewEvent[]
  last_seq: number
}

/** `GET /v1/crew/events`. */
export interface CrewPage {
  events: CrewEvent[]
  cursor: number
  more: boolean
}

/** What ttyld writes, in the order the filter lists them. */
export const KINDS = ['handoff', 'claim', 'reply', 'status', 'pr', 'ci', 'merge', 'ask'] as const

/** How many events the tab keeps: the log itself holds 10,000. */
export const KEEP = 500
const TAIL = 200
const POLL_MS = 3000

/** The word on an event's tag. */
export function kindWord(kind: string): string {
  switch (kind) {
    case 'handoff':
      return t('Handoff')
    case 'claim':
      return t('Claim')
    case 'reply':
      return t('Reply')
    case 'status':
      return t('Status')
    case 'pr':
      return t('PR')
    case 'ci':
      return t('CI')
    case 'merge':
      // A noun on the tag: plain 'Merge' is the button's verb in pt-BR.
      return t('Merged')
    case 'ask':
      return t('Ask')
    default:
      return kind
  }
}

/** Folds a page into what is held: by seq, oldest first, the newest `KEEP`. */
export function mergeEvents(held: CrewEvent[], page: CrewEvent[], keep = KEEP): CrewEvent[] {
  if (page.length === 0) return held
  const bySeq = new Map<number, CrewEvent>()
  for (const e of held) bySeq.set(e.seq, e)
  for (const e of page) bySeq.set(e.seq, e)
  const all = [...bySeq.values()].sort((a, b) => a.seq - b.seq)
  return all.length > keep ? all.slice(all.length - keep) : all
}

export interface CrewFilter {
  mate: string | null
  kind: string | null
}

/** Newest first, narrowed to a mate and a kind. */
export function newestFirst(events: CrewEvent[], f: CrewFilter): CrewEvent[] {
  const out = events.filter((e) => (!f.mate || e.mate_id === f.mate) && (!f.kind || e.kind === f.kind))
  return out.reverse()
}

/** The mates that have events, in the order they first appear. */
export function matesIn(events: CrewEvent[]): string[] {
  const seen = new Set<string>()
  for (const e of events) if (e.mate_id) seen.add(e.mate_id)
  return [...seen]
}

/** The kinds that have events, in `KINDS` order. */
export function kindsIn(events: CrewEvent[]): string[] {
  const seen = new Set(events.map((e) => e.kind))
  const known: string[] = KINDS.filter((k) => seen.has(k))
  return [...known, ...[...seen].filter((k) => !known.includes(k))]
}

/**
 * The newest events of a workspace, kept current: a tail on open, then what
 * follows the newest seq, every few seconds while `on`, and right away when
 * the stream says a handoff, merge or message happened. `crew` is null until
 * the first answer, false when Crew is off there (nothing is polled then).
 */
export function useCrewEvents(bridge: Shell, workspace: number, on = true): { events: CrewEvent[]; crew: boolean | null; error: boolean } {
  const [events, setEvents] = useState<CrewEvent[]>([])
  const [crew, setCrew] = useState<boolean | null>(null)
  const [error, setError] = useState(false)
  const last = useRef(0)
  const tailed = useRef(false)
  useEffect(() => {
    if (!on) return
    let live = true
    let timer: ReturnType<typeof setTimeout> | undefined
    let nudge: ReturnType<typeof setTimeout> | undefined
    let busy = false
    // Crew is off: stop polling until the hook is re-armed.
    let stopped = false
    const poll = async () => {
      if (busy) return
      busy = true
      try {
        if (!tailed.current) {
          const tail = await bridge.api<CrewTail>('GET', `/v1/crew/debug?workspace=${workspace}&tail=${TAIL}`)
          if (!live) return
          setCrew(tail.crew)
          if (!tail.crew) {
            stopped = true
            return
          }
          tailed.current = true
          last.current = tail.last_seq
          setEvents((h) => mergeEvents(h, tail.events))
        } else {
          // A long gap can leave more than a page: read on until it is caught up.
          for (let i = 0; i < 5; i++) {
            const page = await bridge.api<CrewPage>('GET', `/v1/crew/events?workspace=${workspace}&after=${last.current}&limit=${TAIL}`)
            if (!live) return
            last.current = Math.max(last.current, page.cursor)
            setEvents((h) => mergeEvents(h, page.events))
            if (!page.more) break
          }
        }
        setError(false)
      } catch {
        if (live) setError(true)
      } finally {
        busy = false
        if (live && !stopped) {
          clearTimeout(timer)
          timer = setTimeout(() => void poll(), POLL_MS)
        }
      }
    }
    last.current = 0
    tailed.current = false
    setEvents([])
    setCrew(null)
    void poll()
    const off = bridge.onEvent((ev) => {
      if (stopped) return
      if (ev.type !== 'handoff' && ev.type !== 'merge' && ev.type !== 'message') return
      // Messages come in bursts: one poll for the lot.
      clearTimeout(nudge)
      nudge = setTimeout(() => void poll(), 250)
    })
    return () => {
      live = false
      clearTimeout(timer)
      clearTimeout(nudge)
      off()
    }
  }, [bridge, workspace, on])
  return { events, crew, error }
}

// ---- Graph (#588): the crew map's stages, who works them, what waits. ----

/** Where a stage's work goes next (`ttyl_api::CrewStageEdge`); `end` is done. */
export interface CrewEdge {
  stage: string
  when?: string | null
  guard?: string | null
}

export interface CrewStageMate {
  mate_id: string
  label: string
  busy: boolean
  run: string | null
}

export interface CrewStage {
  stage: string
  role: string
  mates: CrewStageMate[]
  queued: number
  to?: CrewEdge[]
}

export interface CrewQueued {
  stage: string
  role: string
  /** `rework`, `needs` or `new`. */
  kind: string
  run: string
  from: string
  task: string
  enqueued_at: number
}

/** `GET /v1/crew/debug`, the parts the graph reads. */
export interface CrewBoard {
  crew: boolean
  stages: CrewStage[]
  queue: CrewQueued[]
  warnings: string[]
}

/** The pseudo-stage a `to` rule names for done. */
export const END = 'end'

export interface GraphNode {
  id: string
  x: number
  y: number
  w: number
  h: number
}

export interface GraphEdge {
  from: string
  to: string
  /** SVG path. */
  d: string
  /** Goes back up the map (rework), drawn around the right side. */
  back: boolean
  guard: boolean
  when: string
}

export interface GraphLayout {
  nodes: GraphNode[]
  edges: GraphEdge[]
  width: number
  height: number
}

export const GRAPH_W = 320
const NODE_H = 58
const END_H = 26
const ROW = 92
const GAP = 10
const PAD = 8
/** Room on the right for the edges that go back up. */
const BACK = 26

/**
 * Lays the map out top to bottom: each stage on the row of its shortest
 * path from the first stage (stages nothing reaches go after), `end` last
 * when a rule names it. Edges down one row are curves, edges that skip rows
 * go around the left side, and edges back up or across around the right,
 * one lane each.
 */
export function layoutGraph(stages: CrewStage[]): GraphLayout {
  const names = stages.map((s) => s.stage)
  const known = new Set(names)
  const depth = new Map<string, number>()
  if (names.length > 0) {
    depth.set(names[0], 0)
    const todo = [names[0]]
    while (todo.length > 0) {
      const at = todo.shift()!
      const s = stages.find((x) => x.stage === at)!
      for (const e of s.to ?? []) {
        if (!known.has(e.stage) || depth.has(e.stage)) continue
        depth.set(e.stage, depth.get(at)! + 1)
        todo.push(e.stage)
      }
    }
  }
  let deepest = Math.max(-1, ...depth.values())
  for (const n of names) if (!depth.has(n)) depth.set(n, ++deepest)
  const hasEnd = stages.some((s) => (s.to ?? []).some((e) => e.stage === END)) && !known.has(END)
  if (hasEnd) depth.set(END, deepest + 1)

  const rows = new Map<number, string[]>()
  for (const [n, d] of depth) rows.set(d, [...(rows.get(d) ?? []), n])
  const inner = GRAPH_W - PAD - BACK
  const nodes: GraphNode[] = []
  for (const [d, row] of [...rows].sort((a, b) => a[0] - b[0])) {
    const w = Math.min(210, (inner - PAD - GAP * (row.length - 1)) / row.length)
    const span = w * row.length + GAP * (row.length - 1)
    const left = PAD + (inner - PAD - span) / 2
    row.forEach((id, i) => {
      const end = id === END && hasEnd
      const h = end ? END_H : NODE_H
      const ew = end ? Math.min(w, 72) : w
      nodes.push({ id, x: left + i * (w + GAP) + (w - ew) / 2, y: PAD + d * ROW + (NODE_H - h) / 2, w: ew, h })
    })
  }
  const at = new Map(nodes.map((n) => [n.id, n]))
  const edges: GraphEdge[] = []
  let lane = 0
  let left = 0
  const minX = Math.min(...nodes.map((n) => n.x))
  for (const s of stages) {
    const a = at.get(s.stage)!
    for (const e of s.to ?? []) {
      const b = at.get(e.stage)
      if (!b) continue
      const base = { from: s.stage, to: e.stage, guard: !!e.guard, when: e.when ?? '' }
      const da = depth.get(s.stage)!
      const db = depth.get(e.stage)!
      if (db > da + 1) {
        // Skips a row: around the left side, clear of the stages between.
        const x = Math.max(2, minX - 8 - left++ * 7)
        const y1 = a.y + a.h / 2
        const y2 = b.y + b.h / 2
        edges.push({ ...base, back: false, d: `M${r(a.x)},${r(y1)} H${r(x)} V${r(y2)} H${r(b.x)}` })
      } else if (db > da) {
        const x1 = a.x + a.w / 2
        const y1 = a.y + a.h
        const x2 = b.x + b.w / 2
        const y2 = b.y
        const m = (y1 + y2) / 2
        edges.push({ ...base, back: false, d: `M${r(x1)},${r(y1)} C${r(x1)},${r(m)} ${r(x2)},${r(m)} ${r(x2)},${r(y2)}` })
      } else {
        const x = inner + 6 + lane++ * 7
        const y1 = a.y + a.h / 2
        const y2 = b.y + b.h / 2 + (b === a ? 0 : 6)
        edges.push({ ...base, back: true, d: `M${r(a.x + a.w)},${r(y1)} H${r(x)} V${r(y2)} H${r(b.x + b.w)}` })
      }
    }
  }
  const bottom = Math.max(0, ...nodes.map((n) => n.y + n.h))
  return { nodes, edges, width: GRAPH_W, height: bottom + PAD }
}

const r = (n: number) => Math.round(n * 10) / 10

/** One stage's dots: busy mates' runs, then what waits in its queue. */
export function stageRuns(stage: CrewStage, queue: CrewQueued[]): { run: string; queued: boolean; rework: boolean }[] {
  const out: { run: string; queued: boolean; rework: boolean }[] = []
  const seen = new Set<string>()
  for (const m of stage.mates) {
    if (!m.busy || !m.run || seen.has(m.run)) continue
    seen.add(m.run)
    out.push({ run: m.run, queued: false, rework: false })
  }
  for (const q of queue) {
    if (q.stage !== stage.stage) continue
    out.push({ run: q.run, queued: true, rework: q.kind === 'rework' })
  }
  return out
}

/**
 * The crew map's stages and queues, kept current while `on`: every few
 * seconds, and soon after a handoff, merge or message. Stops when Crew is off.
 */
export function useCrewBoard(bridge: Shell, workspace: number, on = true): { board: CrewBoard | null; error: boolean } {
  const [board, setBoard] = useState<CrewBoard | null>(null)
  const [error, setError] = useState(false)
  useEffect(() => {
    if (!on) return
    let live = true
    let timer: ReturnType<typeof setTimeout> | undefined
    let nudge: ReturnType<typeof setTimeout> | undefined
    let busy = false
    let stopped = false
    const poll = async () => {
      if (busy) return
      busy = true
      try {
        const d = await bridge.api<CrewBoard>('GET', `/v1/crew/debug?workspace=${workspace}&tail=1`)
        if (!live) return
        setBoard(d)
        setError(false)
        if (!d.crew) stopped = true
      } catch {
        if (live) setError(true)
      } finally {
        busy = false
        if (live && !stopped) {
          clearTimeout(timer)
          timer = setTimeout(() => void poll(), POLL_MS)
        }
      }
    }
    setBoard(null)
    void poll()
    const off = bridge.onEvent((ev) => {
      if (stopped) return
      if (ev.type !== 'handoff' && ev.type !== 'merge' && ev.type !== 'message') return
      clearTimeout(nudge)
      nudge = setTimeout(() => void poll(), 250)
    })
    return () => {
      live = false
      clearTimeout(timer)
      clearTimeout(nudge)
      off()
    }
  }, [bridge, workspace, on])
  return { board, error }
}
