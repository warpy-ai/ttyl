// What the crew is doing, in the words the owner would use, for the strip
// under the Captain's header (components/CaptainWork.tsx). Every line here
// comes from `GET /v1/crew/debug` (lib/crew.ts) and the daemon's mates, never
// from model text: a claim a mate holds is work in progress, the queue is work
// waiting, `today` is what finished, and a blocked task, a merge ask, a
// pending approval, a mate that hit a problem or a held stage is something
// only the owner can move.

import { CAPTAIN, END, type CrewBoard, type CrewStage, type CrewToday } from './crew.ts'
import { t, tn } from './i18n/index.ts'
import { askSummary, since } from './panel-status.ts'
import { label } from './store.ts'
import type { ApprovalView, MateView, MergeView } from './types.ts'

/** One thing a mate is doing now. */
export interface WorkRow {
  key: string
  /** The mate's name, as the roster says it. */
  who: string
  mate_id?: string
  /** The stage it holds the claim in. */
  stage: string
  /** The run, as a person reads it (`LIN-73`, `#613`). */
  run?: string
  /** What the claim is for; an older ttyld sends no task text. */
  task?: string
  /** When it was claimed (ms), for "· 25m". */
  since?: number
}

/** One run waiting for a free mate. */
export interface QueuedRow {
  key: string
  stage: string
  run?: string
  task: string
  since: number
  /** Work sent back down the map, which reads differently from new work. */
  rework: boolean
}

/** One thing that moves only when the owner says so. */
export interface AttentionRow {
  key: string
  kind: 'blocked' | 'ask' | 'merge' | 'problem' | 'held'
  /** The sentence shown, already in the owner's language. */
  what: string
  who?: string
  mate_id?: string
  run?: string
}

export interface CaptainWork {
  working: WorkRow[]
  queued: QueuedRow[]
  /** What the crew got through since midnight; null on an older ttyld. */
  finished: CrewToday | null
  attention: AttentionRow[]
  /** True once there is anything at all to show. */
  any: boolean
}

// The name the roster shows, not the `#4 eng` form: the strip reads as a
// sentence, and the run tag beside it already says which work it is.
const nameOf = (mates: ReadonlyMap<string, MateView>, id: string, fallback: string) => {
  const m = mates.get(id)
  return m ? m.name || label(m) : fallback
}

/** The label a stage's own roster gives a mate, when the daemon's list hasn't got it. */
function stageLabels(stages: CrewStage[]): Map<string, string> {
  const out = new Map<string, string>()
  for (const s of stages) for (const m of s.mates) if (!out.has(m.mate_id)) out.set(m.mate_id, m.label)
  return out
}

/**
 * The crew's work as the strip reads it. `mates` is the daemon's list for this
 * workspace (its names and whether one hit a problem), `approvals` and
 * `merges` what is already waiting on the owner elsewhere in the app, so the
 * strip counts each of those once and the owner doesn't have to go looking.
 */
