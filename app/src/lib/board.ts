// The Board's Channels view (H7, frame B1): the crew's work as threads, one
// channel per stage of the map. A thread is one piece of work on the board
// (a claim, a queued run, or a task that waits or is blocked); its posts are
// the crew log's events on that run, the talks about it and the run-less
// lines its holder said while it held only that run. Everything comes from
// what ttyld already serves (`/v1/crew/debug`, `/v1/crew/events`,
// `/v1/talks`), so a Claude, Codex or ACP mate's thread reads the same.

import { useEffect, useState } from 'react'
import type { Shell } from './bridge.ts'
import { END, type CrewBoard, type CrewEvent, type CrewLease, type CrewQueued, type CrewTask } from './crew.ts'
import type { LiveTalk, TalkView } from './types.ts'

/** Where a thread stands: the claim states of the Tasks view, plus done. */
export type ThreadState = 'claimed' | 'blocked' | 'failed' | 'ready' | 'waiting' | 'done'

/** The second tag on a thread's row: why it waits, what kind of work it is. */
export type ThreadFlag = { kind: 'ask' } | { kind: 'rework' } | { kind: 'needs'; tags: string[] }

export interface Thread {
  /** Unique on the board: a task's id, else `stage run`. */
  id: string
  run: string
  tag: string
  stage: string
  state: ThreadState
  flag: ThreadFlag | null
  title: string
  /** When it last moved: its newest post, else when it entered its state. */
  at: number
  /** The mate holding its claim. */
  holder: string | null
  lease: CrewLease | null
  task: CrewTask | null
  queued: CrewQueued | null
  /** Tags of the work that waits on this one. */
  unblocks: string[]
  /** Who posted, oldest first (mate ids, `router` for the Captain). */
  faces: string[]
  posts: Post[]
}

/** A thread's post, by what happened. */
export type Post =
  /** The Captain routed the run into the map. */
  | { type: 'routed'; id: string; at: number; stage: string; task: string }
  /** A mate handed it on (or back, `back`), along edge `edge` of its stage. */
  | { type: 'handoff'; id: string; at: number; by: string; stage: string; task: string; back: boolean; edge: EdgeNote | null }
  /** A mate claimed it: `waited` ms after it was queued. */
  | { type: 'claim'; id: string; at: number; by: string; stage: string; epoch: number | null; waited: number | null }
  /** What a mate said in reply; a status line is a note (`event`). */
  | { type: 'said'; id: string; at: number; by: string; text: string }
  /** A consult or a box read about the run, live until it ends. */
  | { type: 'talk'; id: string; at: number; by: string; to: string; kind: 'consult' | 'read_box'; text: string; live: boolean; ok: boolean }
  /** Another session edits a file this run's lane edits. */
  | { type: 'clash'; id: string; at: number; by: string; text: string }
  /** Anything else the log says about it: CI, a merge, a guard, a lost claim. */
  | { type: 'event'; id: string; at: number; by: string | null; kind: string; text: string }

/** The edge a handoff took: the `n`th of its stage's `of` edges, with its rule. */
export interface EdgeNote {
  n: number
  of: number
  when: string | null
  guard: string | null
}

/** One card of the run's path through the map. */
export interface PathStop {
  stage: string
  state: 'done' | 'now' | 'next'
  /** Who worked it (done, now). */
  by: string | null
  /** How long it was there (done) or has been (now). */
  ms: number | null
  /** The guard on the way in (next). */
  guard: string | null
}

/** The channels: `all`, a stage, the owner's asks, a mate's threads, mentions of the owner. */
export type Channel = { kind: 'all' } | { kind: 'stage'; stage: string } | { kind: 'asks' } | { kind: 'mate'; id: string } | { kind: 'mentions' }

export const channelKey = (c: Channel): string => (c.kind === 'stage' ? `stage:${c.stage}` : c.kind === 'mate' ? `mate:${c.id}` : c.kind)

const ROUTED = /^router to stage (\S+), queued: ([\s\S]*)$/
const HANDED = /^to stage (\S+), queued: ([\s\S]*)$/
const CLAIMED = /^took stage (\S+), epoch (\d+)/

/** The run's tag as a person reads it: the board's, else the run id. */
function tagsOf(board: CrewBoard): Map<string, string> {
  return new Map([...(board.tasks ?? []), ...board.queue, ...(board.leases ?? [])].flatMap((x) => (x.run_tag ? [[x.run, x.run_tag] as const] : [])))
}

