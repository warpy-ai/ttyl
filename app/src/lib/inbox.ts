// The inbox (docs/DESIGN.md, "Inbox"): t3code's email-style groups, as a
// stack above the input bar (⌘0) and an island over the pill. ttyld works
// out each mate's group (`attention`); `attentionOf` mirrors its rule so a
// row moves the moment you read a reply, before the next event arrives.

import type { Attention, LaterReq, MateView, Status } from './types.ts'

/** A mate stalled this long needs you (ttyl-api STALLED_NEEDS_YOU_MS). */
export const STALLED_NEEDS_YOU_MS = 10 * 60_000

export const GROUPS: { id: Attention; label: string }[] = [
  { id: 'needs_you', label: 'Needs you' },
  { id: 'working', label: 'Working' },
  { id: 'later', label: 'Later' },
  { id: 'settled', label: 'Settled' },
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
const URGENCY: Record<Status, number> = { ask: 0, error: 1, stalled: 2, waiting: 3, running: 4 }

/** Open mates by group, newest first. Helpers live in their parent's row. */
export function groupMates(mates: MateView[], now: number): Grouped {
  const out: Grouped = { needs_you: [], working: [], later: [], settled: [] }
  for (const m of mates) if (!m.parent) out[attentionOf(m, now)].push(m)
  const newest = (a: MateView, b: MateView) => b.status_since - a.status_since
  out.needs_you.sort((a, b) => URGENCY[a.status] - URGENCY[b.status] || newest(a, b))
  out.working.sort(newest)
  out.later.sort((a, b) => laterKey(a) - laterKey(b))
  out.settled.sort((a, b) => (b.settled_since ?? 0) - (a.settled_since ?? 0))
  return out
}

/** "Until it changes" sorts last. */
function laterKey(m: MateView) {
  return m.later_until ? m.later_until : Number.MAX_SAFE_INTEGER
}

/** The one line an inbox row shows under the mate's name. */
export function rowLine(m: MateView, now: number): string {
  if (m.later_until != null) return `${laterLabel(m.later_until, now)}${m.last_reply ? ` · ${m.last_reply}` : ''}`
  if (m.status === 'ask') return m.status_note ?? 'Waiting on you'
  if (m.helper_ask) return m.helper_ask
  if (m.status === 'error') return m.status_note ?? 'Hit a problem'
  if (m.back) return `Back from later${m.last_reply ? ` · ${m.last_reply}` : ''}`
  if (m.status === 'stalled') return m.status_note ?? 'Quiet for a while'
  if (m.status === 'running') return m.status_note ?? 'Working'
  return m.last_reply ?? 'Nothing yet'
}

const two = (n: number) => String(n).padStart(2, '0')
const clock = (d: Date) => `${two(d.getHours())}:${two(d.getMinutes())}`

/** "Until 18:00", "Until tomorrow 09:00", "Until it changes". */
export function laterLabel(until: number, now: number): string {
  if (!until) return 'Until it changes'
  const d = new Date(until)
  const today = new Date(now)
  const tomorrow = new Date(now)
  tomorrow.setDate(today.getDate() + 1)
  if (d.toDateString() === today.toDateString()) return `Until ${clock(d)}`
  if (d.toDateString() === tomorrow.toDateString()) return `Until tomorrow ${clock(d)}`
  return `Until ${d.toLocaleDateString(undefined, { weekday: 'short' })} ${clock(d)}`
}

export interface LaterChoice {
  label: string
  req: LaterReq
}

/** The ⌘L menu: 1 hour, this evening (before 17:00), tomorrow 9:00, or until it changes. */
export function laterChoices(now: number): LaterChoice[] {
  const out: LaterChoice[] = [{ label: '1 hour', req: { until: now + 3_600_000 } }]
  const evening = new Date(now)
  evening.setHours(18, 0, 0, 0)
  if (new Date(now).getHours() < 17) out.push({ label: 'This evening', req: { until: evening.getTime() } })
  const morning = new Date(now)
  morning.setDate(morning.getDate() + 1)
  morning.setHours(9, 0, 0, 0)
  out.push({ label: 'Tomorrow 9:00', req: { until: morning.getTime() } })
  out.push({ label: 'When it changes', req: 'changes' })
  return out
}

/** The note after ⌘⏎: who took it, where, and the key that opens it. */
export function backgroundNote(names: string[], workspace?: number, number?: number): string {
  const who = names.join(', ') || 'A new mate'
  const where = workspace ? ` in workspace ${workspace}` : ''
  const key = number && number <= 9 ? ` · ⌘${number} opens` : ''
  return `↗ ${who} ${names.length > 1 ? 'are' : 'is'} on it${where}${key}`
}

/** How many need you, for the count chip and the pill. */
export function needsYouCount(mates: MateView[], now: number): number {
  return mates.filter((m) => !m.parent && attentionOf(m, now) === 'needs_you').length
}

/** "2m", "3h", "2d" for a row's age. */
export function ago(at: number, now: number): string {
  const s = Math.max(0, Math.round((now - at) / 1000))
  if (s < 60) return 'now'
  if (s < 3600) return `${Math.floor(s / 60)}m`
  if (s < 86400) return `${Math.floor(s / 3600)}h`
  return `${Math.floor(s / 86400)}d`
}
