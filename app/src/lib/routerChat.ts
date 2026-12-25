// The workspace's router chat (#578, API #574, typed lines #649): `GET
// /v1/workspaces/{n}/router/chat` for the latest lines, `POST` the same path
// with `{text, attachments?: [{path}]}` to say something. The POST returns once the router has
// answered (up to ttyld's 45 s deadline), so the owner's line shows at once
// and the answer replaces it. Between calls the stream's `router_chat` event
// brings new lines and the task lines' new states, under the same `id`.

import { useMemo, useSyncExternalStore } from 'react'
import type { Shell } from './bridge.ts'
import type { Bounds } from './steer.ts'
import { HISTORY_MAX } from './history.ts'
import type { Attachment, ArtifactView, LiveTalk, MergeView } from './types.ts'

export type RouterChatTask = { id: string; run: string; stage: string; task: string }
export type RouterMessageKind = 'text' | 'task' | 'handoff' | 'status' | 'answer' | 'ask' | 'bounce' | 'recall' | 'bounds' | 'steer' | 'coding'
/** A task's state: the run's, as ttyld reads it from the crew tasks. */
export type RouterTaskState = 'ready' | 'running' | 'blocked' | 'done' | 'failed' | 'canceled'
/** An attachment on an owner line: `path` is the contract; ttyld adds the rest when it knows it. */
export type RouterChatAttachment = { path: string } & Partial<Omit<Attachment, 'path'>> & {
  artifact?: string
  artifact_version?: number
  artifact_source?: string
}
export type CaptainArtifact = Pick<ArtifactView, 'id' | 'title' | 'name'> & { version: number; publisher?: string }

/**
 * What ttyld put on a line (#1041): the mate a reply handed work to, a file
 * of the say it answers, or the exact artifact version a mate published.
 * An artifact ref names its version and its filename (`source`); older rows
 * leave both out.
 */
export type RouterChatRef =
  | { kind: 'mate'; id: string; name: string }
  | { kind: 'file'; name: string; path: string; message: string; index: number; line?: number }
  | { kind: 'artifact'; id: string; title: string; version?: number; source?: string }

/**
 * The artifact versions a line points at, by the ID and version ttyld named:
 * two publications of one title stay two chips, each opening its own version.
 */
export function refArtifacts(line: Pick<RouterChatLine, 'refs' | 'from_label'>): CaptainArtifact[] {
  return (line.refs ?? []).flatMap((ref) =>
    ref.kind === 'artifact' && ref.version != null
      ? [{
          id: ref.id,
          title: ref.title || ref.source || ref.id,
          name: ref.source ?? ref.title ?? ref.id,
          version: ref.version,
          ...(line.from_label ? { publisher: line.from_label } : {}),
        }]
      : [],
  )
}

/**
 * The Captain's own words: a plain text line it wrote itself. Project Home
 * shows these as its answer, and a POST's reply is picked from them, so a
 * mate's delegated line (#1041) never reads as the Captain answering.
 */
export const captainWords = (line: Pick<RouterChatLine, 'role' | 'kind'>): boolean => line.role === 'router' && (line.kind ?? 'text') === 'text'

/** A line a mate authored (#1041): its own words, not the owner's and not the Captain's. */
export const authored = (line: Pick<RouterChatLine, 'role'>): boolean => line.role !== 'owner' && line.role !== 'router'

export function sentArtifacts(files: RouterChatAttachment[] = []): CaptainArtifact[] {
  return files.flatMap((f) =>
    f.artifact && f.artifact_version != null
      ? [{ id: f.artifact, title: f.name ?? f.artifact, name: f.artifact_source ?? f.name ?? f.artifact, version: f.artifact_version }]
      : [],
  )
}