/** The stage a handoff from `from` to `to` left by, as the map lists it. */
function edgeNote(board: CrewBoard, from: string | null, to: string): EdgeNote | null {
  const edges = board.stages.find((s) => s.stage === from)?.to ?? []
  const i = edges.findIndex((e) => e.stage === to)
  if (i < 0) return null
  return { n: i + 1, of: edges.length, when: edges[i]!.when ?? null, guard: edges[i]!.guard ?? null }
}

/** Where each stage sits on the map, so a handoff to an earlier one reads as going back. */
const orderOf = (board: CrewBoard) => new Map(board.stages.map((s, i) => [s.stage, i]))

/**
 * Who held only one run at each moment: a run-less reply or status by a
 * mate holding exactly one run belongs to that run's thread.
 */
function soleRun(events: CrewEvent[]): (mate: string, at: number) => string | null {
  const spans = new Map<string, { run: string; from: number; to: number }[]>()
  const open = new Map<string, Map<string, number>>()
  for (const e of [...events].sort((a, b) => a.seq - b.seq)) {
    if (!e.mate_id || !e.run) continue
    const held = open.get(e.mate_id) ?? new Map<string, number>()
    open.set(e.mate_id, held)
    if (e.kind === 'claim') held.set(e.run, e.at)
    else if (held.has(e.run) && (e.kind === 'handoff' || e.kind === 'claim_done' || e.kind === 'claim_lost')) {
      spans.set(e.mate_id, [...(spans.get(e.mate_id) ?? []), { run: e.run, from: held.get(e.run)!, to: e.at }])
      held.delete(e.run)
    }
  }
  for (const [mate, held] of open) for (const [run, from] of held) spans.set(mate, [...(spans.get(mate) ?? []), { run, from, to: Infinity }])
  return (mate, at) => {
    const runs = new Set((spans.get(mate) ?? []).filter((s) => s.from <= at && at <= s.to).map((s) => s.run))
    return runs.size === 1 ? [...runs][0]! : null
  }
}

/** Every post about `run`, oldest first. */
export function runPosts(run: string, board: CrewBoard, events: CrewEvent[], talks: TalkView[], live: LiveTalk[]): Post[] {
  const order = orderOf(board)
  const sole = soleRun(events)
  const asc = [...events].sort((a, b) => a.seq - b.seq)
  const posts: Post[] = []
  let stage: string | null = null
  let queuedAt: number | null = null
  for (const e of asc) {
    const mine = e.run === run || (!e.run && !!e.mate_id && (e.kind === 'reply' || e.kind === 'status' || e.kind === 'lane_clash') && sole(e.mate_id, e.at) === run)
    if (!mine) continue
    const id = `e${e.seq}`
    const routed = ROUTED.exec(e.detail)
    const handed = HANDED.exec(e.detail)
    const claimed = CLAIMED.exec(e.detail)
    if (e.kind === 'handoff' && routed) {
      posts.push({ type: 'routed', id, at: e.at, stage: routed[1]!, task: routed[2]!.trim() })
      stage = routed[1]!
      queuedAt = e.at
    } else if (e.kind === 'handoff' && handed && e.mate_id) {
      const to = handed[1]!
      const back = stage !== null && (order.get(to) ?? Infinity) < (order.get(stage) ?? -1)
      posts.push({ type: 'handoff', id, at: e.at, by: e.mate_id, stage: to, task: handed[2]!.trim(), back, edge: edgeNote(board, stage, to) })
      stage = to
      queuedAt = e.at
    } else if (e.kind === 'claim' && claimed && e.mate_id) {
      posts.push({ type: 'claim', id, at: e.at, by: e.mate_id, stage: claimed[1]!, epoch: Number(claimed[2]), waited: queuedAt === null ? null : e.at - queuedAt })
      queuedAt = null
    } else if (e.kind === 'reply' && e.mate_id) {
      posts.push({ type: 'said', id, at: e.at, by: e.mate_id, text: e.detail })
    } else if (e.kind === 'lane_clash' && e.mate_id) {
      posts.push({ type: 'clash', id, at: e.at, by: e.mate_id, text: e.detail })
    } else {
      posts.push({ type: 'event', id, at: e.at, by: e.mate_id, kind: e.kind, text: e.detail })
    }
  }
  const stored = new Set(talks.map((x) => x.id))
  for (const x of talks) {
    if (x.run !== run || !x.to_id || x.kind === 'recall') continue
    posts.push({ type: 'talk', id: x.id, at: x.at, by: x.from_id, to: x.to_id, kind: x.kind, text: x.summary, live: false, ok: x.ok })
  }
  for (const x of live) {
    if (x.run !== run || x.kind === 'handoff' || (x.talk_id && stored.has(x.talk_id))) continue
    posts.push({ type: 'talk', id: x.id, at: x.started_at, by: x.from_id, to: x.to_id, kind: x.kind, text: x.summary, live: x.ended_at === undefined, ok: x.ok !== false })
  }
  return posts.sort((a, b) => a.at - b.at)
}

