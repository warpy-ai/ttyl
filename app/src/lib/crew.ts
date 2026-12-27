// The Crew tab's data (#588): ttyld's per-workspace event log (#559), read
// as a tail first and then after the newest seq, plus the pure parts the
// views share: merging pages, filtering, and the line an event reads as.

import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { Shell } from './bridge.ts'
import type { CrewFeed, FeedHeldCount, FeedItem } from './types.ts'
import { KNOWN_GUARDS } from './crewMap.ts'
import { t, tn } from './i18n/index.ts'

/** The Crew tab's id among the side panel's tabs. */
export const CREW_TAB = 'crew'

/** The Crew tab's views, in the order its control lists them. */
/** The router chat left them for its own panel (#663, views/Window.tsx). */
export const CREW_VIEWS = ['graph', 'lanes', 'stream', 'feed'] as const
export type CrewView = (typeof CREW_VIEWS)[number]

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
/** What the log itself holds, for the Stream's footer. */
export const LOG_KEEP = 10_000
const TAIL = 200
const POLL_MS = 3000
/** How often the tab asks ttyld again, in seconds, for "Trying again every 3 seconds". */
export const POLL_SECONDS = POLL_MS / 1000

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
  run?: string | null
}

/** The kind the filter and the tag go by: a claim that ended, was lost or went back to its queue is still a claim. */
export function kindFamily(kind: string): string {
  return kind.startsWith('claim') || kind.startsWith('wait') || kind === 'requeue' ? 'claim' : kind
}

/** Newest first, narrowed to a mate, a kind and a run. */
export function newestFirst(events: CrewEvent[], f: CrewFilter): CrewEvent[] {
  const out = events.filter((e) => (!f.mate || e.mate_id === f.mate) && (!f.kind || kindFamily(e.kind) === f.kind) && (!f.run || e.run === f.run))
  return out.reverse()
}

/** The mates that have events, in the order they first appear. */
export function matesIn(events: CrewEvent[]): string[] {
  const seen = new Set<string>()
  for (const e of events) if (e.mate_id) seen.add(e.mate_id)
  return [...seen]
}

/** The runs that have events, newest first. */
export function runsIn(events: CrewEvent[]): string[] {
  const out: string[] = []
  for (let i = events.length - 1; i >= 0; i--) {
    const r = events[i]!.run
    if (r && !out.includes(r)) out.push(r)
  }
  return out
}

/** The kinds that have events, in `KINDS` order. */
export function kindsIn(events: CrewEvent[]): string[] {
  const seen = new Set(events.map((e) => kindFamily(e.kind)))
  const known: string[] = KINDS.filter((k) => seen.has(k))
  return [...known, ...[...seen].filter((k) => !known.includes(k))]
}

/** The signal a stream row's tag and dot take (C4): a handoff violet, sent back orange, the Captain's route cyan, a reply in body ink, the rest dim. */
export type TagTone = 'done' | 'error' | 'ask' | 'route' | 'handoff' | 'bounce' | 'body' | 'dim'

/** What a stream row's tag says, and its colour; `back` is a handoff up the map (`streamMoves`). */
export function tagOf(e: CrewEvent, back = false): { word: string; tone: TagTone } {
  switch (e.kind) {
    case 'claim_lost':
    case 'claim_refused':
      return { word: t('Claim'), tone: 'error' }
    case 'requeue':
      return { word: t('Rework'), tone: 'bounce' }
    case 'ci':
      // ttyld writes `o/r#614 passing`, `failing: Bar.test.tsx` or `running`.
      return { word: t('CI'), tone: /\b(failing|failed|red)\b/i.test(e.detail) ? 'error' : /\b(passing|passed|green)\b/i.test(e.detail) ? 'done' : 'dim' }
    case 'ask':
      return { word: kindWord('ask'), tone: 'ask' }
    case 'merge':
      return { word: kindWord('merge'), tone: /^merged\b/i.test(e.detail) ? 'done' : 'dim' }
    case 'handoff':
      return { word: kindWord('handoff'), tone: !e.mate_id ? 'route' : back ? 'bounce' : 'handoff' }
    case 'reply':
      return { word: kindWord('reply'), tone: 'body' }
    case 'pr':
      return { word: kindWord('pr'), tone: 'route' }
    case 'lane_clash':
      return { word: t('Clash'), tone: 'ask' }
    default:
      return { word: kindWord(kindFamily(e.kind)), tone: 'dim' }
  }
}

/** Where a mate's handoff went, for the Stream's arrow: the mate that took it there, and whether it went back up the map. */
export interface StreamMove {
  to: string | null
  back: boolean
}

/**
 * Each mate's handoff by seq: `back` when its run had already been claimed at
 * the stage it went to; `to` is the mate that claimed it there next, else the
 * one that held that stage of the run before (a rework is offered to it first).
 */
export function streamMoves(events: CrewEvent[]): Map<number, StreamMove> {
  const byRun = new Map<string, { seq: number; stage: string; mate: string | null }[]>()
  for (const e of events) {
    const m = e.kind === 'claim' && e.run ? CLAIM.exec(e.detail) : null
    if (m) byRun.set(e.run!, [...(byRun.get(e.run!) ?? []), { seq: e.seq, stage: m[1]!, mate: e.mate_id }])
  }
  const out = new Map<number, StreamMove>()
  for (const e of events) {
    const stage = e.kind === 'handoff' && e.mate_id && e.run ? STAGE_OF_HANDOFF.exec(e.detail)?.[1] : undefined
    if (!stage) continue
    const there = (byRun.get(e.run!) ?? []).filter((c) => c.stage === stage).sort((a, b) => a.seq - b.seq)
    const before = there.filter((c) => c.seq < e.seq)
    const next = there.find((c) => c.seq > e.seq)
    out.set(e.seq, { to: next?.mate ?? before[before.length - 1]?.mate ?? null, back: before.length > 0 })
  }
  return out
}

/** Events with the same minute, newest first, for the Stream to show the time once. */
export interface MinuteGroup {
  minute: number
  at: number
  events: CrewEvent[]
}

export function minuteGroups(rows: CrewEvent[]): MinuteGroup[] {
  const out: MinuteGroup[] = []
  for (const e of rows) {
    const minute = Math.floor(e.at / 60_000)
    const last = out[out.length - 1]
    if (last && last.minute === minute) last.events.push(e)
    else out.push({ minute, at: e.at, events: [e] })
  }
  return out
}

/**
 * The newest events of a workspace, kept current: a tail on open, then what
 * follows the newest seq, every few seconds while `on`, and right away when
 * the stream says a handoff, merge or message happened. `crew` is null until
 * the first answer, false when Crew is off there (nothing is polled then).
 */
export function useCrewEvents(bridge: Shell, workspace: number, on = true): { events: CrewEvent[]; crew: boolean | null; error: boolean; retry(): void } {
  const [events, setEvents] = useState<CrewEvent[]>([])
  const [crew, setCrew] = useState<boolean | null>(null)
  const [error, setError] = useState(false)
  const last = useRef(0)
  const tailed = useRef(false)
  const again = useRef(() => {})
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
    again.current = () => void poll()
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
  return { events, crew, error, retry: () => again.current() }
}

// ---- Graph (#588): the crew map's stages, who works them, what waits. ----

/** Where a stage's work goes next (`ttyl_api::CrewStageEdge`); `end` is done. */
export interface CrewEdge {
  stage: string
  when?: string | null
  guard?: string | null
  /** Times a run may come back along this edge before the router posts a note. */
  bounces?: number | null
}

export interface CrewStageMate {
  mate_id: string
  label: string
  busy: boolean
  run: string | null
  /** Lanes it has open and how many hold a claim; ttyld doesn't send these yet, so the card falls back to busy or idle. */
  lanes?: { open: number; busy: number }
}

export interface CrewStage {
  stage: string
  role: string
  mates: CrewStageMate[]
  queued: number
  to?: CrewEdge[]
  /** The owner held the stage (#948): it hands nothing out until released. */
  held?: boolean
  held_at?: number
  held_by?: string
}

/** A claim a mate holds (`leases` of `GET /v1/crew/debug`): one per lane at work. */
export interface CrewLease {
  stage: string
  run: string
  /** `run` as a person reads it (`#613`); ttyld sets it (#874). */
  run_tag?: string
  mate_id: string
  epoch?: number
  /** When the lease runs out (ms), if nothing renews it. */
  lease_until?: number
  /** The task held, and when the claim was taken (ms); an older ttyld leaves them out. */
  task?: string
  claimed_at?: number
  /** What the task waits on; its mate is free meanwhile and the lease doesn't run out. */
  wait?: CrewWait
}

export interface CrewWait {
  /** `owner`, `merge`, `ci`, `tasks` or `time`. */
  on: string
  note: string
  since: number
  /** When it goes on whatever happens (ms), for `tasks` and `time`. */
  until?: number
}

/** What a waiting task waits on, in words; `on` is a lease's `wait.on` or a run's `waiting_…` state without its prefix. */
export function waitWords(on: string): string {
  switch (on) {
    case 'owner':
      return t('Waiting on you')
    case 'merge':
      return t('Waiting on a merge')
    case 'ci':
      return t('Waiting on CI')
    case 'tasks':
      return t('Waiting on other tasks')
    default:
      return t('Waiting for a set time')
  }
}

/** A task of a stage handoff (`tasks` of `GET /v1/crew/debug`): one that waits on others, is blocked, or is one of those they need. */
export interface CrewTask {
  id: string
  run: string
  /** `run` as a person reads it. */
  run_tag?: string
  stage: string
  /** `waiting`, `ready`, `claimed`, `completed`, `failed`, `blocked` or `canceled`. */
  state: string
  /** Ids of the tasks it waits on. */
  needs: string[]
  /** `needs_failed` or `blocked`. */
  block_kind?: string | null
  block_reason?: string | null
  task: string
}

/** Every run a busy mate has in a stage: the one it was last handed, then each claim it holds there (a mate with lanes has several). */
export function stageMateRuns(stage: CrewStage, m: CrewStageMate, leases: CrewLease[] = []): string[] {
  if (!m.busy) return []
  const runs = [...(m.run ? [m.run] : []), ...leases.filter((l) => l.stage === stage.stage && l.mate_id === m.mate_id).map((l) => l.run)]
  return [...new Set(runs)]
}

export interface CrewQueued {
  stage: string
  role: string
  /** `rework`, `needs` or `new`. */
  kind: string
  run: string
  run_tag?: string
  from: string
  task: string
  enqueued_at: number
  /** The mate offered the work first, and until when (ms). */
  prefer?: string | null
  prefer_until?: number | null
}

/** `GET /v1/crew/debug`, the parts the graph reads. */
export interface CrewBoard {
  crew: boolean
  stages: CrewStage[]
  queue: CrewQueued[]
  /** The claims held now; a mate with several lanes shows one per run. */
  leases?: CrewLease[]
  /** Tasks that wait on others or are blocked, and the ones they wait on. */
  tasks?: CrewTask[]
  /** The owner's `TTYL_MAX_RUNNING`, once ttyld sends it; the Lanes header reads "· MAX_RUNNING 9" from it. */
  max_running?: number
  /** What the crew did since local midnight (`?since=`): the Captain's and Done's counts. An older ttyld leaves it out. */
  today?: CrewToday
  warnings: string[]
}

/** `today` of `GET /v1/crew/debug?since=`: runs the Captain routed in, results mates returned, PRs merged. */
export interface CrewToday {
  since: number
  routed: number
  returned: number
  merged: number
}

/** Local midnight before `now`, where "today" starts. */
export function midnight(now = Date.now()): number {
  return new Date(now).setHours(0, 0, 0, 0)
}

/** The pseudo-stage a `to` rule names for done. */
export const END = 'end'

/** The graph's two nodes beside the stages: the Captain, who routes runs in and gets results back, and you, whom mates ask. */
export const CAPTAIN = '@captain'
export const YOU = '@you'

/** What a line of the graph carries: a run the Captain routed in, one stage handing to the next, a result back to the Captain, a run sent back, a mate asking you. */
export type EdgeKind = 'route' | 'handoff' | 'result' | 'bounce' | 'ask'
export const EDGE_KINDS: readonly EdgeKind[] = ['route', 'handoff', 'result', 'bounce', 'ask']

/** The lines to the Captain and You nodes: stages the Captain routed runs into, stages that returned results, stages whose mates wait on you. */
export interface GraphEnds {
  routes: string[]
  results: string[]
  asks: string[]
}

export interface GraphNode {
  id: string
  x: number
  y: number
  w: number
  h: number
}

export interface GraphEdge {
  /** Unique among the edges: two rules can join the same stages. */
  key: string
  from: string
  to: string
  /** SVG path. */
  d: string
  /** Goes back up the map (rework), drawn around the right side. */
  back: boolean
  kind: EdgeKind
  guard: boolean
  when: string
  /** The guard's name, `''` when none. */
  guardName: string
  /** Where the full view (C2) writes the rule beside the edge. */
  label: { x: number; y: number; anchor: 'start' | 'end' }
}

export interface GraphLayout {
  nodes: GraphNode[]
  edges: GraphEdge[]
  width: number
  height: number
}

/** The side tab's map (C10): 238 px stages with room for two lanes on each side. */
export const GRAPH_W = 296
const NODE_H = 50
const END_H = 26
const ROW = 64
const GAP = 10
const PAD = 8
/** Room under the last row. */
const FOOT = 10
/** Room on the right for the edges that go back up. */
const BACK = 26
/** How far apart lanes, and the ports where edges meet a stage's side, are drawn. */
const LANE = 8
const PORT = 12

