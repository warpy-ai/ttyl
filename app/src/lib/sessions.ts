// A mate's sessions (docs/PROJECTS.md, "Session"): /clear saves the one it
// works in and starts a new one, and the box header's session switcher
// (Mod+Shift+S, views/Switcher.tsx) resumes a saved one or picks one up from the
// backlog.

import { useEffect, useState } from 'react'
import type { Shell } from './bridge.ts'
import type { MessageView, Rating, SessionView } from './types.ts'

/** A mate's sessions, newest first, kept current. */
export function useSessions(bridge: Shell, mateId: string): SessionView[] {
  const [sessions, setSessions] = useState<SessionView[]>([])
  useEffect(() => {
    setSessions([])
    if (!mateId) return
    let live = true
    const off = bridge.onEvent((ev) => {
      if (ev.type === 'session') setSessions((l) => mergeSession(l, ev.session, mateId))
    })
    bridge
      .api<SessionView[]>('GET', `/v1/mates/${mateId}/sessions`)
      .then((list) => live && setSessions((l) => l.reduce((acc, s) => mergeSession(acc, s, mateId), list)))
      .catch(() => {})
    return () => {
      live = false
      off()
    }
  }, [bridge, mateId])
  return sessions
}

/** Several mates' sessions in one list, live, newest first: the Captain's journal. */
export function useMatesSessions(bridge: Shell, mateIds: readonly string[]): SessionView[] {
  const [sessions, setSessions] = useState<SessionView[]>([])
  const key = mateIds.join(' ')
  useEffect(() => {
    const ids = new Set(key.split(' ').filter(Boolean))
    setSessions([])
    let live = true
    const take = (l: SessionView[], s: SessionView) => (s.mate_id !== null && ids.has(s.mate_id) ? mergeSession(l, s) : l.filter((x) => x.id !== s.id))
    const off = bridge.onEvent((ev) => {
      if (ev.type === 'session') setSessions((l) => take(l, ev.session))
    })
    for (const id of ids) {
      bridge
        .api<SessionView[]>('GET', `/v1/mates/${id}/sessions`)
        // One the stream already brought is newer than the list's.
        .then((list) => live && setSessions((l) => list.reduce((acc, s) => (acc.some((x) => x.id === s.id && x.updated_at >= s.updated_at) ? acc : take(acc, s)), l)))
        .catch(() => {})
    }
    return () => {
      live = false
      off()
    }
  }, [bridge, key])
  return sessions
}

/**
 * The list with this session in it, newest first. With `mate`, the list is
 * that mate's: a session the owner gave another mate leaves it, and other
 * mates' sessions stay out (docs/PROJECTS-PHASE-4.md, 4.7).
 */
export function mergeSession(list: SessionView[], s: SessionView, mate?: string): SessionView[] {
  if (mate !== undefined && s.mate_id !== mate) return list.some((x) => x.id === s.id) ? list.filter((x) => x.id !== s.id) : list
  return [s, ...list.filter((x) => x.id !== s.id)].sort((a, b) => b.updated_at - a.updated_at)
}

/**
 * The box's messages with `m` in them. A new one goes last, and one sent
 * again replaces itself in place, except one that moved to another session
 * (what you sent while the mate wrapped up): it goes last, where that
 * session starts. With `mate`, the box is that mate's: a message whose
 * session the owner gave another mate leaves it, and other mates' stay out.
 */
export function mergeMessage(ms: MessageView[], m: MessageView, mate?: string): MessageView[] {
  if (mate !== undefined && m.mate_id !== mate) return ms.some((x) => x.id === m.id) ? ms.filter((x) => x.id !== m.id) : ms
  const i = ms.findIndex((x) => x.id === m.id)
  if (i < 0) return [...ms, m]
  // A later place: it landed in a session the mate has just moved into,
  // so it goes where the mate moved, after what it did before.
  const later = m.seq != null && ms[i]!.seq != null && m.seq > ms[i]!.seq!
  if (ms[i]!.session !== m.session || later) return [...ms.slice(0, i), ...ms.slice(i + 1), m]
  return ms.map((x) => (x.id === m.id ? m : x))
}

