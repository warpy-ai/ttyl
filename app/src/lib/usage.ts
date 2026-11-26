// The plan usage meter in the input bar (docs/DESIGN.md, "Usage"). The
// numbers are what Claude Code told the mates' sessions; ttyl never asks
// Anthropic itself.

import type { UsageView, UsageWindow } from './types.ts'

/** The meter shows once a window is this full, or getting close says so. */
export const SHOW_FROM = 50

export function windowLabel(kind: string): string {
  switch (kind) {
    case 'five_hour':
      return '5-hour'
    case 'seven_day':
      return 'Weekly'
    case 'seven_day_opus':
      return 'Weekly Opus'
    case 'seven_day_sonnet':
      return 'Weekly Sonnet'
    default:
      return kind.replace(/_/g, ' ')
  }
}

/** `14:30` today, `tomorrow 09:00`, or `Fri 09:00`. */
export function resetLabel(at: number, now = Date.now()): string {
  const d = new Date(at)
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  const day = (t: number) => {
    const x = new Date(t)
    return new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime()
  }
  const days = Math.round((day(at) - day(now)) / 86_400_000)
  if (days <= 0) return hm
  if (days === 1) return `tomorrow ${hm}`
  return `${d.toLocaleDateString('en', { weekday: 'short' })} ${hm}`
}

export interface Meter {
  level: 'ok' | 'warning' | 'limited'
  /** Percent of the fullest window, when known. */
  used: number | null
  /** The fullest window. */
  window: UsageWindow
  /** One line per window, for the tooltip. */
  lines: string[]
}

/** The meter to show, or null when there is nothing worth showing yet. */
export function meterOf(u: UsageView | null, now = Date.now()): Meter | null {
  if (!u || !u.windows.length) return null
  const rank = (w: UsageWindow) => (w.status === 'limited' ? 2 : w.status === 'warning' ? 1 : 0)
  const top = [...u.windows].sort((a, b) => rank(b) - rank(a) || (b.used ?? -1) - (a.used ?? -1))[0]!
  const level = top.status === 'limited' ? 'limited' : top.status === 'warning' ? 'warning' : 'ok'
  if (level === 'ok' && (top.used ?? 0) < SHOW_FROM) return null
  const lines = u.windows.map((w) => {
    const pct = w.used != null ? `${Math.round(w.used)}% used` : w.status === 'limited' ? 'limit hit' : w.status === 'warning' ? 'getting close' : 'fine'
    const reset = w.resets_at ? `, resets ${resetLabel(w.resets_at, now)}` : ''
    return `${windowLabel(w.kind)}: ${pct}${reset}`
  })
  return { level, used: top.used != null ? Math.round(top.used) : null, window: top, lines }
}