/** Room and sizes for `layoutGraph`: the side tab's by default; the full view (C2) is wider and leaves room for rule labels. */
export interface GraphSize {
  width: number
  /** Room left of the stages, for the rules of edges that skip rows. */
  left: number
  /** Room right of the back lanes, for the rules of edges that go back up. */
  right: number
  /** The widest a stage gets. */
  node: number
  row: number
  /** A stage's height; the full view's cards carry a lanes line and a row of dots. */
  h?: number
}

const SIDE: GraphSize = { width: GRAPH_W, left: 16, right: 0, node: 238, row: ROW }
/** The full view's map (C2). */
export const FULL_GRAPH: GraphSize = { width: 860, left: 190, right: 150, node: 430, row: 102, h: 62 }
/** The full map laid out for the width it gets, so its text stays at its own size instead of shrinking with the drawing. */
export function fullGraphAt(width: number): GraphSize {
  const w = Math.max(520, Math.min(FULL_GRAPH.width, Math.floor(width)))
  const k = w / FULL_GRAPH.width
  return { ...FULL_GRAPH, width: w, left: Math.round(FULL_GRAPH.left * k), right: Math.round(FULL_GRAPH.right * k) }
}

/**
 * Lays the map out top to bottom: each stage on the row of its shortest
 * path from the first stage (stages nothing reaches go after), `end` last
 * when a rule names it. Edges down one row are straight (curves when the
 * stages sit apart), edges that skip rows go around the left side, and edges
 * back up or across around the right, one lane each, the shortest innermost.
 * Where several meet one side of a stage they spread out, 12 px apart, the
 * innermost lane highest. Every arrow stops a pixel short of its stage.
 */
export function layoutGraph(stages: CrewStage[], size: GraphSize = SIDE, ends?: GraphEnds): GraphLayout {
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
  // A stage sits below every stage that feeds it forward (longest path), so a shortcut like triage → implement skips a row on the left instead of sharing plan's. Edges that close a cycle are back edges and don't count.
  if (names.length > 0) {
    const state = new Map<string, 1 | 2>()
    const post: string[] = []
    const preds = new Map<string, string[]>()
    const visit = (n: string) => {
      state.set(n, 1)
      for (const e of stages.find((x) => x.stage === n)?.to ?? []) {
        if (!known.has(e.stage) || state.get(e.stage) === 1) continue
        preds.set(e.stage, [...(preds.get(e.stage) ?? []), n])
        if (!state.has(e.stage)) visit(e.stage)
      }
      state.set(n, 2)
      post.push(n)
    }
    visit(names[0])
    for (const n of post.reverse()) depth.set(n, Math.max(0, ...(preds.get(n) ?? []).map((p) => depth.get(p)! + 1)))
  }
  let deepest = Math.max(-1, ...depth.values())
  for (const n of names) if (!depth.has(n)) depth.set(n, ++deepest)
  const hasEnd = stages.some((s) => (s.to ?? []).some((e) => e.stage === END)) && !known.has(END)
  if (hasEnd) depth.set(END, deepest + 1)
  // The Captain and You sit on a row of their own above the first stage.
  if (ends) {
    for (const [n, d] of depth) depth.set(n, d + 1)
    depth.set(CAPTAIN, 0)
    depth.set(YOU, 0)
  }

  const rows = new Map<number, string[]>()
  for (const [n, d] of depth) rows.set(d, [...(rows.get(d) ?? []), n])
  const inner = size.width - size.right - PAD - BACK
  // With the Captain's lines, a little room on the left for them to come round.
  const first = size.left + PAD + (ends ? 14 : 0)
  const nodes: GraphNode[] = []
  for (const [d, row] of [...rows].sort((a, b) => a[0] - b[0])) {
    const w = Math.min(size.node, (inner - first - GAP * (row.length - 1)) / row.length)
    const span = w * row.length + GAP * (row.length - 1)
    const left = first + (inner - first - span) / 2
    row.forEach((id, i) => {
      const end = id === END && hasEnd
      const nodeH = size.h ?? NODE_H
      // Done carries its merged count once ttyld sends it: a stage-sized card, narrower.
      const h = end && !ends ? END_H : nodeH
      const ew = end ? Math.min(w, ends ? 160 : 76) : w
      nodes.push({ id, x: left + i * (w + GAP) + (w - ew) / 2, y: PAD + d * size.row + (nodeH - h) / 2, w: ew, h })
    })
  }
  const at = new Map(nodes.map((n) => [n.id, n]))
  const edges: GraphEdge[] = []
  const minX = Math.min(...nodes.map((n) => n.x))
  // Every rule with both ends on the map, and how many rows it goes down (none or less: back up).
  const rules = stages.flatMap((s) => (s.to ?? []).flatMap((e) => (at.has(e.stage) ? [{ s, e, span: depth.get(e.stage)! - depth.get(s.stage)! }] : [])))
  type Rule = (typeof rules)[number]
  const skipping = rules.filter((x) => x.span > 1).sort((p, q) => p.span - q.span)
  const going = rules.filter((x) => x.span <= 0).sort((p, q) => q.span - p.span)
  const laneOf = new Map<Rule, number>([...skipping.map((x, i) => [x, i] as const), ...going.map((x, i) => [x, i] as const)])
  // Ports: each edge's place on the side of the stage it leaves and the one it reaches, counted per side in lane order.
  const sides = new Map<string, number>()
  const slots = new Map<Rule, [number, number]>()
  for (const [way, list] of [['left', skipping], ['right', going]] as const)
    for (const x of list) {
      const take = (id: string) => {
        const k = sides.get(`${way}:${id}`) ?? 0
        sides.set(`${way}:${id}`, k + 1)
        return k
      }
      slots.set(x, [take(x.s.stage), take(x.e.stage)])
    }
  const port = (n: GraphNode, way: 'left' | 'right', k: number) => n.y + n.h / 2 + (k - ((sides.get(`${way}:${n.id}`) ?? 1) - 1) / 2) * PORT
  const routes = ends ? [...new Set(ends.routes)].filter((s) => known.has(s)) : []
  const results = ends ? [...new Set(ends.results)].filter((s) => known.has(s)) : []
  const asks = ends ? [...new Set(ends.asks)].filter((s) => known.has(s)) : []
  // Lanes close up as edges grow, so the outermost stays inside the view; the Captain's lines go outside the map's own.
  let left = skipping.length
  let lane = going.length
  const skips = left + routes.filter((s) => depth.get(s)! > 1).length + results.length
  const backs = lane + asks.length
  const backStep = Math.min(LANE, (BACK - 10) / Math.max(1, backs - 1))
  const leftStep = Math.min(LANE, Math.max(0, minX - 10) / Math.max(1, skips - 1))
  for (const x of rules) {
    const { s, e } = x
    const a = at.get(s.stage)!
    const b = at.get(e.stage)!
    const base = { key: `${edges.length}:${s.stage}>${e.stage}`, from: s.stage, to: e.stage, guard: !!e.guard, when: e.when ?? '', guardName: e.guard ?? '' }
    const kind = x.span <= 0 ? ('bounce' as const) : ('handoff' as const)
    const [out, into] = slots.get(x) ?? [0, 0]
    if (x.span > 1) {
      // Skips a row: around the left side, clear of the stages between.
      const lx = Math.max(2, minX - LANE - laneOf.get(x)! * leftStep)
      const y1 = port(a, 'left', out)
      const y2 = port(b, 'left', into)
      edges.push({ ...base, kind, back: false, d: `M${r(a.x)},${r(y1)} H${r(lx)} V${r(y2)} H${r(b.x - 1)}`, label: { x: r(lx - 6), y: r((y1 + y2) / 2), anchor: 'end' } })
    } else if (x.span === 1) {
      const x1 = a.x + a.w / 2
      const y1 = a.y + a.h
      const x2 = b.x + b.w / 2
      const y2 = b.y - 1
      const m = (y1 + y2) / 2
      const d = Math.abs(x1 - x2) < 0.5 ? `M${r(x1)},${r(y1)} V${r(y2)}` : `M${r(x1)},${r(y1)} C${r(x1)},${r(m)} ${r(x2)},${r(m)} ${r(x2)},${r(y2)}`
      edges.push({ ...base, kind, back: false, d, label: x2 < x1 - 1 ? { x: r(x2 - 8), y: r(m + 4), anchor: 'end' } : { x: r(x2 + 10), y: r(m + 4), anchor: 'start' } })
    } else {
      const lx = inner + LANE + laneOf.get(x)! * backStep
      // Two rules between the same stages (changes asked, checks fail) have their labels one above the other.
      const twins = (s.to ?? []).filter((o) => o.stage === e.stage)
      const k = twins.indexOf(e)
      const y1 = port(a, 'right', out)
      const y2 = port(b, 'right', into)
      edges.push({ ...base, kind, back: true, d: `M${r(a.x + a.w)},${r(y1)} H${r(lx)} V${r(y2)} H${r(b.x + b.w + 1)}`, label: { x: r(lx + 8), y: r((y1 + y2) / 2 + 4 + k * 10 - (twins.length - 1) * 5), anchor: 'start' } })
    }
  }
  if (ends) {
    const cap = at.get(CAPTAIN)!
    const you = at.get(YOU)!
    const mid = (n: GraphNode) => n.y + n.h / 2
    const line = (kind: EdgeKind, from: string, to: string, d: string, back: boolean) =>
      edges.push({ key: `${edges.length}:${kind}:${from}>${to}`, from, to, kind, back, guard: false, when: '', guardName: '', d, label: { x: 0, y: 0, anchor: 'start' } })
    // Routes leave the Captain's foot for the first row, else go round the left like a skip.
    for (const s of routes) {
      const b = at.get(s)!
      if (depth.get(s) === 1) {
        const x1 = cap.x + cap.w / 2
        const y1 = cap.y + cap.h
        const x2 = b.x + b.w / 2
        const m = (y1 + b.y) / 2
        line('route', CAPTAIN, s, `M${r(x1)},${r(y1)} C${r(x1)},${r(m)} ${r(x2)},${r(m)} ${r(x2)},${r(b.y)}`, false)
      } else {
        const x = Math.max(2, minX - LANE - left++ * leftStep)
        line('route', CAPTAIN, s, `M${r(cap.x)},${r(mid(cap) - 4)} H${r(x)} V${r(mid(b))} H${r(b.x)}`, false)
      }
    }
    // Results go back up the left into the Captain's side; asks up the right into yours.
    results.forEach((s, k) => {
      const a = at.get(s)!
      const x = Math.max(2, minX - LANE - left++ * leftStep)
      line('result', s, CAPTAIN, `M${r(a.x)},${r(mid(a) + 4)} H${r(x)} V${r(mid(cap) + 4 + k * 3)} H${r(cap.x)}`, true)
    })
    for (const s of asks) {
      const a = at.get(s)!
      const x = inner + LANE + lane++ * backStep
      line('ask', s, YOU, `M${r(a.x + a.w)},${r(mid(a) - 4)} H${r(x)} V${r(mid(you))} H${r(you.x + you.w)}`, true)
    }
  }
  const bottom = Math.max(0, ...nodes.map((n) => n.y + n.h))
  return { nodes, edges, width: size.width, height: bottom + FOOT }
}

const r = (n: number) => Math.round(n * 10) / 10

/** One stage's dots: busy mates' runs, then what waits in its queue. */
export function stageRuns(stage: CrewStage, queue: CrewQueued[], leases: CrewLease[] = []): { run: string; queued: boolean; rework: boolean }[] {
  const out: { run: string; queued: boolean; rework: boolean }[] = []
  const seen = new Set<string>()
  for (const m of stage.mates) {
    for (const run of stageMateRuns(stage, m, leases)) {
      if (seen.has(run)) continue
      seen.add(run)
      out.push({ run, queued: false, rework: false })
    }
  }
  // A run can be busy here and queued here again (handed back while its
  // reviewer finishes): one dot, the busy one.
  for (const q of queue) {
    if (q.stage !== stage.stage || seen.has(q.run)) continue
    seen.add(q.run)
    out.push({ run: q.run, queued: true, rework: q.kind === 'rework' })
  }
  return out
}

/** A stage's live counts: runs being worked, runs waiting, and how many of those are rework. */
export interface StageCount {
  running: string[]
  queued: string[]
  rework: string[]
  /** Each queued run's kind (`rework`, `needs`, `new`), in queue order. */
  kinds: { run: string; kind: string }[]
}

/**
 * Live counts per stage name from the board (#580), for the map as written.
 * Same rules as the graph's dots: a run busy at a stage counts once there,
 * as running, even when it is also queued there again.
 */
export function stageCounts(board: CrewBoard | null): Map<string, StageCount> {
  const out = new Map<string, StageCount>()
  if (!board?.crew) return out
  for (const s of board.stages) {
    const c: StageCount = { running: [], queued: [], rework: [], kinds: [] }
    for (const d of stageRuns(s, board.queue, board.leases)) {
      if (!d.queued) c.running.push(d.run)
      else {
        c.queued.push(d.run)
        if (d.rework) c.rework.push(d.run)
        const kind = board.queue.find((q) => q.stage === s.stage && q.run === d.run)?.kind ?? 'new'
        c.kinds.push({ run: d.run, kind })
      }
    }
    out.set(s.stage, c)
  }
  return out
}