export function routerHistory(lines: RouterChatLine[] | null): RouterChatLine[] {
  const unique = new Map<string, RouterChatLine>()
  for (const line of lines ?? []) {
    if (line.role !== 'owner' || line.id.startsWith('pending:')) continue
    const key = JSON.stringify([line.text, sentArtifacts(line.attachments).map(({ id, version }) => [id, version])])
    unique.delete(key)
    unique.set(key, line)
  }
  return [...unique.values()].reverse().slice(0, HISTORY_MAX)
}
export type RouterChatLine = {
  id: string
  role: 'owner' | 'router' | string
  text: string
  tasks: RouterChatTask[]
  created_at: number
  kind?: RouterMessageKind
  coding_turn?: string
  /** The run a `task`, `handoff` or `status` line is about. */
  run?: string
  /** `run` as a person reads it (`#613`, `LIN-73`, a slug); ttyld sets it, older builds leave it out. */
  run_tag?: string
  /** A `task`'s state, or the state a `status` line closed its run with; a `recall`'s number of hits. */
  state?: RouterTaskState | string
  /** A `handoff`'s sender, an `answer`'s mate. */
  from_label?: string
  /** A `handoff`'s stage; a `recall`'s mate (the best hit's). */
  to_label?: string
  /** A `task`'s mate: the one that holds or last held its claim. */
  mate_id?: string
  /** When a `task`'s state last changed. */
  since?: number
  /** The runs a `task` waits on. */
  needs?: string[]
  /** An `answer`'s consult. */
  talk_id?: string
  /** An `ask`'s choices, at most three. */
  options?: string[]
  /** What the owner answered an `ask` (its `state` is then `answered`), or decided on a `fanout` card (`retry`, `continue`, `cancel`). */
  answer?: string
  /** What an owner line carried (#914): the files and images the owner attached. */
  attachments?: RouterChatAttachment[]
  /** A `fanout` card's blocked task, and the runs it waits on (#719). */
  task_id?: string
  waits?: RouterWait[]
  /** A `bounce` line's facts, for its card; older ttyld builds leave them out. */
  bounce?: RouterBounce
  /** A `bounds` line's bounds: proposed (a card, with `options`), set, or put back by an undo. */
  bounds?: Bounds
  /** A `steer` line's change, and an `ask` for a setting outside the bounds (Auto for one run). */
  steer?: RouterSteer
  /** What the line points at: mates, files, and the artifact version a mate published (#1041). */
  refs?: RouterChatRef[]
}
/**
 * One change the Captain made to a mate, inside the bounds: `field` is
 * `model`, `effort` or `permission_mode`; `""` is the default. A `timer`
 * change the Captain undoes on its own, at `until` when it is a time. Field
 * `open` is a mate it started (`to` is `open`) or closed (`closed`).
 */
export type RouterSteer = { field: string; from: string; to: string; timer?: boolean; until?: number }
/**
 * What a bounce says about its run (`to_label` is the stage it came back to):
 * the stage that sent it back, how many rounds it made, the map's limit and
 * the sender's note. The line's `state` is absent while it is open, then
 * `held`, `resumed` or `reassigned` (`answer` names the mate).
 */
export type RouterBounce = { left?: string; rounds: number; limit?: number; note?: string }
/** One run a blocked task waits on: `state` is the crew task's (`failed`, `canceled`, `completed`, ...). */
export type RouterWait = { run: string; run_tag?: string; task_id: string; stage: string; state: string; task: string; /** The mate that holds or last held the task, when ttyld says. */ mate_id?: string }
export type RouterChat = { workspace: number; messages: RouterChatLine[]; reply_id?: string }

const path = (workspace: number) => `/v1/workspaces/${workspace}/router/chat`
const codingPath = (workspace: number) => `/v1/workspaces/${workspace}/router/coding`
export const codingTurnPath = (workspace: number, turn: string) => `${codingPath(workspace)}/${encodeURIComponent(turn)}`

/** The line the owner just sent, shown until the router's answer replaces the chat. */
export const pendingLine = (text: string, at = Date.now(), attachments: RouterChatAttachment[] = []): RouterChatLine => ({ id: `pending:${at}`, role: 'owner', text, tasks: [], created_at: at, ...(attachments.length ? { attachments } : {}) })

