// A mate's sessions (docs/PROJECTS.md, "Session"): /clear saves the one it
// works in and starts a new one, and the box header's session menu (⌘⇧S)
// resumes a saved one.

import { useEffect, useState } from 'react'
import type { Shell } from './bridge.ts'
import type { MessageView, SessionView } from './types.ts'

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
  if (ms[i]!.session !== m.session) return [...ms.slice(0, i), ...ms.slice(i + 1), m]
  return ms.map((x) => (x.id === m.id ? m : x))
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
