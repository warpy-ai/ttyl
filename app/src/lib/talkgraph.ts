// The Board's Talk view (H7, frame B3): who talked to whom in a window.
// A line joins two parties (mates, or the Captain as `router`) for each way
// they talked: handing work on, asking, reading a box, or sending work back.
// It comes from what ttyld serves: handoffs in the crew log matched to the
// claim that took them, stored talks, and the talks in flight. Claude,
// Codex and ACP mates are drawn the same.

import type { CrewBoard, CrewEvent } from './crew.ts'
import type { LiveTalk, TalkView } from './types.ts'

/** What a line carries: work handed on, a question, a box read, work sent back. */
export type LineKind = 'handoff' | 'consult' | 'read_box' | 'bounce'
/** The kinds switch: all, handoffs (and bounces), questions, reading. */
export type KindFilter = 'all' | 'handoffs' | 'questions' | 'reading'
/** Every kind the by-kind bars count, in their order. */
export type CountKind = 'handoff' | 'consult' | 'read_box' | 'recall' | 'bounce' | 'ask'

/** One thing said between two parties, for the edge's list. */
export interface Said {
  id: string
  kind: LineKind
  from: string
  to: string
  text: string
  run: string | null
  at: number
  live: boolean
}

export interface Line {
  /** `a b kind`, with `a` < `b`. */
  id: string
  a: string
  b: string
  kind: LineKind
  n: number
  live: boolean
}

export interface TalkGraph {
  /** The parties with a line in the window, the Captain first if it has one. */
  parties: string[]
  lines: Line[]
  said: Said[]
  byKind: [CountKind, number][]
}

const ROUTED = /^router to stage (\S+), queued:/
const HANDED = /^to stage (\S+), queued: ([\s\S]*)$/
const CLAIMED = /^took stage (\S+),/

export const ROUTER = 'router'

/** Which line kinds a filter keeps. */
const KEEPS: Record<KindFilter, LineKind[]> = {
  all: ['handoff', 'consult', 'read_box', 'bounce'],
  handoffs: ['handoff', 'bounce'],
  questions: ['consult'],
  reading: ['read_box'],
}

/** Each handoff in the log, matched to the claim that took it: who gave work to whom. */
export function handoffs(board: CrewBoard, events: CrewEvent[]): Said[] {
  const order = new Map(board.stages.map((s, i) => [s.stage, i]))
  const asc = [...events].sort((a, b) => a.seq - b.seq)
  const at = new Map<string, string>()
  const out: Said[] = []
  asc.forEach((e, i) => {
    if (e.kind !== 'handoff' || !e.run) return
    const routed = ROUTED.exec(e.detail)
    const handed = HANDED.exec(e.detail)
    const stage = routed?.[1] ?? handed?.[1]
    if (!stage) return
    const from = routed ? ROUTER : e.mate_id
    const was = at.get(e.run)
    at.set(e.run, stage)
    const taker = asc.slice(i + 1).find((x) => x.kind === 'claim' && x.run === e.run && CLAIMED.exec(x.detail)?.[1] === stage)
    if (!from || !taker?.mate_id || taker.mate_id === from) return
    const back = was !== undefined && (order.get(stage) ?? Infinity) < (order.get(was) ?? -1)
    out.push({ id: `e${e.seq}`, kind: back ? 'bounce' : 'handoff', from, to: taker.mate_id, text: handed?.[2]?.trim() ?? stage, run: e.run, at: e.at, live: false })
  })
  return out
}

/** The graph of a window: everything said since `since`, kept by `kinds`. */
export function talkGraph(board: CrewBoard, events: CrewEvent[], talks: TalkView[], live: LiveTalk[], since: number, kinds: KindFilter): TalkGraph {
  const stored = new Set(talks.map((x) => x.id))
  const all: Said[] = [
    ...handoffs(board, events),
    ...talks.flatMap((x): Said[] => (x.kind === 'recall' || !x.to_id ? [] : [{ id: x.id, kind: x.kind, from: x.from_id, to: x.to_id, text: x.summary, run: x.run ?? null, at: x.at, live: false }])),
    ...live.flatMap((x): Said[] => (x.kind === 'handoff' || (x.talk_id && stored.has(x.talk_id)) ? [] : [{ id: x.id, kind: x.kind, from: x.from_id, to: x.to_id, text: x.summary, run: x.run ?? null, at: x.started_at, live: x.ended_at === undefined }])),
  ]
  const keep = KEEPS[kinds]
  const said = all.filter((x) => (x.at >= since || x.live) && keep.includes(x.kind)).sort((a, b) => b.at - a.at)
  const lines = new Map<string, Line>()
  for (const x of said) {
    const [a, b] = [x.from, x.to].sort()
    const id = `${a} ${b} ${x.kind}`
    const l = lines.get(id) ?? { id, a: a!, b: b!, kind: x.kind, n: 0, live: false }
    l.n++
    l.live ||= x.live
    lines.set(id, l)
  }
  const parties = [...new Set(said.flatMap((x) => [x.from, x.to]))].sort((p, q) => (p === ROUTER ? -1 : q === ROUTER ? 1 : 0))
  const count = (k: CountKind): number => {
    if (k === 'recall') return talks.filter((x) => x.kind === 'recall' && x.at >= since).length
    if (k === 'ask') return events.filter((e) => e.kind === 'ask' && e.at >= since).length
    return all.filter((x) => x.kind === k && x.at >= since).length
  }
  const byKind = (['handoff', 'consult', 'read_box', 'recall', 'bounce', 'ask'] as CountKind[]).map((k) => [k, count(k)] as [CountKind, number]).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1])
  return { parties, lines: [...lines.values()], said, byKind }
}

/** A line's stroke: thicker the more was said, from 1.5 to 3.5. */
export const strokeOf = (n: number) => Math.min(3.5, 1 + 0.5 * n)

/** Where the graph puts its parties on a 940 by 760 field: the Captain in the middle, the first five mates as the frame does, the rest on a ring. */
export function layout(parties: string[], number: (id: string) => number): Map<string, { x: number; y: number }> {
  const at = new Map<string, { x: number; y: number }>()
  const mates = parties.filter((p) => p !== ROUTER).sort((a, b) => number(a) - number(b))
  if (parties.includes(ROUTER)) at.set(ROUTER, { x: 470, y: 400 })
  const SLOTS = [
    { x: 190, y: 240 },
    { x: 470, y: 120 },
    { x: 760, y: 240 },
    { x: 760, y: 580 },
    { x: 190, y: 580 },
  ]
  if (mates.length <= SLOTS.length) mates.forEach((m, i) => at.set(m, SLOTS[i]!))
  else
    mates.forEach((m, i) => {
      // Clockwise from the upper left, on an ellipse round the Captain.
      const a = Math.PI * (1.25 + (2 * i) / mates.length)
      at.set(m, { x: Math.round(470 + 330 * Math.cos(a)), y: Math.round(380 + 270 * Math.sin(a)) })
    })
  return at
}

/** Lines between the same two parties sit side by side, 7 apart. */
export function offsets(lines: Line[]): Map<string, number> {
  const by = new Map<string, Line[]>()
  for (const l of lines) by.set(`${l.a} ${l.b}`, [...(by.get(`${l.a} ${l.b}`) ?? []), l])
  const out = new Map<string, number>()
  for (const group of by.values()) group.forEach((l, i) => out.set(l.id, (i - (group.length - 1) / 2) * 7))
  return out
}