/** How far before the pending copy ttyld's own stamp of the same line may be. */
const SAME_SAY_MS = 5_000

/**
 * The chat with the owner's unanswered line, if any, after it. ttyld puts
 * the owner's line on the stream before the router answers: once it is in,
 * the pending copy goes.
 */
function matchingOwner(lines: RouterChatLine[], pending: RouterChatLine, before?: Set<string>) {
  const sameAttachments = (l: RouterChatLine) =>
    (l.attachments?.length ?? 0) === (pending.attachments?.length ?? 0) &&
    (pending.attachments ?? []).every((a) =>
      l.attachments?.some((b) => (a.artifact ? a.artifact === b.artifact && a.artifact_version === b.artifact_version : a.path === b.path)),
    )
  return lines.find((l) => !before?.has(l.id) && l.role === 'owner' && l.text === pending.text && l.created_at >= pending.created_at - SAME_SAY_MS && sameAttachments(l))
}

export function withPending(lines: RouterChatLine[], pending: RouterChatLine | null, before?: Set<string>): RouterChatLine[] {
  return !pending || matchingOwner(lines, pending, before) ? lines : [...lines, pending]
}

/** A line from the stream: a new one goes in by time, a known one (same `id`) is replaced in place. */
export function mergeLine(lines: RouterChatLine[], line: RouterChatLine): RouterChatLine[] {
  const i = lines.findIndex((l) => l.id === line.id)
  if (i >= 0) return lines.map((l, j) => (j === i ? line : l))
  let at = lines.length
  while (at > 0 && lines[at - 1]!.created_at > line.created_at) at--
  return [...lines.slice(0, at), line, ...lines.slice(at)]
}

/** A blocked-fanout card's states: open, decided by the owner here, closed because the task moved on (#719). */
export const FANOUT_STATES: ReadonlySet<string> = new Set(['fanout', 'decided', 'resolved'])

export const ENDED: ReadonlySet<string> = new Set(['done', 'failed', 'canceled'])

/**
 * What the panel draws, in order:
 * - `words`: the owner's lines and the router's replies;
 * - `delegation`: the task lines of one answer, one row per run, each
 *   following its run in place;
 * - `progress`: what a mate said it was doing on its run (#1041), under its
 *   own name;
 * - `note`: one line about a run (its finish, a handoff);
 * - `answer`: the router quoting a mate ("Per review");
 * - `ask`: a question a mate relayed through the router, for the owner (#717);
 * - `bounce`: a run sent back to a stage it left. `live` on the newest of
 *   its run while the run goes on: the owner can still act on it there (a
 *   card while open, Resume while paused); the rest read as one line.
 *
 * A run's row leaves the delegation once its finish note is in the chat:
 * the note is the row, turned into one line (brief #644, "Progress in the
 * router chat"). What the mates themselves said on that run — their words,
 * their progress and what they published — keeps its place, so the whole
 * delegation still reads after the run ends and after ttyld is read again.
 */
export type RouterRow =
  | { kind: 'words'; line: RouterChatLine }
  | { kind: 'delegation'; id: string; lines: RouterChatLine[] }
  | { kind: 'progress'; line: RouterChatLine }
  | { kind: 'note'; line: RouterChatLine }
  | { kind: 'answer'; line: RouterChatLine }
  | { kind: 'ask'; line: RouterChatLine }
  | { kind: 'recall'; line: RouterChatLine }
  | { kind: 'fanout'; line: RouterChatLine }
  | { kind: 'bounce'; line: RouterChatLine; live: boolean }
  | { kind: 'bounds'; line: RouterChatLine }
  | { kind: 'steer'; line: RouterChatLine }