/**
 * The crew map's stages and queues, kept current while `on`: every few
 * seconds, and soon after a handoff, merge or message. Stops when Crew is off.
 */
export function useCrewBoard(bridge: Shell, workspace: number, on = true): { board: CrewBoard | null; error: boolean; at: number | null; retry(): void; refresh(): Promise<void> } {
  const [board, setBoard] = useState<CrewBoard | null>(null)
  const [error, setError] = useState(false)
  // When the board was last read: while ttyld can't be reached, the tab keeps
  // showing it, as of then.
  const [at, setAt] = useState<number | null>(null)
  const again = useRef(() => {})
  const fresh = useRef<() => Promise<void>>(async () => {})
  const shown = useRef<number | null>(null)
  useEffect(() => {
    if (!on) return
    let live = true
    let timer: ReturnType<typeof setTimeout> | undefined
    let nudge: ReturnType<typeof setTimeout> | undefined
    let busy = false
    let stopped = false
    let run: Promise<void> = Promise.resolve()
    const poll = (): Promise<void> => {
      if (busy) return run
      busy = true
      run = go()
      return run
    }
    const go = async () => {
      try {
        const d = await bridge.api<CrewBoard>('GET', `/v1/crew/debug?workspace=${workspace}&tail=1&since=${midnight()}`)
        if (!live) return
        setBoard(d)
        setAt(Date.now())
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
    // Another workspace starts blank; the same one keeps its last board
    // while the graph is away, so ttyld out of reach still shows something.
    if (shown.current !== workspace) (setBoard(null), setAt(null))
    shown.current = workspace
    again.current = () => void poll()
    // After a write: wait out a read already in flight (it may predate the write), then read once more.
    fresh.current = async () => {
      if (busy) await run
      await poll()
    }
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
  return { board, error, at, retry: () => again.current(), refresh: () => fresh.current() }
}

/** A problem with the crew map, and the stage or edge it is about, to mark on the graph. */
export interface MapProblem {
  text: string
  stage?: string
  edge?: { from: string; to: string }
}

/**
 * What is wrong with the crew map: a stage no mate here can work (its runs
 * wait), then ttyld's warnings. A warning names its stage as `stage \`x\``
 * or its edge as `a → b:`; those are marked on the graph.
 */
export function mapProblems(board: CrewBoard | null): MapProblem[] {
  if (!board?.crew) return []
  const names = new Set(board.stages.map((s) => s.stage))
  const out: MapProblem[] = []
  for (const s of board.stages) {
    if (s.mates.length > 0) continue
    const waiting = board.queue.filter((q) => q.stage === s.stage).length
    const text = t('{stage}: no mate has the role `{role}`.', { stage: s.stage, role: s.role })
    out.push({ text: waiting > 0 ? `${text} ${tn(waiting, '{n} run waits.', '{n} runs wait.')}` : text, stage: s.stage })
  }
  for (const w of board.warnings) {
    const edge = /^\s*`?([\w-]+)`?\s*(?:→|->)\s*`?([\w-]+)`?\s*:/.exec(w)
    if (edge && names.has(edge[1]!)) {
      out.push({ text: w, edge: { from: edge[1]!, to: edge[2]! } })
      continue
    }
    const stage = /stage `([^`]+)`/.exec(w)?.[1]
    out.push(stage && names.has(stage) ? { text: w, stage } : { text: w })
  }
  return out
}

// ---- Lanes (#588): one row per mate, what it did over time. ----

/**
 * running: still going; done: finished; waiting: blocked on someone; failed:
 * lost or refused its claim; parked: a run back in the queue after its claim
 * was lost, with no worker until the next claim (C3's dashed stretch).
 */
export type SegState = 'running' | 'done' | 'waiting' | 'failed' | 'parked'

/** A stretch of one mate's work: a turn from its statuses, or a claim on a run. */
export interface LaneSeg {
  from: number
  to: number
  state: SegState
  label: string
  run: string | null
  /** The claim's epoch (`took stage X, epoch N`), when a claim is in it. */
  epoch: number | null
  /** The slot (worktree) the claim took, `A`, when ttyld's claim line names one. */
  slot: string | null
  /** The stage the claim took (`took stage implement`). */
  stage: string | null
  /** The run had been through that stage before: this claim is rework. */
  rework: boolean
  /** The stage the mate handed the run to as the stretch ended, when a handoff ended it. */
  handed: string | null
}

/** A moment on a lane: a handoff, merge, ask or red CI. */
export interface LaneMark {
  at: number
  kind: string
  detail: string
  run?: string | null
  failed: boolean
}

export interface Lane {
  mate: string
  segs: LaneSeg[]
  marks: LaneMark[]
}

/** The windows the Lanes view offers, in minutes. */
export const LANE_WINDOWS = [30, 120, 480] as const

const STATUS = /^(Working|Blocked|Done):\s?([\s\S]*)$/
const EPOCH = /\bepoch (\d+)/
const SLOT = /\bslot (\S+)/
const MARKED = new Set(['handoff', 'merge', 'ask', 'ci', 'pr'])
/** How far a handoff may land from the `claim_done` that ended its stretch and still name where the run went. */
const HANDOFF_GRACE = 60_000

function claimSlots(events: CrewEvent[]): Map<string, string> {
  const slots = new Map<string, string>()
  for (const e of events) {
    if (e.kind !== 'claim_slot') continue
    const epoch = EPOCH.exec(e.detail)?.[1]
    const slot = SLOT.exec(e.detail)?.[1]
    if (epoch && slot) slots.set(claimKey(e, epoch), slot)
  }
  return slots
}

function claimKey(e: CrewEvent, epoch: string): string {
  return JSON.stringify([e.mate_id, e.run, epoch])
}

/**
 * When the loaded events stop short of a window that starts at `since`: the
 * time of the oldest one held, if the log has older ones (its seq starts at
 * 1) that were not fetched. Null when the window is fully covered.
 */
export function lanesCoverFrom(events: CrewEvent[], since: number): number | null {
  const first = events[0]
  return first && first.seq > 1 && first.at > since ? first.at : null
}

/**
 * One lane per mate in `mates` (in that order), then any other mate with
 * events, over [since, now]. A `Working` status opens a running stretch and a
 * `Blocked` one a waiting stretch (a wait stays one once it ends), each closing
 * at the mate's next status. A claim joins the turn that is open, else opens a
 * stretch of its own, so two runs a mate holds at once sit side by side; a
 * claim's end closes its run's stretch (`claim_done` naming no run closes
 * them all), and so does the mate handing that run on, which notes the stage
 * it went to. What is still open runs to `now`, unless `idleSince` says the
 * mate's turn ended (mates often stop without `set_status done`): an open
 * running turn then ends, done, when the mate went idle, while a claim it
 * still holds keeps its lane running. A claim carries its
 * stage, epoch and slot onto the stretch. A lost claim leaves the run parked on
 * that lane, dashed, until any mate claims the run again (or the lane's next
 * stretch starts). Stretches wholly before `since` are dropped, the rest
 * clipped to it.
 */
export function buildLanes(events: CrewEvent[], mates: string[], since: number, now: number, idleSince?: Map<string, number>): Lane[] {
  const slots = claimSlots(events)
  // Claims of a stage the run had already been through, by event: rework.
  const again = new Set<number>()
  const been = new Map<string, Set<string>>()
  for (const e of [...events].sort((a, b) => a.at - b.at || a.seq - b.seq)) {
    const stage = e.kind === 'claim' && e.run ? CLAIM.exec(e.detail)?.[1] : undefined
    if (!stage) continue
    const seen = been.get(e.run!) ?? new Set<string>()
    if (seen.has(stage)) again.add(e.seq)
    been.set(e.run!, seen.add(stage))
  }
  const byMate = new Map<string, CrewEvent[]>()
  // When each run was claimed, by anyone: a parked run waits for the next.
  const claims = new Map<string, number[]>()
  for (const e of events) if (e.kind === 'claim' && e.run) claims.set(e.run, [...(claims.get(e.run) ?? []), e.at])
  const nextClaim = (run: string, after: number) => (claims.get(run) ?? []).filter((t) => t > after).reduce((a, b) => Math.min(a, b), Infinity)
  for (const m of mates) byMate.set(m, [])
  for (const e of events) {
    if (!e.mate_id) continue
    const l = byMate.get(e.mate_id)
    if (l) l.push(e)
    else byMate.set(e.mate_id, [e])
  }
  const lanes: Lane[] = []
  for (const [mate, evs] of byMate) {
    evs.sort((a, b) => a.at - b.at || a.seq - b.seq)
    const segs: LaneSeg[] = []
    const marks: LaneMark[] = []
    let open: LaneSeg[] = []
    let parked: (LaneSeg & { until: number })[] = []
    const unpark = (at: number) => {
      for (const { until, ...p } of parked) {
        p.to = Math.min(until, at)
        if (p.to > p.from) segs.push(p)
      }
      parked = []
    }
    // Closes the open stretches of `run` (all of them for null), and returns them.
    const close = (at: number, state: SegState, run: string | null = null) => {
      const shut = open.filter((o) => run === null || o.run === run)
      for (const o of shut) {
        o.to = at
        // A wait that ended stays a wait: it is what the owner looks for.
        o.state = state === 'done' && o.state === 'waiting' ? 'waiting' : state
        segs.push(o)
      }
      open = open.filter((o) => !shut.includes(o))
      return shut
    }
    for (const e of evs) {
      if (e.kind === 'status') {
        const m = STATUS.exec(e.detail)
        if (!m) continue
        close(e.at, 'done')
        if (m[1] !== 'Done') {
          unpark(e.at)
          open.push({ from: e.at, to: now, state: m[1] === 'Working' ? 'running' : 'waiting', label: m[2].trim(), run: null, epoch: null, slot: null, stage: null, rework: false, handed: null })
        }
      } else if (e.kind === 'claim') {
        const claimedEpoch = EPOCH.exec(e.detail)?.[1]
        const epoch = claimedEpoch === undefined ? null : Number(claimedEpoch)
        const slot = (claimedEpoch && slots.get(claimKey(e, claimedEpoch))) || SLOT.exec(e.detail)?.[1] || null
        const stage = CLAIM.exec(e.detail)?.[1] ?? null
        unpark(e.at)
        const rework = again.has(e.seq)
        const into = open.find((o) => o.run === e.run) ?? open.find((o) => o.run === null)
        if (into) {
          if (into.run === null) Object.assign(into, { run: e.run, stage, rework })
          into.epoch ??= epoch
          into.stage ??= stage
          if (into.run === e.run && into.epoch === epoch) into.slot ??= slot
        } else open.push({ from: e.at, to: now, state: 'running', label: e.run ?? '', run: e.run, epoch, slot, stage, rework, handed: null })
      } else if (e.kind === 'claim_done') {
        close(e.at, 'done', e.run)
      } else if (e.kind === 'claim_lost' || e.kind === 'claim_refused') {
        close(e.at, 'failed', e.run)
        if (e.kind === 'claim_lost' && e.run) {
          unpark(e.at)
          parked.push({ from: e.at, to: now, state: 'parked', label: e.run, run: e.run, epoch: null, slot: null, stage: null, rework: false, handed: null, until: nextClaim(e.run, e.at) })
        }
      } else if (e.kind === 'handoff' && e.run) {
        // Handing a run on ends the mate's claim on it; ttyld's `claim_done` may have closed it a moment before.
        const to = STAGE_OF_HANDOFF.exec(e.detail)?.[1] ?? null
        const shut = close(e.at, 'done', e.run)
        const last = shut[0] ?? [...segs].reverse().find((s) => s.run === e.run && s.state === 'done' && Math.abs(s.to - e.at) <= HANDOFF_GRACE)
        if (last) last.handed ??= to
      }
      if (MARKED.has(e.kind) && e.at >= since && e.at <= now) {
        marks.push({ at: e.at, kind: e.kind, detail: e.detail, run: e.run, failed: e.kind === 'ci' && /\bfailing\b/.test(e.detail) })
      }
    }
    const idle = idleSince?.get(mate)
    for (const o of open) {
      if (o.state === 'running' && o.run === null && idle !== undefined && idle >= o.from) {
        o.to = idle
        o.state = 'done'
      }
      segs.push(o)
    }
    unpark(now)
    segs.sort((a, b) => a.from - b.from)
    lanes.push({
      mate,
      segs: segs.filter((s) => s.to >= since && s.from <= now).map((s) => ({ ...s, from: Math.max(s.from, since), to: Math.min(s.to, now) })),
      marks,
    })
  }
  return lanes
}

/**
 * A mate's stretches split over its lanes: each goes on the first lane that is
 * free when it starts, so two that overlap sit on lanes 1 and 2 (C3's sub-rows).
 */
export function packRows(segs: LaneSeg[]): LaneSeg[][] {
  const rows: LaneSeg[][] = []
  for (const s of [...segs].sort((a, b) => a.from - b.from)) {
    const row = rows.find((r) => r[r.length - 1]!.to <= s.from)
    if (row) row.push(s)
    else rows.push([s])
  }
  return rows
}

/** One mate's lanes: how many it has and how many are running now. */
export interface MateLanes {
  total: number
  running: number
  /** On the crew map: only these count toward the totals and MAX_RUNNING. */
  staged: boolean
}

/**
 * The lane counts the head and the Lanes view both show, computed once. A staged
 * mate has the lanes ttyld says it has open (else one), or more if more run at
 * once; a mate no stage names has none of the crew's lanes and isn't summed.
 * Running is the board's (ttyld's lane `busy`, else busy or not); a mate off the map has the log's open stretches.
 */
export function laneTotals(events: CrewEvent[], mates: string[], board: CrewBoard | null, idle: Map<string, number>, now: number): { by: Map<string, MateLanes>; total: number; running: number } {
  const staged = new Map((board?.stages ?? []).flatMap((s) => s.mates).map((m) => [m.mate_id, m]))
  const ids = board?.crew ? [...new Set([...staged.keys(), ...mates])] : mates
  const by = new Map<string, MateLanes>()
  let total = 0
  let running = 0
  for (const l of buildLanes(events, ids, now - 240 * 60_000, now, idle)) {
    const m = staged.get(l.mate)
    const live = l.segs.filter((s) => s.state === 'running' && s.to >= now - 1000).length
    const isStaged = !board?.crew || m !== undefined
    const tot = Math.max(m?.lanes?.open ?? 1, live, 1)
    const r = Math.min(tot, m ? (m.lanes?.busy ?? (m.busy ? 1 : 0)) : live)
    by.set(l.mate, { total: tot, running: r, staged: isStaged })
    if (isStaged) {
      total += tot
      running += r
    }
  }
  return { by, total, running }
}

/** Two sessions that touch one file (`lane_clash` events, #585): the file, since when, and whose lanes. */
export interface LaneClash {
  file: string
  at: number
  mates: string[]
  /** One mate's own two lanes, not two mates'. */
  own: boolean
  /** Per mate, the runs the events name (empty when none did), so Lanes can outline those stretches. */
  runs: Map<string, Set<string>>
}

const CLASH_FILE = /(?:also touches|both touch) (.+)$/

/** The clashes in the log, newest first, one per file; the log has one event per mate, so both of a pair fold into one. */
export function laneClashes(events: CrewEvent[]): LaneClash[] {
  const byFile = new Map<string, LaneClash>()
  for (const e of events) {
    if (e.kind !== 'lane_clash' || !e.mate_id) continue
    const file = CLASH_FILE.exec(e.detail)?.[1]?.trim()
    if (!file) continue
    const c: LaneClash = byFile.get(file) ?? { file, at: e.at, mates: [], own: false, runs: new Map<string, Set<string>>() }
    c.at = Math.max(c.at, e.at)
    if (!c.mates.includes(e.mate_id)) c.mates.push(e.mate_id)
    const runs = c.runs.get(e.mate_id) ?? new Set<string>()
    if (e.run) runs.add(e.run)
    c.runs.set(e.mate_id, runs)
    if (e.detail.startsWith('two of your')) c.own = true
    byFile.set(file, c)
  }
  return [...byFile.values()].sort((a, b) => b.at - a.at)
}

/** The ticks of C3's time axis: the smallest round step that leaves a label (about 56 px) room over `width` px, as epoch ms inside `[since, now]`. */
export function axisTicks(since: number, now: number, width = 600): number[] {
  const span = now - since
  const room = Math.max(2, Math.floor(width / 56))
  const step = ([15, 30, 60, 120, 240].find((m) => span / (m * 60_000) <= room) ?? 240) * 60_000
  const out: number[] = []
  // Round to the local clock, so the labels read :00, :15, :30.
  const off = new Date(since).getTimezoneOffset() * 60_000
  for (let at = Math.ceil((since - off) / step) * step + off; at <= now; at += step) out.push(at)
  return out
}

// ---- The Lanes drawing (C3): a card per mate, a line per lane, time left to right. ----

/** Where C3's lanes sit, in px. */
export interface LaneGeometry {
  /** A mate card's width; 0 for a card the drawing's width, over its lanes rather than left of them. */
  card: number
  /** The left edge of the `lane N` labels. */
  label: number
  /** Where the time axis starts. */
  x0: number
  /** The band right of now, still to come. */
  ahead: number
  /** How far the drawing runs past its box on the right: C3 draws the band to come 12 px out. */
  bleed: number
  /** The first card's top, under the axis labels. */
  top: number
  /** Between two mates' cards. */
  gap: number
  /** Between two lanes of one mate. */
  pitch: number
  /** From a card's edge to the line of its first or last lane; for a card over its lanes, from its bottom to the first. */
  pad: number
  /** A one-lane card's height. */
  card1: number
  /** The tallest a card's colour bar gets. */
  bar: number
  /** How many lines of words a one-lane card holds, and what each line past them adds. */
  lines: number
  line: number
}

/** The Project home's lanes (C3 at 1440 wide). */
export const LANES_WIDE: LaneGeometry = { card: 216, label: 236, x0: 300, ahead: 65.4, bleed: 12, top: 47, gap: 26, pitch: 46, pad: 20, card1: 64, bar: 52, lines: 3, line: 22 }
/** The side panel's lanes: the same drawing, each mate's card a strip over its lanes so the time axis keeps the width. */
export const LANES_NARROW: LaneGeometry = { card: 0, label: 0, x0: 48, ahead: 22, bleed: 0, top: 30, gap: 20, pitch: 34, pad: 28, card1: 30, bar: 14, lines: 2, line: 15 }

/** A mate's stretches packed into its lanes, for the drawing. */
export interface LaneBlock {
  mate: string
  rows: LaneSeg[][]
  /** How many lanes it has, empty ones included. */
  lanes: number
  marks: LaneMark[]
  /** How many lines of words its card has, when more than a one-lane card holds. */
  lines?: number
}

/** A stretch on the drawing. */
export interface LaneRun {
  seg: LaneSeg
  mate: string
  /** Its lane, 0 first. */
  row: number
  x1: number
  x2: number
  y: number
  /** How wide its words may run: the stretch, or a little past a short lost claim. */
  room: number
  /** The clash it glows for, -1 for none. */
  clash: number
}

export interface LaneCard {
  mate: string
  top: number
  height: number
  /** The colour bar's height. */
  bar: number
  /** Each lane's line. */
  ys: number[]
  /** The lanes with nothing on them in the window, 0 first. */
  free: number[]
}

/** A run handed from one lane to another: on to the next stage, or sent back up the map. */
export interface LaneLink {
  d: string
  kind: 'handoff' | 'bounce'
}

/** A moment on a lane: a merge or green CI, red CI, or a run sent back that nobody has taken yet. */
export interface LaneDot {
  x: number
  y: number
  tone: 'green' | 'red' | 'bounce'
}

/** The dotted line joining the two lanes of a clash, from under the upper to over the lower, and where its tag sits. */
export interface LaneClashLine {
  clash: number
  x: number
  y1: number
  y2: number
  /** The tag's middle: halfway along the line, or just over the lower lane when cards sit over their lanes. */
  tag: number
}

export interface LanesLayout {
  geo: LaneGeometry
  /** The drawing's width, past its box by the bleed. */
  width: number
  height: number
  x0: number
  /** Where now is. */
  now: number
  /** The grid lines' top and bottom. */
  top: number
  bottom: number
  ticks: { at: number; x: number; label: boolean }[]
  cards: LaneCard[]
  runs: LaneRun[]
  links: LaneLink[]
  dots: LaneDot[]
  clashes: LaneClashLine[]
  x(at: number): number
}

/** Room an axis label keeps from the now tag. */
const NOW_ROOM = 40
/** Under this many px between two lanes' ends, a handoff turns once, halfway; past it, it drops by its own lane and runs along the lane it goes to. */
const LINK_TURN = 36
const LINK_R = 8
/** A lost claim is short: its words take this much room past it. */
const LOST_ROOM = 120

/** The path of a run handed from (x1, y1) to (x2, y2), rounded at each turn. */
export function laneLink(x1: number, y1: number, x2: number, y2: number): string {
  const dir = y2 >= y1 ? 1 : -1
  const p = (...n: number[]) => n.map(r).join(' ')
  if (x2 - x1 < LINK_TURN) {
    const mid = (x1 + x2) / 2
    const arm = Math.max(0, x2 - x1) / 4
    return `M${p(x1, y1)}L${p(x1 + arm, y1)}Q${p(mid, y1, mid, y1 + dir * LINK_R)}L${p(mid, y2 - dir * LINK_R)}Q${p(mid, y2, mid + arm, y2)}L${p(x2, y2)}`
  }
  // Out of its own lane, down to just short of the other, along it, then in.
  const g = y2 - dir * 2 * LINK_R
  const a = x1 + 10
  const b = x2 - 10
  return `M${p(x1, y1)}L${p(x1 + 5, y1)}Q${p(a, y1, a, y1 + dir * LINK_R)}L${p(a, g - dir * LINK_R)}Q${p(a, g, a + LINK_R, g)}L${p(b - LINK_R, g)}Q${p(b, g, b, g + dir * LINK_R)}Q${p(b, y2, x2 - 5, y2)}L${p(x2, y2)}`
}

/**
 * Lays C3 out over [since, now] in a box `width` px wide: each mate's card
 * with its lanes centred on it, every stretch on its lane, a link from the
 * stretch a handoff ended to the stretch that took the run next (a bounce when
 * it went back up `order`, the map's stages), dots for merges, CI and a run
 * sent back that nobody has taken yet, and for each clash the stretch of each
 * mate it names, glowing, with a dotted line between them at the moment it began.
 */
export function layoutLanes(
  blocks: LaneBlock[],
  o: { since: number; now: number; width: number; geo?: LaneGeometry; order?: string[]; clashes?: LaneClash[] },
): LanesLayout {
  const g = o.geo ?? LANES_WIDE
  const width = r(o.width + g.bleed)
  const xNow = r(width - g.ahead)
  const span = Math.max(1, o.now - o.since)
  const x = (at: number) => r(g.x0 + ((at - o.since) / span) * (xNow - g.x0))
  const over = g.card === 0
  let top = g.top
  const cards = blocks.map((b): LaneCard => {
    const n = Math.max(1, b.lanes, b.rows.length)
    const words = g.card1 + Math.max(0, (b.lines ?? 0) - g.lines) * g.line
    const height = over ? words : Math.max(words, 2 * g.pad + (n - 1) * g.pitch)
    const ys = Array.from({ length: n }, (_, i) => r(over ? top + height + g.pad + i * g.pitch : top + height / 2 + (i - (n - 1) / 2) * g.pitch))
    const card = { mate: b.mate, top, height, bar: over ? g.bar : Math.min(g.bar, height - 18), ys, free: ys.flatMap((_, i) => ((b.rows[i]?.length ?? 0) === 0 ? [i] : [])) }
    top = (over ? ys[n - 1]! : top + height) + g.gap
    return card
  })
  const last = cards.at(-1)
  const height = last ? (over ? last.ys.at(-1)! + 14 : last.top + last.height + 23) : g.top
  const runs: LaneRun[] = blocks.flatMap((b, i) =>
    b.rows.flatMap((row, n) =>
      row.map((seg, k) => {
        const x1 = x(seg.from)
        const x2 = x(seg.to)
        const next = row[k + 1] ? x(row[k + 1]!.from) : xNow
        const room = seg.state === 'failed' ? Math.min(Math.max(x2 - x1, LOST_ROOM + 8), next - x1) - 8 : x2 - x1 - 8
        return { seg, mate: b.mate, row: n, x1, x2, y: cards[i]!.ys[n]!, room: r(room), clash: -1 }
      }),
    ),
  )
  // A stage's place on the map, for which way a handoff went; NaN for one the map doesn't have.
  const rank = (s: string | null) => (s === END ? Infinity : s && o.order?.includes(s) ? o.order.indexOf(s) : NaN)
  const links: LaneLink[] = []
  const dots: LaneDot[] = []
  const byRun = new Map<string, LaneRun[]>()
  for (const u of runs) if (u.seg.run && u.seg.state !== 'parked') byRun.set(u.seg.run, [...(byRun.get(u.seg.run) ?? []), u])
  for (const list of byRun.values()) {
    list.sort((a, b) => a.seg.from - b.seg.from)
    for (const a of list) {
      if (a.seg.handed === null) continue
      const kind = rank(a.seg.handed) <= rank(a.seg.stage) ? 'bounce' : 'handoff'
      const b = list.find((c) => c !== a && c.seg.from >= a.seg.to)
      if (b && (b.mate !== a.mate || b.row !== a.row)) links.push({ d: laneLink(a.x2, a.y, b.x1, b.y), kind })
      else if (!b && kind === 'bounce') dots.push({ x: a.x2, y: a.y, tone: 'bounce' })
    }
  }
  blocks.forEach((b, i) => {
    const mine = runs.filter((u) => u.mate === b.mate && u.seg.state !== 'parked')
    for (const m of b.marks) {
      if (m.kind !== 'merge' && m.kind !== 'ci') continue
      const on = (u: LaneRun) => u.seg.from <= m.at && m.at <= u.seg.to
      const same = (u: LaneRun) => !!m.run && u.seg.run === m.run
      const before = mine.filter((u) => u.seg.to <= m.at).sort((a, c) => c.seg.to - a.seg.to)[0]
      const u = mine.find((u) => same(u) && on(u)) ?? mine.find(same) ?? mine.find(on) ?? before
      dots.push({ x: Math.min(xNow, Math.max(g.x0, x(m.at))), y: u?.y ?? cards[i]!.ys[0]!, tone: m.kind === 'ci' && m.failed ? 'red' : 'green' })
    }
  })
  const clashes: LaneClashLine[] = []
  ;(o.clashes ?? []).forEach((c, k) => {
    // Each mate's stretch it names, else the one that was going when the clash began, running first.
    const score = (u: LaneRun) => (u.seg.from <= c.at ? 2 : 0) + (u.seg.state === 'running' ? 1 : 0)
    const picked = c.mates.flatMap((mate) => {
      const named = c.runs.get(mate) ?? new Set<string>()
      const mine = runs
        .filter((u) => u.mate === mate && u.clash < 0 && u.seg.state !== 'parked' && u.seg.state !== 'failed' && u.seg.to >= c.at && (named.size === 0 || named.has(u.seg.run ?? '')))
        .sort((a, b) => score(b) - score(a) || b.seg.from - a.seg.from)
      return c.own ? mine.filter((u, i) => mine.findIndex((w) => w.row === u.row) === i).slice(0, 2) : mine.slice(0, 1)
    })
    for (const u of picked) u.clash = k
    if (picked.length < 2) return
    const [a, b] = [...picked].sort((p, q) => p.y - q.y)
    const lo = Math.max(a!.x1, b!.x1)
    const hi = Math.min(a!.x2, b!.x2)
    const at = lo <= hi ? Math.min(hi, Math.max(lo, x(c.at))) : (lo + hi) / 2
    clashes.push({ clash: k, x: r(at), y1: a!.y + 6, y2: b!.y - 6, tag: over ? b!.y - 14 : (a!.y + b!.y) / 2 })
  })
  const end = o.since + ((width - g.x0) / (xNow - g.x0)) * span
  const ticks = axisTicks(o.since, end, width - g.x0).map((at) => ({ at, x: x(at), label: at <= o.now && xNow - x(at) >= NOW_ROOM }))
  return { geo: g, width, height, x0: g.x0, now: xNow, top: 18, bottom: height - 20, ticks, cards, runs, links, dots, clashes, x }
}

/** The Lanes view's window (minutes) and run filter: one pick, read by the view and by the Project home's tabs row. */
export interface LaneView {
  win: number
  run: string
}
let laneView: LaneView = { win: 120, run: '' }
const laneViewSubs = new Set<() => void>()
const onLaneView = (f: () => void) => (laneViewSubs.add(f), () => void laneViewSubs.delete(f))

export function useLaneView(): [LaneView, (next: Partial<LaneView>) => void] {
  const v = useSyncExternalStore(onLaneView, () => laneView)
  return [
    v,
    (next) => {
      laneView = { ...laneView, ...next }
      for (const f of laneViewSubs) f()
    },
  ]
}

// ---- Run detail (C6) and the full view's selected run (C2). ----

/** A line under a step: a guard or check that passed, one that failed, a bounce, a lost lease, or plain news. */
export interface RunNote {
  at: number
  tone: 'ok' | 'fail' | 'rework' | 'info'
  /** What was checked (`ci_green`, `acme/app#611`), set in code; empty for plain lines. */
  what: string
  text: string
  /** A guard refused the handoff (`guard_failed`): `what` is the guard, `text` why. */
  refused?: true
}

/** One claim of the run: a stage, who held it, with which epoch, and how it ended. */
export interface RunStep {
  stage: string
  mate: string | null
  epoch: number | null
  from: number
  /** When it ended; null while it runs. */
  to: number | null
  /** `running`, `handed` on, sent `back` as rework, its lease `lost`, or `done` with no handoff. */
  end: 'running' | 'handed' | 'back' | 'lost' | 'done'
  /** The stage it went to next. */
  next: string | null
  /** A bounce sent it here: rework. */
  rework: boolean
  /** The slot (worktree) the claim took, `A`, when ttyld's claim line names one. */
  slot: string | null
  /** Why a bounce sent it back: the handoff's task (`Changes asked: …`). */
  reason: string | null
  notes: RunNote[]
}

/** One run's way through the map, read from the log (C6). */
export interface RunJourney {
  run: string
  /** The task its first handoff carried, if the log has it. */
  task: string | null
  steps: RunStep[]
  /** First and last event of the run. */
  start: number
  last: number
  handoffs: number
  bounces: number
  /** Claims taken: each is a new epoch. */
  epochs: number
  /** Handoffs a guard refused. */
  refused: number
  merged: boolean
  /** The merge card, when the run merged: when it was raised (if the log has it), when it merged, and the PR. */
  merge: { asked: number | null; at: number; ref: string } | null
  /** The stage it waits at with no claim yet, if any. */
  waiting: string | null
  /** The edges it took, as `from>to`, for the graph to draw. */
  path: Set<string>
  /** PRs the run's steps named (`acme/app#611`). */
  prs: string[]
}

const STAGE_OF_HANDOFF = /^(?:router )?to stage ([^,:\s]+)/
const CLAIM = /^took stage (\S+), epoch (\d+)(?:, slot (\S+))?/
const GUARD = /^to stage [^:]+: (\S+) failed: (.*)$/
const LOST = /^\S+ epoch \d+: (.*)$/
const PR_REF = /(\S+#\d+)/
const PR_NUM = /#\d+/
const TASK = /(?:queued|waits on [^:]+): (.+)$/s

/** What a step's mate did meanwhile, though ttyld logs it with no run: CI, merge cards, PR wakes. */
const BY_MATE = new Set(['ci', 'merge', 'pr'])
const MERGE_GRACE = 15 * 60_000

/**
 * Reads run `run`'s journey from the log: each `claim` opens a step, a
 * `handoff` closes it towards the next stage (back up the map, by `order`,
 * is a bounce), `claim_lost` ends it red. Guards, CI and merges become
 * notes on the step they happened in. Null when the log has nothing of it.
 */
export function runJourney(events: CrewEvent[], run: string, order: string[]): RunJourney | null {
  const mine = events.filter((e) => e.run === run).sort((a, b) => a.seq - b.seq)
  if (mine.length === 0) return null
  const slots = claimSlots(mine)
  const rank = (s: string) => (s === END ? Infinity : order.indexOf(s))
  const j: RunJourney = { run, task: null, steps: [], start: mine[0]!.at, last: mine.at(-1)!.at, handoffs: 0, bounces: 0, epochs: 0, refused: 0, merged: false, merge: null, waiting: null, path: new Set(), prs: [] }
  // In a holder: TypeScript would narrow a plain `let` to null across `close`.
  const cur: { open: RunStep | null } = { open: null }
  let prev: string | null = null
  let back = false
  const note = (n: RunNote) => (cur.open ?? j.steps.at(-1))?.notes.push(n)
  const close = (at: number, end: RunStep['end'], next: string | null = null) => {
    if (!cur.open) return
    cur.open.to = at
    cur.open.end = end
    cur.open.next = next
    cur.open = null
  }
  for (const e of mine) {
    switch (e.kind) {
      case 'claim': {
        const m = CLAIM.exec(e.detail)
        if (!m) break
        if (cur.open) close(e.at, 'handed')
        const stage = m[1]!
        if (prev && prev !== stage) j.path.add(`${prev}>${stage}`)
        const slot = slots.get(claimKey(e, m[2]!)) ?? m[3] ?? null
        cur.open = { stage, mate: e.mate_id, epoch: Number(m[2]), from: e.at, to: null, end: 'running', next: null, rework: back, slot, reason: null, notes: [] }
        j.steps.push(cur.open)
        j.epochs++
        j.waiting = null
        back = false
        prev = stage
        break
      }
      case 'handoff': {
        const m = STAGE_OF_HANDOFF.exec(e.detail)
        if (!m) {
          note({ at: e.at, tone: 'info', what: '', text: e.detail })
          break
        }
        const to = m[1]!
        j.task ??= TASK.exec(e.detail)?.[1] ?? null
        j.handoffs++
        const from: string | null = cur.open?.stage ?? prev
        const bounce: boolean = from != null && rank(to) >= 0 && rank(from) >= 0 && rank(to) < rank(from)
        if (bounce) j.bounces++
        if (from) j.path.add(`${from}>${to}`)
        if (bounce && cur.open) cur.open.reason = /queued: (.+)$/s.exec(e.detail)?.[1] ?? null
        if (cur.open) close(e.at, bounce ? 'back' : 'handed', to)
        else if (j.steps.at(-1)) j.steps.at(-1)!.next = to
        prev = to
        back = bounce
        j.waiting = to === END ? null : to
        break
      }
      case 'claim_done':
        if (cur.open) {
          if (e.detail) note({ at: e.at, tone: 'info', what: '', text: e.detail })
          close(e.at, 'done')
        }
        break
      case 'claim_lost': {
        note({ at: e.at, tone: 'fail', what: '', text: LOST.exec(e.detail)?.[1] ?? e.detail })
        if (cur.open) close(e.at, 'lost')
        break
      }
      case 'guard_failed': {
        const m = GUARD.exec(e.detail)
        j.refused++
        note({ at: e.at, tone: 'fail', what: m?.[1] ?? '', text: m?.[2] ?? e.detail, refused: true })
        break
      }
      case 'claim_refused':
      case 'needs_failed':
        note({ at: e.at, tone: 'fail', what: '', text: e.detail })
        break
      case 'requeue':
        note({ at: e.at, tone: 'rework', what: '', text: e.detail })
        break
      default:
        note({ at: e.at, tone: 'info', what: '', text: e.detail })
    }
  }
  // CI, merge cards and PR wakes carry no run: they belong to the step whose mate made them while it held the claim.
  for (const e of events) {
    if (e.run || !e.mate_id || !BY_MATE.has(e.kind)) continue
    // The step that held the claim when it happened. A merge card settles a little after the hand-on, so failing that: the mate's latest step that ended just before, if it started no claim since.
    const held = j.steps.find((s) => s.mate === e.mate_id && e.at >= s.from && e.at <= (s.to ?? Infinity))
    const ended = e.kind === 'merge' ? j.steps.filter((s) => s.mate === e.mate_id && s.to != null && s.to < e.at && e.at - s.to <= MERGE_GRACE).at(-1) : undefined
    const later = ended ? events.some((o) => o.mate_id === e.mate_id && o.kind === 'claim' && o.at >= ended.to! && o.at <= e.at) : false
    const step = held ?? (ended && !later ? ended : undefined)
    if (!step) continue
    const ref = PR_REF.exec(e.detail)?.[1] ?? ''
    if (ref && !j.prs.includes(ref)) j.prs.push(ref)
    if (e.kind === 'ci') {
      const state = e.detail.slice(ref.length).trim()
      step.notes.push({ at: e.at, tone: state.startsWith('failing') ? 'fail' : state === 'passing' ? 'ok' : 'info', what: ref, text: state })
    } else {
      if (e.kind === 'merge' && e.detail.startsWith('merged')) {
        j.merged = true
        // The card ttyld raised for the same PR (`merge_request: acme/app#611`) starts the merge card's step.
        const asked = events.find((o) => o.kind === 'merge' && o.mate_id === e.mate_id && o.at <= e.at && o.detail === `merge_request: ${ref}`)
        j.merge ??= { asked: asked?.at ?? null, at: e.at, ref: PR_NUM.exec(e.detail)?.[0] ?? ref }
      }
      step.notes.push({ at: e.at, tone: e.kind === 'merge' && /^merge_(declined|failed)/.test(e.detail) ? 'fail' : 'info', what: '', text: e.detail })
    }
    j.last = Math.max(j.last, e.at)
  }
  for (const s of j.steps) s.notes.sort((a, b) => a.at - b.at)
  return j
}

/** Which of its mate's lanes a step ran on (1 first): the stretch the Lanes view draws for that claim, packed with the mate's others. */
export function stepLane(events: CrewEvent[], step: RunStep, run: string, now: number): number | null {
  if (!step.mate) return null
  const l = buildLanes(events, [step.mate], 0, now)[0]
  if (!l) return null
  const i = packRows(l.segs).findIndex((row) => row.some((g) => g.run === run && g.epoch === step.epoch))
  return i < 0 ? null : i + 1
}

/** Why a run went where it did: the rule of the edge it took, and the rules listed before it that didn't match (first match wins). */
export function firstMatch(edges: CrewEdge[] | undefined, next: string | null): { when: string; skipped: CrewEdge[] } | null {
  if (!edges || !next) return null
  const i = edges.findIndex((e) => e.stage === next)
  const when = i < 0 ? null : edges[i]!.when
  if (!when) return null
  return { when, skipped: edges.slice(0, i).filter((e) => e.when) }
}

/**
 * The checks an edge's guard names, as ttyld reads it (crew_guard::parse):
 * `pr_open, ci_green` is two, `cmd: make check` takes the rest of the line,
 * and prose names none. A handoff that went along the edge passed them all.
 */
export function guardChecks(guard: string | null | undefined): string[] {
  const text = (guard ?? '').trim()
  const out: string[] = []
  for (const part of text.split(',').map((p) => p.trim())) {
    if (part.startsWith('cmd:')) {
      const cmd = text.slice(text.indexOf(part) + 4).trim()
      if (cmd && part.slice(4).trim()) out.push(`cmd: ${cmd}`)
      break
    }
    if ((KNOWN_GUARDS as readonly string[]).includes(part) && !out.includes(part)) out.push(part)
  }
  return out
}

/** The branch a mate had checked out or pushed while it held a step (`GET /v1/crew/touches?kind=branch`). */
export function stepBranch(touches: SessionTouch[], step: RunStep): string | null {
  const end = step.to ?? Infinity
  const hit = touches.filter((x) => x.kind === 'branch' && x.mate_id === step.mate && x.last_at >= step.from && x.first_at <= end)
  return hit.sort((a, b) => b.count - a.count)[0]?.name ?? null
}

/** A file or branch a session touched (`ttyl_api::SessionTouch`). */
export interface SessionTouch {
  session: string
  mate_id: string
  kind: string
  name: string
  first_at: number
  last_at: number
  count: number
}

/** One criterion of a rubric score: 0 to 1, with the judge's one-line note. */
export interface RubricCriterion {
  id: string
  label: string
  hint: string
  score: number
}

/** A rubric's result: the mean of its criteria against its passing score. */
export interface RubricResult {
  rubric: string
  score: number
  passing: number
  pass: boolean
  criteria: RubricCriterion[]
  /** Labels of the criteria the judge couldn't tell from the record; the score leaves them out. */
  ungraded?: string[]
}

/** `GET /v1/crew/runs/{run}/score` (#592): the run's rubric and each stage's, 0 to 1. 404 until the run is scored. */
export interface RunRubricScore {
  workspace: number
  run: string
  scored_at: number
  /** `every`, or `1 in 4`: how often finished runs are scored. */
  sampling: string
  run_score: RubricResult | null
  stages: (RubricResult & { stage: string })[]
}

/** The runs worth picking in the full view: live on the board first, then the newest in the log. */
export function pickableRuns(board: CrewBoard | null, events: CrewEvent[], max = 12): string[] {
  const out: string[] = []
  for (const s of board?.stages ?? []) for (const d of stageRuns(s, board!.queue, board!.leases)) if (!out.includes(d.run)) out.push(d.run)
  for (let i = events.length - 1; i >= 0 && out.length < max; i--) {
    const r = events[i]!.run
    if (r && !out.includes(r)) out.push(r)
  }
  return out
}

// ---- Graph lines (H4): what moved between the Captain, the stages and you. ----

/** One thing that moved along a line of the graph, read from the log. */
export interface CrewFlow {
  kind: EdgeKind
  from: string
  to: string
  run: string | null
  /** The mate that sent it (none for a route). */
  mate: string | null
  /** The mate that took it at `to` next, once one claimed it there. */
  by: string | null
  at: number
}

const ROUTED = /^router to stage ([^,:\s]+)/
/** `claim_done` lines that are not a result handed back: a mate moving on, a direct handoff's session ending (ttyld's `DIRECT_ENDED`). */
const NOT_A_RESULT = new Set(['moved on to new work', 'direct handoff ended with its session'])
/** How long a line keeps pulsing after something moved along it. */
export const LIVE_MS = 10 * 60_000

/** The stage a mate works on the board: the first that lists it. */
function stageOfMate(board: CrewBoard, mate: string | null): string | null {
  return (mate && board.stages.find((s) => s.mates.some((m) => m.mate_id === mate))?.stage) || null
}

/**
 * The log as lines of the graph, oldest first: the Captain routing a run
 * into a stage, a mate handing it to the next stage or back up the map (a
 * bounce, by the map's order), and a mate returning its result with
 * `complete`. A handoff leaves the stage its run was last claimed at.
 */
export function crewFlows(events: CrewEvent[], board: CrewBoard): CrewFlow[] {
  const rank = (s: string) => (s === END ? Infinity : board.stages.findIndex((x) => x.stage === s))
  const claimedAt = new Map<string, string>()
  // Flows waiting for a mate to claim their run at the stage they went to, by `run>stage`.
  const unclaimed = new Map<string, CrewFlow[]>()
  const out: CrewFlow[] = []
  const push = (f: CrewFlow) => {
    out.push(f)
    if (f.run && f.to !== CAPTAIN) unclaimed.set(`${f.run}>${f.to}`, [...(unclaimed.get(`${f.run}>${f.to}`) ?? []), f])
  }
  for (const e of [...events].sort((a, b) => a.seq - b.seq)) {
    const from = () => (e.run && claimedAt.get(e.run)) || stageOfMate(board, e.mate_id)
    if (e.kind === 'claim') {
      const m = CLAIM.exec(e.detail)
      if (m && e.run) {
        claimedAt.set(e.run, m[1]!)
        for (const f of unclaimed.get(`${e.run}>${m[1]}`) ?? []) f.by = e.mate_id
        unclaimed.delete(`${e.run}>${m[1]}`)
      }
    } else if (e.kind === 'handoff' && !e.mate_id) {
      const m = ROUTED.exec(e.detail)
      if (m) push({ kind: 'route', from: CAPTAIN, to: m[1]!, run: e.run, mate: null, by: null, at: e.at })
    } else if (e.kind === 'handoff') {
      const m = STAGE_OF_HANDOFF.exec(e.detail)
      const a = from()
      if (m && a) push({ kind: rank(m[1]!) <= rank(a) ? 'bounce' : 'handoff', from: a, to: m[1]!, run: e.run, mate: e.mate_id, by: null, at: e.at })
    } else if (e.kind === 'claim_done' && e.run && e.mate_id && !NOT_A_RESULT.has(e.detail)) {
      const a = from()
      if (a) push({ kind: 'result', from: a, to: CAPTAIN, run: e.run, mate: e.mate_id, by: null, at: e.at })
    }
  }
  // A run still queued has no taker yet; a lease says who holds it now.
  for (const [k, fs] of unclaimed) {
    const l = board.leases?.find((x) => `${x.run}>${x.stage}` === k)
    if (l) for (const f of fs) f.by = l.mate_id
  }
  return out
}

/** The Captain's and your lines: the first stage always (the Captain queues new runs there) and any other it routed into, stages that returned results, and the stages of mates waiting on you. */
export function graphEnds(board: CrewBoard, flows: CrewFlow[], asking: string[]): GraphEnds {
  const first = board.stages[0]?.stage
  return {
    routes: [...(first ? [first] : []), ...flows.filter((f) => f.kind === 'route').map((f) => f.to)],
    results: flows.filter((f) => f.kind === 'result').map((f) => f.from),
    asks: asking.flatMap((m) => stageOfMate(board, m) ?? []),
  }
}

/** The lines that pulse: those something moved along in the last `LIVE_MS`, as `kind:from>to`, and every ask while it waits. */
export function liveLines(flows: CrewFlow[], ends: GraphEnds, now: number): Set<string> {
  const live = new Set(flows.filter((f) => now - f.at < LIVE_MS).map((f) => `${f.kind}:${f.from}>${f.to}`))
  for (const s of ends.asks) live.add(`ask:${s}>${YOU}`)
  return live
}

/** The Graph tab's two drawings: the mates graph (H7), or the stages of the map (C2 before it). The pick is kept, and the drawer follows it. */
export type GraphMode = 'mates' | 'stages'
const GRAPH_KEY = 'ttyl.crew.graph'

export function graphMode(): GraphMode {
  try {
    return localStorage.getItem(GRAPH_KEY) === 'stages' ? 'stages' : 'mates'
  } catch {
    return 'mates'
  }
}

export function useGraphMode(): [GraphMode, (m: GraphMode) => void] {
  const [mode, setMode] = useState(graphMode)
  return [
    mode,
    (m) => {
      setMode(m)
      try {
        localStorage.setItem(GRAPH_KEY, m)
      } catch {
        // No storage: the pick lasts until the view closes.
      }
    },
  ]
}

// ---- Mates graph (H7, C1, C2): the Captain on the left, a lane per run to each mate on the right. ----

/** A run as a person reads it: its tag from the board (`#613`), else its id. */
export function runTag(board: CrewBoard | null, run: string): string {
  return board?.leases?.find((l) => l.run === run)?.run_tag || board?.queue.find((q) => q.run === run)?.run_tag || run
}

/** A mate on the graph: the stage it works (the first that lists it), the runs it holds, and whether it waits on you. */
export interface CrewMate {
  id: string
  stage: string
  runs: string[]
  state: 'busy' | 'idle' | 'asking'
}

/** The board's mates in map order, each once. */
export function crewMates(board: CrewBoard, asking: string[]): CrewMate[] {
  const out: CrewMate[] = []
  for (const s of board.stages)
    for (const m of s.mates) {
      if (out.some((x) => x.id === m.mate_id)) continue
      const runs = [...new Set(board.stages.flatMap((st) => st.mates.filter((x) => x.mate_id === m.mate_id).flatMap((x) => stageMateRuns(st, x, board.leases))))]
      out.push({ id: m.mate_id, stage: s.stage, runs: runs.map((r) => runTag(board, r)), state: asking.includes(m.mate_id) ? 'asking' : runs.length > 0 ? 'busy' : 'idle' })
    }
  return out
}

/** A line of the mates graph: a run between the Captain and a mate, a handoff or bounce between two mates, the Captain's line to you and to Done. */
export interface CrewLane {
  kind: EdgeKind
  /** `CAPTAIN`, a mate id; `to` may also be `YOU` or `END`. */
  from: string
  to: string
  run: string | null
  /** When something last moved along it (ms); 0 for a line that stands. */
  at: number
  live: boolean
}

/** How long a finished run's lanes stay on the graph. */
export const LANE_MS = 60 * 60_000
/** The most lanes a mate draws from the Captain: the newest. */
const MATE_LANES = 4

/** The flows the graph shows: those of runs still open, and anything that moved in the last `LANE_MS`. */
function shownFlows(board: CrewBoard, flows: CrewFlow[], now: number): CrewFlow[] {
  const open = new Set([...(board.leases ?? []).map((l) => l.run), ...board.queue.map((q) => q.run)])
  return flows.filter((f) => (f.run && open.has(f.run)) || now - f.at < LANE_MS)
}

/**
 * The mates graph's lines (C2: every line is a run moving between the
 * Captain and a mate): one from the Captain to the mate holding each open
 * run (a queued run goes to the mate it is offered to, or its stage's only
 * mate), one back for each result returned lately (the newest few per
 * mate), one per pair of mates a run was handed or bounced between, the
 * Captain's line to you (pulsing while a mate waits on you) and, with
 * `done`, to Done. A run's line pulses while something moved on it in the
 * last `LIVE_MS`. A flow whose taker is unknown is left out, not guessed.
 */
export function crewLanes(board: CrewBoard, flows: CrewFlow[], mates: CrewMate[], asking: string[], now: number, done = true): CrewLane[] {
  const ids = new Set(mates.map((m) => m.id))
  const only = (stage: string) => {
    const s = board.stages.find((x) => x.stage === stage)
    return s?.mates.length === 1 ? s.mates[0]!.mate_id : null
  }
  const moved = (run: string) => Math.max(0, ...flows.filter((f) => f.run === run).map((f) => f.at))
  const lanes = new Map<string, CrewLane>()
  const put = (kind: EdgeKind, from: string, to: string, run: string | null, at: number) => {
    const k = `${kind}:${from}>${to}:${run ?? ''}`
    if ((lanes.get(k)?.at ?? -1) < at) lanes.set(k, { kind, from, to, run, at, live: now - at < LIVE_MS })
  }
  for (const l of board.leases ?? []) if (ids.has(l.mate_id)) put('route', CAPTAIN, l.mate_id, l.run, Math.max(l.claimed_at ?? 0, moved(l.run)))
  for (const s of board.stages)
    for (const m of s.mates) if (m.busy && m.run && ids.has(m.mate_id) && !(board.leases ?? []).some((l) => l.run === m.run)) put('route', CAPTAIN, m.mate_id, m.run, moved(m.run))
  for (const q of board.queue) {
    if ((board.leases ?? []).some((l) => l.run === q.run) || board.stages.some((s) => s.mates.some((m) => m.busy && m.run === q.run))) continue
    const to = (q.prefer && ids.has(q.prefer) ? q.prefer : null) ?? only(q.stage)
    if (to && ids.has(to)) put('route', CAPTAIN, to, q.run, Math.max(q.enqueued_at, moved(q.run)))
  }
  for (const f of shownFlows(board, flows, now)) {
    if (f.kind === 'result') {
      if (f.mate && ids.has(f.mate)) put('result', f.mate, CAPTAIN, f.run, f.at)
    } else if (f.kind === 'handoff' || f.kind === 'bounce') {
      const to = f.by ?? only(f.to)
      if (f.mate && to && f.mate !== to && ids.has(f.mate) && ids.has(to)) put(f.kind, f.mate, to, null, f.at)
    }
  }
  const all = [...lanes.values()]
  const side = (l: CrewLane) => (l.from === CAPTAIN ? l.to : l.to === CAPTAIN ? l.from : null)
  const out: CrewLane[] = []
  const first = new Set(board.stages[0]?.mates.map((m) => m.mate_id) ?? [])
  for (const m of mates) {
    const mine = all.filter((l) => side(l) === m.id).sort((a, b) => b.at - a.at).slice(0, MATE_LANES)
    out.push(...mine.sort((a, b) => (a.kind === b.kind ? a.at - b.at : a.kind === 'route' ? -1 : 1)))
    // The Captain queues new runs at the first stage: its mates keep a line even with nothing open.
    if (mine.length === 0 && first.has(m.id)) out.push({ kind: 'route', from: CAPTAIN, to: m.id, run: null, at: 0, live: false })
  }
  out.push(...all.filter((l) => side(l) === null).sort((a, b) => a.at - b.at))
  out.unshift({ kind: 'ask', from: CAPTAIN, to: YOU, run: null, at: 0, live: asking.some((m) => ids.has(m)) })
  if (done) out.push({ kind: 'result', from: CAPTAIN, to: END, run: null, at: 0, live: false })
  return out
}

/** The pill between the mates: handoffs and bounces among the shown flows. */
export function crewMoves(board: CrewBoard, flows: CrewFlow[], now: number): { handoffs: number; bounces: number } {
  const shown = shownFlows(board, flows, now)
  return { handoffs: shown.filter((f) => f.kind === 'handoff').length, bounces: shown.filter((f) => f.kind === 'bounce').length }
}

export interface FlowNode {
  id: string
  kind: 'captain' | 'you' | 'done' | 'mate'
  x: number
  y: number
  w: number
  h: number
}

export interface FlowLine extends CrewLane {
  key: string
  /** SVG path, drawn from the Captain (or the sending mate) out. */
  d: string
  /** The work goes back along the path: a result to the Captain. */
  rev: boolean
}

/** A tie: a rounded bar holding lanes that run side by side, its grip across them (`along`: the lanes run along x). */
export interface FlowTie {
  x: number
  y: number
  w: number
  h: number
  /** The lanes it holds run left to right (the Captain's bundle when wide), so its grip stands upright. */
  along: boolean
}

export interface FlowLayout {
  /** H7's left-to-right flow; false is C1's narrow column, the Captain on top. */
  wide: boolean
  width: number
  height: number
  nodes: FlowNode[]
  lines: FlowLine[]
  /** Where lines meet a node. */
  ports: { x: number; y: number; captain: boolean }[]
  /** The ties: round the Captain's bundle, the lanes turning up and down to the mates, and the lanes round the right (H7, C1). */
  ties: FlowTie[]
  /** Where the runs pill sits: centred on `x` when wide, from `x` when narrow; its top is `y`. */
  runs: { x: number; y: number }
  /** Where the handoffs pill sits, centred on `x`; null when there is no room or nothing moved. */
  moves: { x: number; y: number } | null
}

const STEP = 8
const CORNER = 8

/** A path out along `y0`, down or up at `x`, and on along `y1` to `x1`, its corners rounded: 8 px, or half a shorter run (H7). */
function elbow(x0: number, y0: number, x: number, y1: number, x1: number): string {
  const dy = y1 - y0
  if (Math.abs(dy) < 1) return `M${r(x0)},${r(y0)} H${r(x1)}`
  const v = Math.min(CORNER, Math.abs(dy) / 2)
  const h0 = Math.min(CORNER, Math.abs(x - x0) / 2)
  const h1 = Math.min(CORNER, Math.abs(x1 - x) / 2)
  const s = Math.sign(dy)
  const sx = Math.sign(x - x0) || 1
  const ex = Math.sign(x1 - x) || 1
  return `M${r(x0)},${r(y0)} H${r(x - sx * h0)} Q${r(x)},${r(y0)} ${r(x)},${r(y0 + s * v)} V${r(y1 - s * v)} Q${r(x)},${r(y1)} ${r(x + ex * h1)},${r(y1)} H${r(x1)}`
}

/** A path down from `y0` at `x`, then right along `y1` to `x1` (C1's bundle). */
function drop(x: number, y0: number, y1: number, x1: number): string {
  const c = Math.min(CORNER, Math.abs(y1 - y0), x1 - x)
  return `M${r(x)},${r(y0)} V${r(y1 - c)} Q${r(x)},${r(y1)} ${r(x + c)},${r(y1)} H${r(x1)}`
}

/** `n` ports `STEP` apart, centred on `mid`. */
const spread = (mid: number, n: number, i: number) => mid + (i - (n - 1) / 2) * STEP

/** A vertical run of a lane: at `x`, from `a` to `b`. */
type Run = { x: number; a: number; b: number }

/** A tie across the runs that pass `y`, `pad` past the outer ones; none for fewer than two. */
function tieAcross(runs: Run[], y: number, pad: number): FlowTie | null {
  const at = runs.filter((v) => Math.min(v.a, v.b) < y - 4 && Math.max(v.a, v.b) > y + 4).map((v) => v.x)
  if (at.length < 2) return null
  const x0 = Math.min(...at) - pad
  return { x: x0, y: y - 4, w: Math.max(...at) + pad - x0, h: 8, along: false }
}

/** The tie round the lanes going round the right: where most of them run side by side. */
function rightTie(runs: Run[], pad: number): FlowTie | null {
  let best: { y: number; n: number } | null = null
  for (const v of runs) {
    const lo = Math.min(v.a, v.b)
    const hi = Math.max(v.a, v.b)
    const both = runs.filter((o) => Math.min(o.a, o.b) < hi && Math.max(o.a, o.b) > lo)
    const a = Math.max(lo, ...both.map((o) => Math.min(o.a, o.b)))
    const b = Math.min(hi, ...both.map((o) => Math.max(o.a, o.b)))
    if (both.length >= 2 && b - a > 16 && (!best || both.length > best.n)) best = { y: Math.round((a + b) / 2), n: both.length }
  }
  return best ? tieAcross(runs, best.y, pad) : null
}

/** The sizes a node's text needs, so nothing is cut: `wide` for H7's cards, else C1's. */
export type FlowFit = (id: string, wide: boolean) => number

/** C1's column: rows 160/3 px apart from 22 px down, 34 px cards. */
const NROW = 160 / 3

/**
 * Lays the mates graph out for `width`, so its text stays at its own size:
 * wide (H7), the Captain on the left, You and Done in the middle and the
 * mates in a column on the right, each lane of the Captain's bundle turning
 * off to its node without crossing the others; narrow (C1), one column with
 * the bundle down the Captain's left. Lanes between mates go round the
 * right. It is wide wherever H7's layout fits with every card's text whole
 * (`fit`), else narrow.
 */
export function layoutFlow(mates: CrewMate[], lanes: CrewLane[], width: number, opts: { moves?: boolean; fit?: FlowFit; compact?: boolean } = {}): FlowLayout {
  const w = Math.max(280, Math.floor(width))
  const fit = opts.fit ?? (() => 0)
  const done = lanes.some((l) => l.to === END)
  const index = new Map(mates.map((m, i) => [m.id, i]))
  const other = (l: CrewLane) => (l.from === CAPTAIN ? l.to : l.from)
  const rank = (id: string) => (id === YOU ? -1 : id === END ? mates.length : (index.get(id) ?? mates.length))
  const known = (id: string) => id === YOU || (id === END && done) || index.has(id)
  const side = lanes.filter((l) => (l.from === CAPTAIN || l.to === CAPTAIN) && known(other(l))).sort((a, b) => rank(other(a)) - rank(other(b)))
  const back = lanes.filter((l) => l.from !== CAPTAIN && l.to !== CAPTAIN && index.has(l.from) && index.has(l.to))
  const nodes: FlowNode[] = []
  const at = new Map<string, FlowNode>()
  const add = (n: FlowNode) => (nodes.push(n), at.set(n.id, n))
  const lines: FlowLine[] = []
  const ports: FlowLayout['ports'] = []
  const ties: FlowTie[] = []
  const line = (l: CrewLane, d: string) => lines.push({ ...l, key: `${lines.length}:${l.kind}:${l.from}>${l.to}:${l.run ?? ''}`, d, rev: l.to === CAPTAIN })
  // Each node's ports on one edge: how many lanes meet it there, and which is next.
  const edgePorts = (ls: CrewLane[], end: (l: CrewLane) => string[]) => {
    const count = new Map<string, number>()
    for (const l of ls) for (const id of end(l)) count.set(id, (count.get(id) ?? 0) + 1)
    const next = new Map<string, number>()
    return (id: string) => {
      const i = next.get(id) ?? 0
      next.set(id, i + 1)
      const n = at.get(id)!
      return spread(n.y + n.h / 2, count.get(id)!, i)
    }
  }
  // Lanes between mates go round the right, the shortest innermost, `gap` apart from `first` past the column.
  const roundRight = (colR: number, first: number, gap: number, pad: number) => {
    const rightPort = edgePorts(back, (l) => [l.from, l.to])
    const byLength = [...back].sort((a, b) => Math.abs(index.get(a.to)! - index.get(a.from)!) - Math.abs(index.get(b.to)! - index.get(b.from)!))
    const runs: Run[] = []
    for (const l of back) {
      const x = colR + first + byLength.indexOf(l) * gap
      const ya = rightPort(l.from)
      const yb = rightPort(l.to)
      line(l, elbow(colR, ya, x, yb, colR))
      ports.push({ x: colR, y: ya, captain: false }, { x: colR, y: yb, captain: false })
      runs.push({ x, a: ya, b: yb })
    }
    const t = rightTie(runs, pad)
    if (t) ties.push(t)
  }
  const mateIds = mates.map((m) => m.id)
  const mateFit = Math.max(0, ...mateIds.map((id) => fit(id, true)))
  const midFit = Math.max(fit(YOU, true), done ? fit(END, true) : 0)

  // H7: 210 px cards where there is room, wide enough for their text up to that (a mate's runs may still ellipsise, as H7's do).
  const nodeW = Math.min(210, Math.max(140, Math.round(w * 0.21), mateFit, midFit))
  const capW = Math.min(210, Math.max(140, nodeW, fit(CAPTAIN, true)))
  const right = back.length ? 34 + 12 * (back.length - 1) : 24
  const mateX = w - right - nodeW
  // In a short pane, close up the rows before shrinking the graph below its readable scale.
  const cardH = opts.compact ? 36 : 46
  const row = opts.compact ? 42 : 70
  const moveGap = opts.compact ? 28 : 36
  const split = opts.moves && mates.length > 1 ? Math.ceil(mates.length / 2) - 1 : -1
  const span = (side.length - 1) * STEP
  const capH = Math.max(112, span + 44)
  const rows = mates.map((_, i) => 11 + i * row + (split >= 0 && i > split ? moveGap : 0))
  const block = mates.length ? rows[rows.length - 1]! + cardH : 0
  const height = Math.max(block + 13, capH + 24, span + 2 * (cardH + 44))
  const capY = Math.round((mates.length ? (11 + block) / 2 : height / 2) - capH / 2)
  const top = capY + (capH - span) / 2 + 2
  const ys0 = side.map((_, i) => top + i * STEP)
  const yAt = new Map<string, number>()
  mates.forEach((m, i) => yAt.set(m.id, rows[i]!))
  // How many lanes turn up and down into the mates: their turns need room left of the column.
  const centre = (id: string) => (yAt.get(id) ?? 0) + cardH / 2
  const ups = side.filter((l, i) => index.has(other(l)) && centre(other(l)) < ys0[i]! - 0.5).length
  const downs = side.filter((l, i) => index.has(other(l)) && centre(other(l)) > ys0[i]! + 0.5).length
  const turns = Math.max(1, ups, downs)
  const midW = nodeW
  // From the middle column's right: 10 px, the turns 10 px apart, then 80 px on into the mates (H7).
  const want = 10 + (turns - 1) * 10 + 80
  const least = 10 + (turns - 1) * 4 + 40
  const room = mateX - capW - midW - 100
  const wide = mates.length > 0 && room >= least && capW >= fit(CAPTAIN, true)

  if (wide) {
    const gapR = Math.min(want, Math.max(least, room - 70))
    const step = Math.max(4, Math.min(10, (gapR - 10 - 40) / Math.max(1, turns - 1)))
    const midX = mateX - gapR - midW
    mates.forEach((m, i) => add({ id: m.id, kind: 'mate', x: mateX, y: rows[i]!, w: nodeW, h: cardH }))
    add({ id: CAPTAIN, kind: 'captain', x: 0, y: capY, w: capW, h: capH })
    add({ id: YOU, kind: 'you', x: midX, y: (rows[0] ?? 11) + 6, w: midW, h: cardH })
    if (done) add({ id: END, kind: 'done', x: midX, y: (rows[rows.length - 1] ?? height - 59) + 2, w: midW, h: cardH })
    const left = edgePorts(side, (l) => [other(l)])
    const ys = side.map((l, i) => [ys0[i]!, left(other(l))] as const)
    const up = side.filter((_, i) => ys[i]![1] < ys[i]![0] - 0.5 && index.has(other(side[i]!)))
    const down = side.filter((_, i) => ys[i]![1] > ys[i]![0] + 0.5 && index.has(other(side[i]!)))
    const regionL = midX + midW + 10
    const n = Math.max(up.length, down.length)
    // The lanes turning up go in order, the topmost first; those turning down end where the ups end, the topmost last, so none cross.
    const turnAt = (l: CrewLane) => (up.includes(l) ? regionL + up.indexOf(l) * step : regionL + (n - 1 - down.indexOf(l)) * step)
    const youTurn = midX - 80
    const upRuns: Run[] = []
    const downRuns: Run[] = []
    side.forEach((l, i) => {
      const [y0, y1] = ys[i]!
      const node = at.get(other(l))!
      const turn = node.kind === 'mate' ? turnAt(l) : Math.max(capW + 16, youTurn)
      line(l, elbow(capW, y0, turn, y1, node.x))
      ports.push({ x: capW, y: y0, captain: true }, { x: node.x, y: y1, captain: false })
      if (up.includes(l)) upRuns.push({ x: turn, a: y0, b: y1 })
      if (down.includes(l)) downRuns.push({ x: turn, a: y0, b: y1 })
    })
    roundRight(mateX + nodeW, 14, 12, 6)
    const lastTurn = n ? regionL + (n - 1) * step : regionL
    const tieX = Math.round((Math.max(capW + 16, youTurn) + lastTurn) / 2)
    if (side.length > 1) ties.unshift({ x: tieX - 4, y: top - 8, w: 8, h: span + 16, along: true })
    const upTie = up.length ? tieAcross(upRuns, top - 18, 6) : null
    const downTie = down.length ? tieAcross(downRuns, top + span + 22, 6) : null
    if (upTie) ties.push(upTie)
    if (downTie) ties.push(downTie)
    const gap = split >= 0 ? at.get(mates[split]!.id)! : null
    return {
      wide,
      width: w,
      height,
      nodes,
      lines,
      ports,
      ties,
      runs: { x: tieX, y: top - 46 },
      moves: gap ? { x: mateX + nodeW / 2 + 15, y: gap.y + gap.h + (opts.compact ? 6 : 19) } : null,
    }
  }

  // Narrow (C1): the Captain on top left, one column of You, the mates and Done.
  const nRight = back.length ? 2 + 6 * back.length : 16
  // The Captain keeps its line whole: the column gives way (its mates' runs ellipsise, as C1's do) down to 120 px.
  const capNeed = Math.max(170, fit(CAPTAIN, false))
  const colW = Math.max(120, Math.min(210, Math.max(150, Math.round(w * 0.4)), w - nRight - capNeed - 12))
  const colX = w - nRight - colW
  const nCapW = Math.min(colX - 12, capNeed)
  add({ id: CAPTAIN, kind: 'captain', x: 0, y: 0, w: nCapW, h: 46 })
  const col = [YOU, ...mateIds, ...(done ? [END] : [])]
  const narrowRow = opts.compact ? 39 : NROW
  col.forEach((id, i) => add({ id, kind: id === YOU ? 'you' : id === END ? 'done' : 'mate', x: colX, y: Math.round(22 + i * narrowRow) - 17, w: colW, h: 34 }))
  const nHeight = Math.round(22 + (col.length - 1) * narrowRow) + 17
  const left = edgePorts(side, (l) => [other(l)])
  const bundle = side.filter((l) => other(l) !== YOU)
  // The bottom target leaves the Captain leftmost, so the lanes nest.
  const fan = [...bundle].reverse()
  for (const l of side) {
    const node = at.get(other(l))!
    const y1 = left(other(l))
    if (node.id === YOU) line(l, `M${nCapW},${r(y1)} H${r(node.x)}`)
    else {
      const x = 20 + fan.indexOf(l) * 7
      line(l, drop(x, 46, y1, node.x))
      ports.push({ x, y: 46, captain: true })
    }
    ports.push({ x: node.x, y: y1, captain: false })
  }
  roundRight(colX + colW, 6, 6, 4)
  const fanW = Math.max(0, bundle.length - 1) * 7
  if (bundle.length > 1 && nHeight > 120) ties.unshift({ x: 14, y: 96, w: fanW + 12, h: 8, along: false })
  return {
    wide: false,
    width: w,
    height: nHeight,
    nodes,
    lines,
    ports,
    ties,
    runs: { x: 20 + fanW + 16, y: 90 },
    moves: null,
  }
}

// ---- Runs strip (H4): each open run, two minutes a cell. ----

export const CELL_MS = 2 * 60_000
/** Cells a row holds: two hours. */
export const STRIP_CELLS = 60

/** A cell of the strip: on a stage (`work`), between stages in a queue (`wait`), or not yet (`later`). `shade` alternates by stage, so a stage change shows. */
export interface StripCell {
  state: 'work' | 'wait' | 'later'
  stage: string | null
  mate: string | null
  shade: 0 | 1
}

export interface StripRow {
  run: string
  /** The run as a person reads it (`#613`). */
  tag: string
  /** Where it is: the stage, its place in the map (`4 of 5`), and how many times it has been there. */
  stage: string
  place: number
  of: number
  pass: number
  /** The mate on it now, if a claim is held. */
  mate: string | null
  /** No claim: it waits in the stage's queue. */
  waiting: boolean
  start: number
  cells: StripCell[]
}

/** The open runs (claimed, then queued), each as two-minute cells from its start, or from two hours ago when it is older. */
export function runStrip(board: CrewBoard, events: CrewEvent[], now: number): StripRow[] {
  const order = board.stages.map((s) => s.stage)
  const rows: StripRow[] = []
  const seen = new Set<string>()
  const open = [
    ...(board.leases ?? []).map((l) => ({ run: l.run, tag: l.run_tag, stage: l.stage, mate: l.mate_id as string | null, since: l.claimed_at ?? now })),
    ...board.queue.map((q) => ({ run: q.run, tag: q.run_tag, stage: q.stage, mate: null as string | null, since: q.enqueued_at })),
  ]
  for (const o of open) {
    if (seen.has(o.run)) continue
    seen.add(o.run)
    const j = runJourney(events, o.run, order)
    const steps: Pick<RunStep, 'stage' | 'mate' | 'from' | 'to'>[] = j?.steps.length ? j.steps : o.mate ? [{ stage: o.stage, mate: o.mate, from: o.since, to: null }] : []
    const begun = Math.min(j?.start ?? o.since, o.since)
    const from = Math.max(begun, now - STRIP_CELLS * CELL_MS)
    const cells: StripCell[] = Array.from({ length: STRIP_CELLS }, (_, i) => {
      const mid = from + (i + 0.5) * CELL_MS
      if (mid > now) return { state: 'later', stage: null, mate: null, shade: 0 }
      const st = steps.find((x) => x.from <= mid && (x.to ?? now) >= mid)
      const stage = st?.stage ?? null
      return { state: st ? 'work' : 'wait', stage, mate: st?.mate ?? null, shade: ((stage ? order.indexOf(stage) : 0) % 2) as 0 | 1 }
    })
    rows.push({
      run: o.run,
      tag: o.tag || o.run,
      stage: o.stage,
      place: order.indexOf(o.stage) + 1,
      of: order.length,
      pass: Math.max(1, (j?.steps ?? []).filter((x) => x.stage === o.stage).length),
      mate: o.mate,
      waiting: !o.mate,
      start: begun,
      cells,
    })
  }
  return rows
}

/** `GET /v1/crew/scores` for a workspace: ttyld filters by mate only, so the run's are picked here. */
export function runScores(scores: CrewScore[], run: string, prs: string[], repos = 1): CrewScore[] {
  // A bare `pr:611` names no repo: trust it only where the workspace has one.
  const nums = repos <= 1 ? prs.map((p) => `pr:${p.split('#')[1]}`) : []
  return scores.filter((s) => s.subject === run || prs.includes(s.subject) || nums.includes(s.subject))
}

/** One evals grade (`ttyl_api::CrewScore`): 1 to 5. */
export interface CrewScore {
  subject: string
  scorer: string
  mate_id: string | null
  score: number
  reason: string
  at: number
}

// ---- Feed (C5, #667): what the crew's events mean to one mate. ----

/** How many held items "Show what was held" brings (ttyld allows 200). */
export const HELD_PAGE = 50
/** How many of a mate's runs the Feed offers as filters, newest first. */
export const FEED_RUNS = 3
/** Urgent items leave the view 30 min after delivery, with no event: read again this often. */
const FEED_POLL_MS = 30_000

/** `GET /v1/crew/feed` for one mate, narrowed to a run, with `held` held items. */
export function feedPath(workspace: number, mate: string, run: string | null, held = 0): string {
  const q = new URLSearchParams({ workspace: String(workspace), mate })
  if (run) q.set('run', run)
  if (held > 0) q.set('held', String(held))
  return `/v1/crew/feed?${q}`
}

/** A score as the Feed prints it: two decimals, `0.94`. */
export const scoreText = (n: number) => Math.max(0, Math.min(1, n)).toFixed(2)

/** The runs a mate claimed, newest first: the Feed's stand-in for its lanes. */
export function mateRuns(events: CrewEvent[], mate: string, max = FEED_RUNS): string[] {
  const out: string[] = []
  for (let i = events.length - 1; i >= 0 && out.length < max; i--) {
    const e = events[i]!
    if (e.mate_id === mate && e.kind === 'claim' && e.run && !out.includes(e.run)) out.push(e.run)
  }
  return out
}

/** A held reason's line, from its code and arguments; ttyld's English label when it sent none. */
export function heldLabel(c: FeedHeldCount, slots: number): string {
  const a = c.args ?? []
  switch (c.code) {
    case 'filtered':
      return t('dropped by the free filter: not your run, stage or files')
    case 'slots':
      return t("over the digest's {n} slots", { n: a[0] ?? slots })
    case 'low':
      return a.length >= 3 ? t('scored under {min}, such as {detail} ({score})', { min: a[0]!, detail: a[1]!, score: a[2]! }) : a.length === 1 ? t('scored under {min}', { min: a[0]! }) : c.label
    case 'folded': {
      if (a.length < 4) return c.label
      const [n, kind, pr, more] = a as [string, string, string, string]
      const line = kind === 'ci' ? t('folded: {n} CI updates on {pr} became 1 line', { n, pr }) : t('folded: {n} pull request updates on {pr} became 1 line', { n, pr })
      return Number(more) > 0 ? `${line} ${t('(and {n} more)', { n: more })}` : line
    }
    default:
      return c.label
  }
}

/**
 * A feed item's "why", in the app's language from `reason_code`; ttyld's
 * English `reason` for an unknown code. `tag` reads a run id as its tag.
 */
export function reasonLine(i: Pick<FeedItem, 'reason' | 'reason_code' | 'reason_args' | 'run'>, tag: (run: string) => string = (r) => r): string {
  const a = i.reason_args ?? []
  switch (i.reason_code) {
    case 'claim_lost':
      return t('you lost your claim')
    case 'guard_failed':
      return t('a guard check refused your handoff')
    case 'claim_refused':
      return t('your claim was refused')
    case 'requeue':
      return t('your stage went back to the queue')
    case 'mention_run':
      return t('mentions you, on your run')
    case 'mention':
      return t('mentions you')
    case 'needs_ready':
      return i.run ? t('{run} needs it', { run: tag(i.run) }) : t('a task your run needs is ready')
    case 'needs_failed':
      return t('a task your run needs failed')
    case 'on_run':
      return t('on your run')
    case 'ref_in_task':
      return t('{ref} is in your task', { ref: a[0] ?? '' })
    case 'in_stage':
      return t('in your stage {stage}', { stage: a[0] ?? '' })
    case 'file_clash':
      // The item's own line already names the file (ttyld finds it there).
      return a[0] ? t('a file clash with your lane on {run}', { run: tag(a[0]) }) : t('a file clash with your lane')
    case 'files_touched':
      return t('touches files your lanes edit')
    case 'keyword':
      return t('keyword match on your task')
    case 'filtered':
      return t('not your run, stage or files')
    // The owner's feed (`@you`, H7 B4): what needs a person.
    case 'asks_you':
      return t('asks you')
    case 'decide':
      return t('blocked until you decide')
    case 'merge_waits':
      return t('a merge waits on you')
    case 'merge_moved':
      return t('a merge moved')
    case 'guard_failed_owner':
      return t('a guard refused a handoff')
    case 'claim_lost_owner':
      return t('a mate lost its claim')
    case 'ci_red':
      return t('CI is red')
    default:
      return i.reason
  }
}

/** The tag on a held item, by its code. */
export function heldWord(code: string | undefined): string {
  switch (code) {
    case 'filtered':
      return t('filtered')
    case 'low':
      return t('low score')
    case 'folded':
      return t('folded')
    case 'slots':
      return t('no slot')
    default:
      return code ?? ''
  }
}

/**
 * One mate's Crew Feed, kept current while `on`: read on open, replaced by
 * each `crew_feed` event for that mate (read again instead when a run filter
 * or the held items are showing, which the event leaves out), and every 30 s
 * so delivered urgents age out. On error it tries again every few seconds.
 */
/** The owner's own feed in `GET /v1/crew/feed?mate=`: scored on what needs a person, never delivered. */
export const OWNER_FEED = '@you'

export function useCrewFeed(
  bridge: Shell,
  workspace: number,
  mate: string | null,
  run: string | null,
  held: boolean,
  on = true,
): { feed: CrewFeed | null; error: boolean; retry(): void } {
  const [feed, setFeed] = useState<CrewFeed | null>(null)
  const [error, setError] = useState(false)
  const again = useRef(() => {})
  useEffect(() => {
    if (!on || !mate) return
    let live = true
    let timer: ReturnType<typeof setTimeout> | undefined
    let nudge: ReturnType<typeof setTimeout> | undefined
    let busy = false
    const poll = async () => {
      if (busy) return
      busy = true
      let failed = false
      try {
        const f = await bridge.api<CrewFeed>('GET', feedPath(workspace, mate, run, held ? HELD_PAGE : 0))
        if (!live) return
        setFeed(f)
        setError(false)
      } catch {
        failed = true
        if (live) setError(true)
      } finally {
        busy = false
        if (live) {
          clearTimeout(timer)
          timer = setTimeout(() => void poll(), failed ? POLL_MS : FEED_POLL_MS)
        }
      }
    }
    setFeed(null)
    again.current = () => void poll()
    void poll()
    const off = bridge.onEvent((ev) => {
      if (ev.type !== 'crew_feed' || ev.feed.workspace !== workspace || ev.feed.mate_id !== mate) return
      if (!run && !held && !ev.feed.run) {
        setFeed(ev.feed)
        setError(false)
        return
      }
      clearTimeout(nudge)
      nudge = setTimeout(() => void poll(), 250)
    })
    return () => {
      live = false
      clearTimeout(timer)
      clearTimeout(nudge)
      off()
    }
  }, [bridge, workspace, mate, run, held, on])
  return { feed, error, retry: () => again.current() }
}
