// The inbox (docs/DESIGN.md, "Inbox"): t3code's email-style groups, as a
// stack above the input bar (Mod+0) and the window's Mod+B column. ttyld works
// out each mate's group (`attention`); `attentionOf` mirrors its rule so a
// row moves the moment you read a reply, before the next event arrives.

import type { Attention, LaterReq, MateView, SessionView, Status } from './types.ts'
import { t, locale } from './i18n/index.ts'
import { hint } from './keys.ts'

/** A mate stalled this long needs you (ttyl-api STALLED_NEEDS_YOU_MS). */
export const STALLED_NEEDS_YOU_MS = 10 * 60_000

export const GROUPS: { id: Attention; label: string }[] = [
  { id: 'needs_you', label: t('Needs you') },
  { id: 'working', label: t('Working') },
  { id: 'later', label: t('Later') },
  { id: 'settled', label: t('Settled') },
]

/** Same rule as `attention_of` in crates/ttyl-api/src/api.rs. */
export function attentionOf(m: MateView, now: number): Attention {
  if (m.later_until != null) return 'later'
  if (m.status === 'ask' || m.status === 'error') return 'needs_you'
  if (m.helper_ask || m.back) return 'needs_you'
  if (m.status === 'stalled') return now - m.status_since >= STALLED_NEEDS_YOU_MS ? 'needs_you' : 'working'
  if (m.status === 'running') return 'working'
  return m.unread > 0 ? 'needs_you' : 'settled'
}

export type Grouped = Record<Attention, MateView[]>

/** Most urgent first within Needs you: asks, then errors, then the rest. */
const URGENCY: Record<Status, number> = { ask: 0, error: 1, stalled: 2, waiting: 3, running: 4, unreachable: 5 }

/**
 * Mates in the roster by group, newest first. Helpers live in their
 * parent's row, and a settled mate whose session settled too shows as that
 * session (`settledRows`), not twice.
 */
export function groupMates(mates: MateView[], now: number, settled: SessionView[] = []): Grouped {
  const out: Grouped = { needs_you: [], working: [], later: [], settled: [] }
  const asSession = new Set(settled.map((s) => s.id))
  for (const m of mates) {
    if (m.parent) continue
    const g = attentionOf(m, now)
    if (g !== 'settled' || !m.session || !asSession.has(m.session)) out[g].push(m)
  }
  const newest = (a: MateView, b: MateView) => b.status_since - a.status_since
  out.needs_you.sort((a, b) => URGENCY[a.status] - URGENCY[b.status] || newest(a, b))
  out.working.sort(newest)
  out.later.sort((a, b) => laterKey(a) - laterKey(b))
  out.settled.sort((a, b) => (b.settled_since ?? 0) - (a.settled_since ?? 0))
  return out
}

/** A settled session in the Settled group, with the mate it belongs to. */
export interface SettledRow {
  session: SessionView
  mate: MateView
}

/** Settled sessions of mates in the roster, newest first. */
export function settledRows(settled: SessionView[], mates: MateView[]): SettledRow[] {
  const byId = new Map(mates.map((m) => [m.id, m]))
  return settled
    .flatMap((session) => {
      const mate = session.mate_id ? byId.get(session.mate_id) : undefined
      return mate && !mate.parent && session.state === 'done' ? [{ session, mate }] : []
    })
    .sort((a, b) => b.session.updated_at - a.session.updated_at)
}

/** Keeps the Settled list current as sessions change on the stream. */
export function mergeSettled(list: SessionView[], s: SessionView): SessionView[] {
  const rest = list.filter((x) => x.id !== s.id)
  return s.state === 'done' ? [s, ...rest] : rest
}

/** "Until it changes" sorts last. */
function laterKey(m: MateView) {
  return m.later_until ? m.later_until : Number.MAX_SAFE_INTEGER
}

/** The one line an inbox row shows under the mate's name. */
export function rowLine(m: MateView, now: number): string {
  if (m.later_until != null) return `${laterLabel(m.later_until, now)}${m.last_reply ? ` · ${m.last_reply}` : ''}`
  if (m.status === 'ask') return m.status_note ?? t('Waiting on you')
  if (m.helper_ask) return m.helper_ask
  if (m.status === 'error') return m.status_note ?? t('Hit a problem')
  if (m.back) return `${t('Back from later')}${m.last_reply ? ` · ${m.last_reply}` : ''}`
  if (m.status === 'stalled') return m.status_note ?? t('Quiet for a while')
  if (m.status === 'running') return m.status_note ?? t('Working')
  return m.last_reply ?? t('Nothing yet')
}

const two = (n: number) => String(n).padStart(2, '0')
const clock = (d: Date) => `${two(d.getHours())}:${two(d.getMinutes())}`

/** "Until 18:00", "Until tomorrow 09:00", "Until it changes". */
export function laterLabel(until: number, now: number): string {
  if (!until) return t('Until it changes')
  const d = new Date(until)
  const today = new Date(now)
  const tomorrow = new Date(now)
  tomorrow.setDate(today.getDate() + 1)
  if (d.toDateString() === today.toDateString()) return t('Until {time}', { time: clock(d) })
  if (d.toDateString() === tomorrow.toDateString()) return t('Until tomorrow {time}', { time: clock(d) })
  return t('Until {day} {time}', { day: d.toLocaleDateString(locale, { weekday: 'short' }), time: clock(d) })
}

export interface LaterChoice {
  label: string
  req: LaterReq
}

/** The Mod+L menu: 1 hour, this evening (before 17:00), tomorrow 9:00, or until it changes. */
export function laterChoices(now: number): LaterChoice[] {
  const out: LaterChoice[] = [{ label: t('1 hour'), req: { until: now + 3_600_000 } }]
  const evening = new Date(now)
  evening.setHours(18, 0, 0, 0)
  if (new Date(now).getHours() < 17) out.push({ label: t('This evening'), req: { until: evening.getTime() } })
  const morning = new Date(now)
  morning.setDate(morning.getDate() + 1)
  morning.setHours(9, 0, 0, 0)
  out.push({ label: t('Tomorrow 9:00'), req: { until: morning.getTime() } })
  out.push({ label: t('When it changes'), req: 'changes' })
  return out
}

/** The note after Mod+Enter: who took it, where, and the key that opens it. */
export function backgroundNote(names: string[], workspace?: number, number?: number): string {
  const who = names.join(', ') || t('A new mate')
  const on = names.length > 1 ? t('{who} are on it', { who }) : t('{who} is on it', { who })
  const where = workspace ? ` ${t('in workspace {n}', { n: workspace })}` : ''
  const key = number && number <= 9 ? ` · ${t('{key} opens', { key: hint('mate', number - 1)! })}` : ''
  return `↗ ${on}${where}${key}`
}

/** How many need you, for the count chip. */
export function needsYouCount(mates: MateView[], now: number): number {
  return mates.filter((m) => !m.parent && attentionOf(m, now) === 'needs_you').length
}

/** "2m", "3h", "2d" for a row's age. */
export function ago(at: number, now: number): string {
  const s = Math.max(0, Math.round((now - at) / 1000))
  if (s < 60) return t('now')
  if (s < 3600) return t('{n}m', { n: Math.floor(s / 60) })
  if (s < 86400) return t('{n}h', { n: Math.floor(s / 3600) })
  return t('{n}d', { n: Math.floor(s / 86400) })
}