export function routerRows(lines: RouterChatLine[]): RouterRow[] {
  // Only a status line that ended the run finishes it: a stuck or proposal note doesn't.
  const finished = new Set(lines.filter((l) => l.kind === 'status' && l.run && ENDED.has(l.state ?? '')).map((l) => l.run!))
  const newest = new Map(lines.filter((l) => l.kind === 'bounce' && l.run).map((l) => [l.run!, l.id]))
  const out: RouterRow[] = []
  for (const l of lines) {
    const kind = l.kind ?? 'text'
    if (kind === 'bounce') {
      out.push({ kind: 'bounce', line: l, live: !!l.run && newest.get(l.run) === l.id && !finished.has(l.run) })
      continue
    }
    if (kind === 'task') {
      if (l.run && finished.has(l.run)) continue
      const last = out[out.length - 1]
      // The tasks one answer queued share its time: they make one card.
      if (last?.kind === 'delegation' && last.lines[0]!.created_at === l.created_at) last.lines.push(l)
      else out.push({ kind: 'delegation', id: l.id, lines: [l] })
    } else if (kind === 'status' && l.state === 'progress') out.push({ kind: 'progress', line: l })
    else if (kind === 'status' && l.state && FANOUT_STATES.has(l.state)) out.push({ kind: 'fanout', line: l })
    else if (kind === 'status' || kind === 'handoff') out.push({ kind: 'note', line: l })
    else if (kind === 'answer') out.push({ kind: 'answer', line: l })
    else if (kind === 'ask') out.push({ kind: 'ask', line: l })
    else if (kind === 'recall') out.push({ kind: 'recall', line: l })
    else if (kind === 'bounds') out.push({ kind: 'bounds', line: l })
    else if (kind === 'steer') out.push({ kind: 'steer', line: l })
    else out.push({ kind: 'words', line: l })
  }
  return out
}

/** The runs the router still follows: its task lines not yet ended. */
export function watching(lines: RouterChatLine[]): number {
  const runs = new Set<string>()
  for (const l of lines) if (l.kind === 'task' && l.run && !ENDED.has(l.state ?? 'ready')) runs.add(l.run)
  for (const l of lines) if (l.kind === 'status' && l.run && ENDED.has(l.state ?? '')) runs.delete(l.run)
  return runs.size
}

type PendingTurn = { id: string; line: RouterChatLine; before: Set<string> }
type ChatSnapshot = {
  lines: RouterChatLine[] | null
  error: string | null
  pending: PendingTurn | null
  worked: ReadonlyMap<string, number>
}

/** Only an explicitly linked Captain consult can replace the turn's Thinking status. */
export function turnConsult(talks: LiveTalk[], turn?: string): LiveTalk | undefined {
  return turn ? talks.find((x) => x.kind === 'consult' && x.from_id === 'router' && x.client_turn === turn) : undefined
}

