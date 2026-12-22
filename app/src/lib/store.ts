import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Shell } from './bridge.ts'
import type { Target } from './routing.ts'
import type { SubagentDetail, ApprovalView, ArtifactComment, ArtifactView, MateView, MergeView, MessageView, StreamEvent, TurnDraft, TurnView, WorkspaceView } from './types.ts'
import { catalogSync, loadAgents } from './agents.ts'
import { mergeArtifact } from './artifacts.ts'
import { mergeComment } from './docEdit.ts'
import { mergeMessage, rateIn } from './sessions.ts'
import { rosters } from './roster.ts'
import { syncList } from './sync.ts'
import { onMateEvent } from './mateEvents.ts'
import { t } from './i18n/index.ts'

export interface DaemonState {
  /** Open mates, without helpers. */
  mates: MateView[]
  /** Helpers: mates another mate started, shown in its box's side panel. */
  helpers: MateView[]
  approvals: ApprovalView[]
  /** Merge cards: open ones, and those answered in the last day. */
  merges: MergeView[]
  connected: boolean
  /** Each workspace's roster: its own mates, then the global mates invited in (lib/roster.ts). */
  rosters: Map<number, MateView[]>
}

/** Live view of every open mate and pending approval. */
export function useDaemon(bridge: Shell): DaemonState {
  const [mates, setMates] = useState<Map<string, MateView>>(new Map())
  const [approvals, setApprovals] = useState<Map<string, ApprovalView>>(new Map())
  const [merges, setMerges] = useState<Map<string, MergeView>>(new Map())
  const [connected, setConnected] = useState(false)

  const reload = useCallback(async () => {
    try {
      // The three start together; the roster waits only for the agents' names
      // and models (a mate's mark needs them), not for the approvals (#476).
      const approvals = bridge.api<ApprovalView[]>('GET', '/v1/approvals')
      const [cs] = await Promise.all([bridge.api<MateView[]>('GET', '/v1/mates'), loadAgents(bridge)])
      setMates(new Map(cs.map((c) => [c.id, c])))
      setConnected(true)
      bridge.launchMark?.('roster loaded')
      const as = await approvals
      setApprovals(new Map(as.map((a) => [a.id, a])))
      // Older daemons have no merges; that's not a lost connection.
      const ms = await bridge.api<MergeView[]>('GET', '/v1/merges').catch(() => [])
      setMerges(new Map(ms.map((m) => [m.id, m])))
    } catch {
      setConnected(false)
    }
  }, [bridge])

  useEffect(() => {
    reload()
    // The shared model catalog, for every picker at once: a revision event, a
    // reconnect or a new daemon epoch reloads it here, not per picker.
    const offCatalog = catalogSync(bridge)
    const offConn = bridge.onConnection((up) => {
      setConnected(up)
      if (up) reload()
    })
    const off = bridge.onEvent((ev: StreamEvent) => {
      switch (ev.type) {
        case 'snapshot':
          setMates(new Map(ev.mates.map((c) => [c.id, c])))
          setApprovals(new Map(ev.approvals.map((a) => [a.id, a])))
          break
        case 'mate':
          setMates((m) => new Map(m).set(ev.mate.id, ev.mate))
          break
        case 'mate_closed':
          setMates((m) => {
            const n = new Map(m)
            n.delete(ev.id)
            return n
          })
          break
        case 'approval':
          setApprovals((m) => new Map(m).set(ev.approval.id, ev.approval))
          break
        case 'approval_resolved':
          setApprovals((m) => {
            const n = new Map(m)
            n.delete(ev.id)
            return n
          })
          break
        case 'merge':
          setMerges((m) => new Map(m).set(ev.merge.id, ev.merge))
          break
        case 'merge_removed':
          setMerges((m) => {
            const n = new Map(m)
            n.delete(ev.id)
            return n
          })
          break
      }
    })
    return () => {
      off()
      offConn()
      offCatalog()
    }
  }, [bridge, reload])

  return useMemo(
    () => {
      const all = [...mates.values()].sort((a, b) => a.number - b.number)
      return {
      mates: all.filter((m) => !m.parent),
      rosters: rosters(all),
      helpers: all.filter((m) => m.parent),
      approvals: [...approvals.values()].sort((a, b) => a.created_at - b.created_at),
      merges: [...merges.values()].sort((a, b) => a.created_at - b.created_at),
      connected,
      }
    },
    [mates, approvals, merges, connected],
  )
}