/** `ms` with reply `id` rated `rating` (`null` clears it); the same list when it doesn't hold that reply. */
export function rateIn(ms: MessageView[], id: string, rating: Rating | null): MessageView[] {
  const i = ms.findIndex((x) => x.id === id)
  if (i < 0 || (ms[i]!.rating ?? null) === rating) return ms
  const { rating: _, ...rest } = ms[i]!
  const next = rating ? { ...rest, rating } : rest
  return ms.map((m, j) => (j === i ? next : m))
}

/**
 * The box's conversation and, apart, what waits for another session: what
 * you sent that the router gave to one of the mate's other sessions, which
 * it moves to once it is idle. Those wait at the end of the box, under
 * what it is doing now, and join the conversation where it moves.
 */
export function splitWaiting(
  ms: MessageView[],
  current: string | undefined,
  queued: ReadonlySet<string>,
): { flow: MessageView[]; waiting: MessageView[] } {
  const waits = (m: MessageView) => m.role === 'user' && !m.wrap_up && !!current && !!m.session && m.session !== current && queued.has(m.id)
  const waiting = ms.filter(waits)
  return waiting.length ? { flow: ms.filter((m) => !waits(m)), waiting } : { flow: ms, waiting }
}

/** A line in the box where the mate moved from one session to another. */
export interface SessionDivider {
  /** Before the message at this index; the end of the list when it is the length. */
  at: number
  /** The session set aside. */
  saved: string
  /** The session it went back to, when that one came earlier in the box. */
  back?: string
}

/**
 * Where the box draws a divider: between two messages of different
 * sessions, and after the last one when the mate has moved on since.
 * Titles come from `sessions`, empty until the list has loaded.
 */
export function sessionDividers(messages: MessageView[], current: string | undefined, sessions: SessionView[]): SessionDivider[] {
  const title = (id: string) => sessions.find((s) => s.id === id)?.title ?? ''
  const out: SessionDivider[] = []
  const seen = new Set<string>()
  let prev: string | undefined
  const step = (next: string | undefined, at: number) => {
    if (prev && next && next !== prev) out.push({ at, saved: title(prev), ...(seen.has(next) ? { back: title(next) } : {}) })
    if (next) {
      seen.add(next)
      prev = next
    }
  }
  messages.forEach((m, i) => step(m.session, i))
  step(current, messages.length)
  return out
}

/** A row in the box's session switcher (docs/PROJECTS-PHASE-6.md, 6.4). */
export type SwitcherRow =
  | { kind: 'new' }
  /** One of this mate's sessions; the current one can't be resumed again. */
  | { kind: 'own'; session: SessionView; current: boolean }
  /** One in the project's backlog, to pick up into this mate. */
  | { kind: 'backlog'; session: SessionView }

const newest = (a: SessionView, b: SessionView) => b.updated_at - a.updated_at

/** Every word of `query` is in the session's title or its agent. */
export function matchSession(s: SessionView, query: string): boolean {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  const text = `${s.title} ${s.imported?.agent ?? s.agent}`.toLowerCase()
  return words.every((w) => text.includes(w))
}

/**
 * The switcher's rows: New session, then the mate's own sessions newest
 * first with the current one marked, then the project's backlog newest
 * first. A query filters the sessions; New session always stays.
 */
export function switcherRows(own: readonly SessionView[], current: string | undefined, backlog: readonly SessionView[], query = ''): SwitcherRow[] {
  const hit = (s: SessionView) => matchSession(s, query)
  return [
    { kind: 'new' },
    ...own.filter(hit).sort(newest).map((s) => ({ kind: 'own' as const, session: s, current: s.id === current })),
    ...backlog.filter((s) => s.state === 'backlog' && hit(s)).sort(newest).map((s) => ({ kind: 'backlog' as const, session: s })),
  ]
}

/** The row the switcher starts on: the newest session that isn't the current one, else New session. */
export function firstPick(rows: readonly SwitcherRow[]): number {
  const i = rows.findIndex((r) => r.kind === 'backlog' || (r.kind === 'own' && !r.current))
  return i < 0 ? 0 : i
}

/** ⇥ (`by` 1) or ⇧⇥ (-1): the first row of the next or the previous group, round the end. */
export function nextGroup(rows: readonly SwitcherRow[], at: number, by: 1 | -1): number {
  const starts = rows.flatMap((r, i) => (i === 0 || rows[i - 1]!.kind !== r.kind ? [i] : []))
  const mine = starts.filter((i) => i <= at).length - 1
  return starts[(mine + by + starts.length) % starts.length]!
}