/** Who a post is by, for the row's faces. */
export const postBy = (p: Post): string | null => (p.type === 'routed' ? 'router' : p.by)

/** The threads on the board, newest first, each with its posts. */
export function boardThreads(board: CrewBoard, events: CrewEvent[], talks: TalkView[] = [], live: LiveTalk[] = []): Thread[] {
  const tags = tagsOf(board)
  const tag = (run: string) => tags.get(run) ?? run
  const tagOf = (x: CrewTask) => x.run_tag || tag(x.run)
  const tasks = board.tasks ?? []
  const taskById = new Map(tasks.map((x) => [x.id, x]))
  const postsOf = new Map<string, Post[]>()
  const posts = (run: string) => postsOf.get(run) ?? postsOf.set(run, runPosts(run, board, events, talks, live)).get(run)!
  // What waits on a run: the waiting tasks that need one of its tasks.
  const unblocks = (run: string) => tasks.filter((x) => x.state === 'waiting' && x.run !== run && x.needs.some((id) => taskById.get(id)?.run === run)).map((x) => tagOf(x))
  const thread = (id: string, run: string, stage: string, state: ThreadState, title: string, since: number, rest: Partial<Thread>): Thread => {
    const p = posts(run)
    const faces = [...new Set(p.slice(-3).flatMap((x) => postBy(x) ?? []))]
    return { id, run, tag: tag(run), stage, state, flag: null, title, at: p.at(-1)?.at ?? since, holder: null, lease: null, task: null, queued: null, unblocks: [], faces, posts: p, ...rest }
  }
  const out: Thread[] = []
  for (const l of board.leases ?? []) {
    out.push(thread(`${l.stage} ${l.run} ${l.mate_id}`, l.run, l.stage, 'claimed', l.task ?? tag(l.run), l.claimed_at ?? 0, { holder: l.mate_id, lease: l, unblocks: unblocks(l.run) }))
  }
  for (const q of board.queue) {
    out.push(thread(`${q.stage} ${q.run}`, q.run, q.stage, 'ready', q.task, q.enqueued_at, { queued: q, flag: q.kind === 'rework' ? { kind: 'rework' } : null }))
  }
  for (const x of tasks) {
    if (x.state !== 'waiting' && x.state !== 'blocked' && x.state !== 'failed') continue
    const needs = x.needs.flatMap((id) => (taskById.get(id) ? [tagOf(taskById.get(id)!)] : []))
    const flag: ThreadFlag | null = x.state === 'waiting' ? { kind: 'needs', tags: needs } : x.state === 'blocked' && x.block_kind === 'blocked' ? { kind: 'ask' } : null
    out.push({ ...thread(x.id, x.run, x.stage, x.state, x.task, 0, { task: x, flag }), tag: tagOf(x) })
  }
  return out.sort((a, b) => b.at - a.at)
}

/** The runs that left the map, newest first, for a channel's Done. */
export function doneThreads(board: CrewBoard, events: CrewEvent[], talks: TalkView[] = []): Thread[] {
  const open = new Set([...board.queue.map((q) => q.run), ...(board.leases ?? []).map((l) => l.run), ...(board.tasks ?? []).filter((x) => x.state !== 'completed' && x.state !== 'canceled').map((x) => x.run)])
  const left = new Map<string, CrewEvent>()
  for (const e of events) {
    if (!e.run || open.has(e.run)) continue
    if (!left.has(e.run) || left.get(e.run)!.seq < e.seq) left.set(e.run, e)
  }
  const tags = tagsOf(board)
  return [...left.values()]
    .sort((a, b) => b.seq - a.seq)
    .map((e) => {
      const p = runPosts(e.run!, board, events, talks, [])
      const first = p.find((x) => x.type === 'routed' || x.type === 'handoff') as Extract<Post, { task: string }> | undefined
      const stages = p.flatMap((x) => (x.type === 'claim' ? [x.stage] : []))
      return {
        id: `done ${e.run}`,
        run: e.run!,
        tag: tags.get(e.run!) ?? e.run!,
        stage: stages.at(-1) ?? '',
        state: 'done' as const,
        flag: null,
        title: first?.task ?? e.run!,
        at: e.at,
        holder: null,
        lease: null,
        task: null,
        queued: null,
        unblocks: [],
        faces: [...new Set(p.slice(-3).flatMap((x) => postBy(x) ?? []))],
        posts: p,
      }
    })
}