export function captainWork({ board, mates, approvals = [], merges = [] }: {
  board: CrewBoard | null
  mates: MateView[]
  approvals?: ApprovalView[]
  merges?: MergeView[]
}): CaptainWork {
  const byId = new Map(mates.map((m) => [m.id, m]))
  const fallbacks = stageLabels(board?.stages ?? [])
  const who = (id: string) => nameOf(byId, id, fallbacks.get(id) ?? id)

  // Work in progress: one row per claim held. A mate the board calls busy
  // without a claim (an older ttyld sends no leases) still gets a row, so the
  // strip never says "nobody is working" while the graph shows someone is.
  const leases = board?.leases ?? []
  const working: WorkRow[] = leases.map((l) => ({
    key: `${l.mate_id}:${l.stage}:${l.run}`,
    who: who(l.mate_id),
    mate_id: l.mate_id,
    stage: l.stage,
    run: l.run_tag ?? l.run.replace(/^r_/, ''),
    task: l.task,
    since: l.claimed_at,
  }))
  const claimed = new Set(leases.map((l) => `${l.mate_id}:${l.stage}`))
  for (const stage of board?.stages ?? []) {
    for (const m of stage.mates) {
      if (!m.busy || claimed.has(`${m.mate_id}:${stage.stage}`)) continue
      working.push({ key: `${m.mate_id}:${stage.stage}`, who: who(m.mate_id), mate_id: m.mate_id, stage: stage.stage, run: m.run?.replace(/^r_/, '') })
    }
  }
  working.sort((a, b) => (a.since ?? 0) - (b.since ?? 0))

  const queued: QueuedRow[] = (board?.queue ?? []).map((q) => ({
    key: `${q.stage}:${q.run}`,
    stage: q.stage,
    run: q.run_tag ?? q.run.replace(/^r_/, ''),
    task: q.task,
    since: q.enqueued_at,
    rework: q.kind === 'rework',
  })).sort((a, b) => a.since - b.since)

  const attention: AttentionRow[] = []
  // A task ttyld blocked says why in its own words; that reason is written by
  // ttyld from the run, so it is shown as it stands.
  for (const task of board?.tasks ?? []) {
    if (task.state !== 'blocked') continue
    attention.push({
      key: `blocked:${task.id}`,
      kind: 'blocked',
      run: task.run_tag ?? task.run.replace(/^r_/, ''),
      what: task.block_reason || t('Blocked: {task}', { task: task.task }),
    })
  }
  // A stage the owner held hands nothing out until they release it (#948).
  for (const stage of board?.stages ?? []) {
    if (!stage.held) continue
    attention.push({ key: `held:${stage.stage}`, kind: 'held', what: t('You are holding {stage}; it hands nothing out until you release it.', { stage: stage.stage }) })
  }
  for (const a of approvals) {
    attention.push({ key: `ask:${a.id}`, kind: 'ask', who: who(a.mate_id), mate_id: a.mate_id, what: askSummary(a) })
  }
  for (const m of merges) {
    if (m.state !== 'open') continue
    attention.push({ key: `merge:${m.id}`, kind: 'merge', who: who(m.mate_id), mate_id: m.mate_id, what: t('Asks you to merge {pr}', { pr: `${m.repo}#${m.number}` }) })
  }
  for (const m of mates) {
    if (m.status !== 'error' && m.status !== 'stalled' && m.status !== 'unreachable') continue
    attention.push({
      key: `problem:${m.id}`,
      kind: 'problem',
      who: m.name || label(m),
      mate_id: m.id,
      what: m.status_note || (m.status === 'stalled' ? t('Stalled') : m.status === 'unreachable' ? t('offline') : t('Hit a problem')),
    })
  }

  const finished = board?.today ?? null
  return { working, queued, finished, attention, any: working.length + queued.length + attention.length > 0 || !!finished }
}

/** The headline on the strip: the counts, in the order they matter. */
export function workHeadline(work: CaptainWork): string {
  const parts: string[] = []
  if (work.working.length) parts.push(tn(work.working.length, '{n} working', '{n} working'))
  if (work.queued.length) parts.push(tn(work.queued.length, '{n} waiting', '{n} waiting'))
  if (work.attention.length) parts.push(tn(work.attention.length, '{n} needs you', '{n} need you'))
  if (parts.length) return parts.join(' · ')
  if (work.finished && work.finished.merged + work.finished.returned > 0) return t('All clear')
  return t('Nothing running')
}

/** What a mate is doing, without its name: "LIN-73 · Rate limit the share endpoint · 25m". */
export const workDetail = (row: WorkRow, now: number): string =>
  [row.run, row.task, row.since ? since(now - row.since) : null].filter(Boolean).join(' · ')

/** What one mate is doing, as a sentence: "code · LIN-73 · Rate limit the share endpoint · 25m". */
export const workLine = (row: WorkRow, now: number): string => [row.who, workDetail(row, now)].filter(Boolean).join(' · ')

/** What the crew got through today, as a sentence; empty while it has done nothing. */
export function finishedLine(today: CrewToday | null): string {
  if (!today) return ''
  const parts: string[] = []
  if (today.merged) parts.push(tn(today.merged, '{n} merged', '{n} merged'))
  if (today.returned) parts.push(tn(today.returned, '{n} came back for you', '{n} came back for you'))
  if (today.routed) parts.push(tn(today.routed, '{n} started', '{n} started'))
  return parts.join(' · ')
}

/** The stages work still has to pass, for the tooltip on a run. */
export const stagesAfter = (board: CrewBoard | null, stage: string): string[] =>
  (board?.stages.find((s) => s.stage === stage)?.to ?? []).map((e) => e.stage).filter((s) => s !== END && s !== CAPTAIN)