/** Every workspace ttyld knows (with mates or created), kept current. */
export function useWorkspaceList(bridge: Shell): Map<number, WorkspaceView> {
  const [list, setList] = useState(new Map<number, WorkspaceView>())
  useEffect(() => {
    const put = (w: WorkspaceView) => setList((m) => new Map(m).set(w.n, w))
    // Load it whole, and again each time ttyld comes back: a window that
    // opens before ttyld is up would otherwise show its tabs without names
    // and without the workspaces that have no mates.
    const load = () =>
      bridge.api<WorkspaceView[]>('GET', '/v1/workspaces').then((ws) => setList(new Map(ws.map((w) => [w.n, w]))), () => {})
    load()
    const offConn = bridge.onConnection((up) => {
      if (up) load()
    })
    const offEvent = bridge.onEvent((ev) => {
      if (ev.type === 'workspace') put(ev.workspace)
      if (ev.type === 'workspace_removed')
        setList((m) => {
          const next = new Map(m)
          next.delete(ev.n)
          return next
        })
    })
    return () => {
      offConn()
      offEvent()
    }
  }, [bridge])
  return list
}

/** One mate's conversation, kept current. */
export function useMessages(bridge: Shell, mateId: string): MessageView[] {
  const [messages, setMessages] = useState<MessageView[]>([])
  useEffect(() => {
    if (!mateId) {
      setMessages([])
      return
    }
    setMessages([])
    const sync = syncList(bridge, {
      load: () => bridge.api<MessageView[]>('GET', `/v1/mates/${mateId}/messages?limit=200`),
      pick: (ev) => (ev.type === 'message' || ev.type === 'message_deleted' || ev.type === 'message_rated' ? ev : undefined),
      fold: (ms, ev) => foldMessage(ms, ev, mateId),
      set: setMessages,
      mate: mateId,
      // A message shown here that moved to another mate leaves this box.
      claims: (ms, ev) => ev.type === 'message' && (!ms || ms.some((m) => m.id === ev.message.id)),
    })
    return sync.stop
  }, [bridge, mateId])
  return messages
}

type MessageEvent = Extract<StreamEvent, { type: 'message' | 'message_deleted' | 'message_rated' }>

/** Folds one message event into mate `mateId`'s conversation; by id, so one seen twice changes nothing. */
export function foldMessage(ms: MessageView[], ev: MessageEvent, mateId: string): MessageView[] {
  if (ev.type === 'message') {
    // A search message comes again when its results land, one you sent
    // while the mate wrapped up comes again in its next session, and a
    // reassigned session's come again with their new mate.
    return mergeMessage(ms, ev.message, mateId)
  }
  if (ev.mate_id !== mateId) return ms
  // A queued message you took back before the mate started on it.
  if (ev.type === 'message_deleted') return ms.some((m) => m.id === ev.id) ? ms.filter((m) => m.id !== ev.id) : ms
  return rateIn(ms, ev.id, ev.rating)
}

/** A mate's subagents with their transcripts, oldest first, kept current. */
export function useSubagents(bridge: Shell, mateId: string): SubagentDetail[] {
  const [agents, setAgents] = useState<SubagentDetail[]>([])
  useEffect(() => {
    if (!mateId) {
      setAgents([])
      return
    }
    setAgents([])
    const sync = syncList(bridge, {
      load: () => bridge.api<SubagentDetail[]>('GET', `/v1/mates/${mateId}/subagents`),
      pick: (ev) => (ev.type === 'subagent' && ev.mate_id === mateId ? ev : undefined),
      fold: mergeSubagent,
      set: setAgents,
      mate: mateId,
    })
    return sync.stop
  }, [bridge, mateId])
  return agents
}