function createChatFeed(bridge: Shell, workspace: number) {
  let state: ChatSnapshot = { lines: null, error: null, pending: null, worked: new Map() }
  const listeners = new Set<() => void>()
  let disconnect: (() => void) | undefined
  let loaded = 0
  let posted = 0
  let duringPost: Map<string, RouterChatLine> | undefined
  const update = (patch: Partial<ChatSnapshot>) => {
    state = { ...state, ...patch }
    for (const listener of listeners) listener()
  }
  // An event that lands while a snapshot is in flight must survive the response.
  const withEvents = (messages: RouterChatLine[], before: RouterChatLine[] | null) => {
    const known = new Set(before ?? [])
    return (state.lines ?? []).filter((line) => !known.has(line)).reduce(mergeLine, messages)
  }
  const subscribe = (listener: () => void) => {
    listeners.add(listener)
    if (listeners.size === 1) {
      let live = true
      const load = () => {
        const generation = ++loaded
        const post = posted
        const before = state.lines
        const current = () => live && loaded === generation && posted === post
        void bridge.api<RouterChat>('GET', path(workspace))
          .then((chat) => { if (current()) update({ lines: withEvents(chat.messages ?? [], before) }) })
          .catch((e) => { if (current() && !state.pending) update({ error: String((e as Error).message ?? e) }) })
      }
      const off = bridge.onEvent?.((ev) => {
        if (ev?.type === 'hello') load()
        else if (ev?.type === 'router_chat' && ev.workspace === workspace) {
          const line = ev.message as RouterChatLine
          duringPost?.set(line.id, line)
          update({ lines: mergeLine(state.lines ?? [], line) })
        }
      })
      disconnect = () => { live = false; off?.() }
      load()
    }
    return () => {
      listeners.delete(listener)
      if (!listeners.size) disconnect?.()
    }
  }

  const say = async (text: string, attachments: { path: string }[] = [], artifacts: CaptainArtifact[] = [], coding = false): Promise<boolean> => {
    const said = text.trim()
    if (state.pending || (!said && !attachments.length && !artifacts.length)) return false
    const id = Array.from(crypto.getRandomValues(new Uint32Array(4)), (word) => word.toString(16).padStart(8, '0')).join('')
    const line = pendingLine(said, Date.now(), [
      ...attachments,
      ...artifacts.map((a) => ({ path: '', name: a.title, artifact: a.id, artifact_version: a.version, artifact_source: a.name })),
    ])
    const before = state.lines
    const pending = { id, line, before: new Set(before?.map((l) => l.id)) }
    const streamed = new Map<string, RouterChatLine>()
    duringPost = streamed
    update({ pending, error: null })
    try {
      const chat = await bridge.api<RouterChat>('POST', coding ? codingPath(workspace) : path(workspace), {
        text: said,
        ...(coding ? {} : { client_turn: id }),
        ...(attachments.length ? { attachments: attachments.map((a) => ({ path: a.path })) } : {}),
        ...(artifacts.length ? { artifacts: artifacts.map(({ id, version }) => ({ id, version })) } : {}),
      })
      const messages = chat.messages ?? []
      const byId = new Map(messages.map((l) => [l.id, l]))
      // Keep previously displayed stream lines within the returned history window.
      // A POST snapshot can omit a line already seen by the other surface.
      const oldest = messages[0]?.created_at ?? Infinity
      const prior = (before ?? []).filter((line) => line.created_at >= oldest && !byId.has(line.id) && !streamed.has(line.id))
      const lines = [...prior, ...streamed.values()].reduce((lines, line) => {
        const saved = byId.get(line.id)
        // The worker can complete while its submission response is still in flight.
        if (saved?.coding_turn && (saved.state === 'running') !== (line.state === 'running')) {
          return line.state === 'running' ? lines : mergeLine(lines, line)
        }
        return !saved || (line.since ?? 0) > (saved.since ?? 0) ? mergeLine(lines, line) : lines
      }, messages)
      // Older daemons have no reply id. Only use an unambiguous direct reply
      // after the matching owner line in that POST's snapshot.
      const owner = !coding && chat.reply_id === undefined ? matchingOwner(messages, line, pending.before) : undefined
      const candidates = owner ? messages.slice(messages.indexOf(owner) + 1).filter(captainWords) : []
      const reply = chat.reply_id ?? (candidates.length === 1 ? candidates[0]!.id : undefined)
      const worked = new Map(state.worked)
      if (reply) worked.set(reply, (Date.now() - line.created_at) / 1000)
      const visible = new Set(lines.map((l) => l.id))
      for (const key of worked.keys()) if (!visible.has(key)) worked.delete(key)
      posted++
      update({ lines, pending: null, worked })
      return true
    } catch (e) {
      // Keep the transcript and let the sending composer recover its draft.
      update({ lines: state.lines ?? [], pending: null, error: String((e as Error).message ?? e) })
      return false
    } finally {
      duringPost = undefined
    }
  }
  return { subscribe, snapshot: () => state, say }
}

// Both desktop surfaces see the same optimistic turn and POST result, including
// when the Captain panel is opened midway through a send from Project Home.
const chatFeeds = new WeakMap<Shell, Map<number, ReturnType<typeof createChatFeed>>>()
function chatFeed(bridge: Shell, workspace: number) {
  let byWorkspace = chatFeeds.get(bridge)
  if (!byWorkspace) chatFeeds.set(bridge, byWorkspace = new Map())
  let feed = byWorkspace.get(workspace)
  if (!feed) byWorkspace.set(workspace, feed = createChatFeed(bridge, workspace))
  return feed
}