/** The stages a run went through (claims, in order) and the ones ahead of it on the map. */
export function runPath(t: Thread, board: CrewBoard, now: number): PathStop[] {
  const stops: PathStop[] = []
  let at: { stage: string; by: string; from: number } | null = null
  for (const p of t.posts) {
    if (p.type === 'claim') {
      if (at) stops.push({ stage: at.stage, state: 'done', by: at.by, ms: p.at - at.from, guard: null })
      at = { stage: p.stage, by: p.by, from: p.at }
    } else if (p.type === 'handoff' && at && at.stage !== p.stage) {
      stops.push({ stage: at.stage, state: 'done', by: at.by, ms: p.at - at.from, guard: null })
      at = null
    }
  }
  if (at && at.stage === t.stage && t.state === 'claimed') stops.push({ stage: at.stage, state: 'now', by: at.by, ms: now - at.from, guard: null })
  else {
    if (at) stops.push({ stage: at.stage, state: 'done', by: at.by, ms: null, guard: null })
    if (t.state !== 'done') stops.push({ stage: t.stage, state: 'now', by: t.holder, ms: null, guard: null })
  }
  // A stage shows once, at its last visit: a bounce back to implement leaves one implement card.
  const seen = new Set<string>()
  let path = stops.reverse().filter((s) => !seen.has(s.stage) && seen.add(s.stage)).reverse()
  if (t.state === 'done') return path
  // Read along the map: what lies past the stage it is in now is still ahead, even if a bounce already passed it.
  const order = orderOf(board)
  const here = order.get(t.stage) ?? -1
  path = path.filter((s) => s.state === 'now' || (order.get(s.stage) ?? -1) < here).sort((a, b) => (order.get(a.stage) ?? -1) - (order.get(b.stage) ?? -1))
  seen.clear()
  path.forEach((s) => seen.add(s.stage))
  // Ahead: the first forward edge out of each stage, until the end.
  let from = t.stage
  for (let i = 0; i < board.stages.length; i++) {
    const edge = board.stages.find((s) => s.stage === from)?.to?.find((e) => e.stage !== END && (order.get(e.stage) ?? -1) > (order.get(from) ?? -1))
    if (!edge || seen.has(edge.stage)) break
    path.push({ stage: edge.stage, state: 'next', by: null, ms: null, guard: edge.guard ?? null })
    seen.add(edge.stage)
    from = edge.stage
  }
  return path
}

/** The threads a channel holds: open, or done. */
export function inChannel(c: Channel, open: Thread[], done: Thread[], which: 'open' | 'done'): Thread[] {
  const list = which === 'open' ? open : done
  switch (c.kind) {
    case 'all':
      return list
    case 'stage':
      return which === 'open' ? list.filter((x) => x.stage === c.stage) : list.filter((x) => x.posts.some((p) => p.type === 'claim' && p.stage === c.stage))
    case 'asks':
      return list.filter((x) => x.state === 'blocked' || x.state === 'failed')
    case 'mate':
      return list.filter((x) => x.holder === c.id || x.posts.some((p) => postBy(p) === c.id || (p.type === 'talk' && p.to === c.id)))
    case 'mentions':
      return list.filter((x) => x.posts.some((p) => p.type === 'event' && p.kind === 'ask'))
  }
}

/** The workspace's talks, newest first: loaded once, then kept from the stream. */
export function useWorkspaceTalks(bridge: Shell, workspace: number, on = true): TalkView[] {
  const [talks, setTalks] = useState<TalkView[]>([])
  useEffect(() => {
    if (!on) return
    let live = true
    const load = () =>
      bridge
        .api<{ talks: TalkView[] }>('GET', `/v1/talks?workspace=${workspace}&limit=200`)
        .then((r) => live && setTalks(r.talks ?? []))
        .catch(() => {})
    const off = bridge.onEvent((ev) => {
      if (!ev) return
      if (ev.type === 'hello') void load()
      else if (ev.type === 'talk' && (ev.talk.workspace ?? workspace) === workspace) setTalks((l) => [ev.talk, ...l.filter((x) => x.id !== ev.talk.id)])
    })
    void load()
    return () => {
      live = false
      off()
    }
  }, [bridge, workspace, on])
  return talks
}