/** A mate's artifacts by id, each at its newest version, kept current. */
export function useArtifacts(bridge: Shell, mateId: string): Map<string, ArtifactView> {
  const [all, setAll] = useState<Map<string, ArtifactView>>(new Map())
  useEffect(() => {
    setAll(new Map())
    if (!mateId) return
    let live = true
    const off = onMateEvent(bridge, mateId, (ev) => {
      if (ev.type === 'artifact') setAll((m) => mergeArtifact(m, ev.artifact))
    })
    bridge
      .api<ArtifactView[]>('GET', `/v1/artifacts?mate=${encodeURIComponent(mateId)}`)
      .catch(() => [] as ArtifactView[])
      .then((list) => live && setAll((m) => list.reduce(mergeArtifact, m)))
    return () => {
      live = false
      off()
    }
  }, [bridge, mateId])
  return all
}

/**
 * The comments on these docs, by artifact id, oldest first, kept current
 * (docs/ARTIFACTS-PHASE-3.md, C7). Each doc's list is read once.
 */
export function useArtifactComments(bridge: Shell, ids: readonly string[]): Map<string, ArtifactComment[]> {
  const [all, setAll] = useState<Map<string, ArtifactComment[]>>(new Map())
  const read = useRef(new Set<string>())
  useEffect(
    () =>
      bridge.onEvent((ev) => {
        if (ev.type === 'artifact_comment') setAll((m) => mergeComment(m, ev.comment))
      }),
    [bridge],
  )
  const key = ids.join()
  useEffect(() => {
    for (const id of ids) {
      if (read.current.has(id)) continue
      read.current.add(id)
      bridge
        .api<ArtifactComment[]>('GET', `/v1/artifacts/${id}/comments`)
        .then((list) => setAll((m) => list.reduce(mergeComment, m)))
        .catch(() => read.current.delete(id))
    }
  }, [bridge, key])
  return all
}

/** Folds one `agent` event into the list: the new summary, and new lines added. */
export function mergeSubagent(list: SubagentDetail[], ev: Extract<StreamEvent, { type: 'subagent' }>): SubagentDetail[] {
  const i = list.findIndex((a) => a.id === ev.subagent.id)
  const prev = i >= 0 ? list[i].entries : []
  const seen = new Set(prev.map((e) => `${e.at}|${e.kind}|${e.text}`))
  const added = (ev.entries ?? []).filter((e) => !seen.has(`${e.at}|${e.kind}|${e.text}`))
  const next: SubagentDetail = { ...ev.subagent, entries: [...prev, ...added].slice(-400) }
  return i >= 0 ? list.map((a, j) => (j === i ? next : a)) : [...list, next]
}

/** A mate's recent turns, live: steps and the text being written. Oldest first. */
export function useTurns(bridge: Shell, mateId: string): TurnView[] {
  const [turns, setTurns] = useState<TurnView[]>([])
  useEffect(() => {
    if (!mateId) {
      setTurns([])
      return
    }
    setTurns([])
    const sync = syncList(bridge, {
      load: () => bridge.api<TurnView[]>('GET', `/v1/mates/${mateId}/turns`),
      pick: (ev) => (ev.type === 'turn' && ev.mate_id === mateId ? ev : undefined),
      fold: (ts, ev) => {
        // A missed append would hold the draft until ttyld next sends it
        // whole; read the turns again instead.
        if (draftGap(ts, ev)) queueMicrotask(sync.resync)
        return mergeTurn(ts, ev)
      },
      set: setTurns,
      mate: mateId,
    })
    return sync.stop
  }, [bridge, mateId])
  return turns
}