export function useRouterChat(bridge: Shell, workspace: number) {
  const feed = useMemo(() => chatFeed(bridge, workspace), [bridge, workspace])
  const { lines, error, pending, worked } = useSyncExternalStore(feed.subscribe, feed.snapshot)
  return {
    lines: pending ? withPending(lines ?? [], pending.line, pending.before) : lines,
    error,
    busy: pending !== null,
    pending,
    worked,
    say: feed.say,
  }
}

/** A run as the chat names it: ttyld's `run_tag` (`#613`), else the run id without its `r_` prefix. */
export const runTagOf = (run?: string, tag?: string): string => tag || (run ?? '').replace(/^r_/, '').slice(0, 8)

/** The path a "no free mate" card is answered at: `POST` it a `ProposalAnswer` (`{answer: 'start' | 'send' | 'not_now', ...}`). */
export const proposalPath = (workspace: number, id: string) => `/v1/workspaces/${workspace}/router/proposals/${encodeURIComponent(id)}`

/** The path an `ask` is answered at: `POST` it `{text}`. */
export const askPath = (workspace: number, id: string) => `/v1/workspaces/${workspace}/router/asks/${encodeURIComponent(id)}`

/** The path that stops the router asking a mate (K2): `POST` it, with the consult's live talk id. */
export const consultCancelPath = (workspace: number, id: string) => `/v1/workspaces/${workspace}/router/consults/${encodeURIComponent(id)}/cancel`

/** The path a blocked-fanout card is decided at: `POST` it `{decision: 'retry' | 'continue' | 'cancel'}`. */
export const fanoutPath = (workspace: number, id: string) => `/v1/workspaces/${workspace}/router/fanouts/${encodeURIComponent(id)}`

/** A row, or a merge card between rows. */
export type ChatRow = RouterRow | { kind: 'merge'; id: string; merge: MergeView }

const rowAt = (r: ChatRow): number => (r.kind === 'delegation' ? r.lines[0]!.created_at : r.kind === 'merge' ? r.merge.created_at : r.line.created_at)

/**
 * The merge cards a mate asked for, in the chat where they were asked: each
 * card goes in by its time, after any row stamped the same (the ask follows
 * the work it closes). ttyld has no merge line yet, so the card comes from
 * the merge itself.
 */
export function withMerges(rows: RouterRow[], merges: MergeView[]): ChatRow[] {
  const out: ChatRow[] = [...rows]
  for (const m of [...merges].sort((a, b) => a.created_at - b.created_at)) {
    let at = out.length
    while (at > 0 && rowAt(out[at - 1]!) > m.created_at) at--
    out.splice(at, 0, { kind: 'merge', id: `merge:${m.id}`, merge: m })
  }
  return out
}

/** `POST /v1/runs/{id}/hold`: pause (`held`) or resume a run. */
export const holdPath = (run: string) => `/v1/runs/${encodeURIComponent(run)}/hold`

/** `POST /v1/runs/{id}/reassign`: give the run's active step to another mate. */
export const reassignPath = (run: string) => `/v1/runs/${encodeURIComponent(run)}/reassign`

/** A stage of `GET /v1/crew/debug`, the part the bounce card reads. */
export type BounceStage = { stage: string; mates: { mate_id: string; label: string; busy: boolean; run?: string | null }[] }

/**
 * Who a bouncing run could go to instead: a mate of the stage it came back
 * to, not the one it keeps coming back to and not one already on it, a free
 * one first. Null when the stage has no other mate.
 */
export function giveTo(stages: BounceStage[], stage: string | undefined, run: string | undefined, bouncing: string | undefined): { mate_id: string; label: string } | null {
  const mates = stages.find((s) => s.stage === stage)?.mates ?? []
  const others = mates.filter((m) => m.mate_id !== bouncing && (!run || m.run !== run))
  const pick = others.find((m) => !m.busy) ?? others[0]
  return pick ? { mate_id: pick.mate_id, label: pick.label } : null
}
