// The Project home's Threads tab (docs/DESKTOP-DESIGN-PLAN.md, H2; frame H3):
// one project's sessions as threads, grouped by what they need from you. A
// mate's current session is a thread in the Inbox's group for that mate
// (lib/inbox.ts, `attentionOf`); a finished session the mate moved on from is
// an earlier thread. One model, so the rows and their counts can't disagree.

import { attentionOf, rowLine } from './inbox.ts'
import { t } from './i18n/index.ts'
import { label } from './store.ts'
import type { MateView, SessionView } from './types.ts'

export const THREAD_GROUPS = ['waiting', 'working', 'later', 'earlier'] as const
export type ThreadGroup = (typeof THREAD_GROUPS)[number]

/** What the row's chip says, and its colour. */
export type ThreadTone = 'ask' | 'error' | 'working' | 'later' | 'idle' | 'done'

export type Thread = {
  /** The session's id, or the mate's when it has none yet. */
  id: string
  group: ThreadGroup
  title: string
  line: string
  tone: ThreadTone
  /** When it last changed, for the age at the row's end. */
  at: number
  /** The mate holding it: the row opens its box. */
  mate: MateView | null
  /** A finished session: the row resumes it in its mate's box. */
  session: SessionView | null
}

export type Threads = Record<ThreadGroup, Thread[]>

/** ttyld's title for a session until the owner's first message in it (lib/types.ts, SessionView.title). */
const UNTITLED = 'New session'

export function threadGroupName(g: ThreadGroup): string {
  switch (g) {
    case 'waiting':
      return t('Waiting on you')
    case 'working':
      return t('Working')
    case 'later':
      return t('Later')
    case 'earlier':
      return t('Earlier')
  }
}

export function toneWord(tone: ThreadTone): string {
  switch (tone) {
    case 'ask':
      return t('Asks you')
    case 'error':
      return t('Hit a problem')
    case 'working':
      return t('Working')
    case 'later':
      return t('Later')
    case 'idle':
      return t('Idle')
    case 'done':
      return t('Done')
  }
}

function mateTone(m: MateView, now: number): ThreadTone {
  if (m.status === 'error') return 'error'
  const a = attentionOf(m, now)
  return a === 'needs_you' ? 'ask' : a === 'working' ? 'working' : a === 'later' ? 'later' : 'idle'
}

/**
 * Project `workspace`'s threads. `sessions` are the project's sessions
 * (lib/project.ts, `useProjectSessions`): they title the mates' current
 * ones, and the finished ones no mate holds now are Earlier. `lineOf` words
 * a mate's row (an approval's summary, an offline host), else its inbox line.
 */
export function threadsOf(
  mates: MateView[],
  sessions: SessionView[],
  workspace: number,
  now: number,
  lineOf: (m: MateView) => string | null = () => null,
): Threads {
  const out: Threads = { waiting: [], working: [], later: [], earlier: [] }
  const byId = new Map(sessions.map((s) => [s.id, s]))
  const held = new Set<string>()
  for (const m of mates) {
    if (m.parent || (m.workspace ?? 1) !== workspace) continue
    if (m.session) held.add(m.session)
    const a = attentionOf(m, now)
    // A settled mate that never said anything holds no thread yet.
    if (a === 'settled' && !m.last_reply) continue
    const group: ThreadGroup = a === 'needs_you' ? 'waiting' : a === 'working' ? 'working' : a === 'later' ? 'later' : 'earlier'
    const own = m.session ? byId.get(m.session) : undefined
    out[group].push({
      id: m.session ?? m.id,
      group,
      title: own && own.title !== UNTITLED ? own.title : (m.name ?? label(m)),
      line: `${m.name ?? label(m)}: ${lineOf(m) ?? rowLine(m, now)}`,
      tone: mateTone(m, now),
      at: group === 'earlier' ? (m.settled_since ?? own?.updated_at ?? m.status_since) : m.status_since,
      mate: m,
      session: null,
    })
  }
  const mateOf = new Map(mates.map((m) => [m.id, m]))
  for (const s of sessions) {
    if (s.state !== 'done' || held.has(s.id) || (s.workspace ?? 1) !== workspace) continue
    const mate = s.mate_id ? (mateOf.get(s.mate_id) ?? null) : null
    out.earlier.push({ id: s.id, group: 'earlier', title: s.title, line: mate ? (mate.name ?? label(mate)) : '', tone: 'done', at: s.updated_at, mate, session: s })
  }
  const urgent = (x: Thread) => (x.tone === 'ask' ? 0 : x.tone === 'error' ? 1 : 2)
  out.waiting.sort((a, b) => urgent(a) - urgent(b) || b.at - a.at)
  out.working.sort((a, b) => b.at - a.at)
  out.later.sort((a, b) => (a.mate?.later_until ?? Infinity) - (b.mate?.later_until ?? Infinity))
  out.earlier.sort((a, b) => b.at - a.at)
  return out
}