/** The draft with `ap` added, when `ap` follows it; else unchanged (a repeat, or after a gap until the draft comes whole). */
function extend(d: TurnDraft | null | undefined, ap: { rev: number; text: string }): TurnDraft | null | undefined {
  return d && d.rev === ap.rev - 1 ? { ...d, text: d.text + ap.text, rev: ap.rev } : d
}

/** A whole draft older than the one shown (a replayed event after a fresh read) doesn't replace it. */
function replace(d: TurnDraft | null | undefined, next: TurnDraft | null): TurnDraft | null | undefined {
  return d?.rev != null && next?.rev != null && next.rev < d.rev ? d : next
}

/**
 * Whether `ev` appends to a draft this list can't extend: it missed an
 * append, or the draft itself. A repeat of one already applied isn't a gap.
 */
export function draftGap(list: TurnView[], ev: Extract<StreamEvent, { type: 'turn' }>): boolean {
  const ap = ev.draft_append
  if (!ap || ev.draft !== undefined || ev.ended_at) return false
  const t = list.find((x) => x.turn === ev.turn)
  if (t?.ended_at) return false
  if (!t?.draft) return true
  return t.draft.rev != null && ap.rev > t.draft.rev + 1
}

/** Folds one `turn` event in: new steps added, earlier ones updated by id, the draft replaced or extended and the plan replaced when sent. */
export function mergeTurn(list: TurnView[], ev: Extract<StreamEvent, { type: 'turn' }>): TurnView[] {
  const i = list.findIndex((t) => t.turn === ev.turn)
  const prev: TurnView = i >= 0 ? list[i] : { turn: ev.turn, started_at: ev.started_at, entries: [] }
  const seen = new Set(prev.entries.map((e) => `${e.at}|${e.kind}|${e.text}`))
  const added = (ev.entries ?? []).filter((e) => !seen.has(`${e.at}|${e.kind}|${e.text}`))
  const entries = [...prev.entries, ...added].slice(-300)
  // As ttyld does: an update changes the newest step with its id, which may
  // be one this same event added.
  for (const u of ev.updates ?? []) {
    let j = entries.length - 1
    while (j >= 0 && entries[j].id !== u.id) j--
    if (j < 0) continue
    const e = entries[j]
    entries[j] = { ...e, status: u.status ?? e.status, exit_code: u.exit_code ?? e.exit_code, ended_at: u.ended_at ?? e.ended_at, output: u.output ?? e.output, text: u.text ?? e.text, input: u.input ?? e.input, edit: u.edit ?? e.edit }
  }
  const next: TurnView = {
    ...prev,
    entries,
    draft: ev.draft !== undefined ? replace(prev.draft, ev.draft) : ev.draft_append ? extend(prev.draft, ev.draft_append) : prev.draft,
    plan: ev.plan ?? prev.plan,
    ended_at: ev.ended_at ?? prev.ended_at ?? null,
    marks: ev.marks ? { ...prev.marks, ...ev.marks } : prev.marks,
  }
  if (next.ended_at) next.draft = null
  return i >= 0 ? list.map((t, j) => (j === i ? next : t)) : [...list, next].slice(-9)
}

/** The sticky target, shared by every window. */
export function useTarget(bridge: Shell): [Target[], (t: Target[]) => void] {
  const [target, setLocal] = useState<Target[]>([])
  const ref = useRef(target)
  ref.current = target
  useEffect(() => bridge.onTarget(setLocal), [bridge])
  const set = useCallback(
    (t: Target[]) => {
      setLocal(t)
      bridge.setTarget(t)
    },
    [bridge],
  )
  return [target, set]
}

export function label(c: Pick<MateView, 'number' | 'name'>): string {
  return c.name ? `#${c.number} ${c.name}` : `#${c.number}`
}

export function ago(ms: number): string {
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000))
  if (s < 60) return t('just now')
  const m = Math.round(s / 60)
  if (m < 60) return `${m} min`
  const h = Math.round(m / 60)
  if (h < 24) return `${h} h`
  return `${Math.round(h / 24)} d`
}
