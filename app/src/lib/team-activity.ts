// The coding team's activity in numbers, for its graph (Team tab) and the
// Project home's Activity tab (H1): the year the graph shows, its busiest
// day, and the last 7 days by mate. ttyld counts (`GET /v1/factory/activity`);
// this adds up what it sent.

import type { ActivityView } from './types.ts'

/** The graph's width: a year of weeks. */
export const WEEKS = 52

const pad = (n: number) => String(n).padStart(2, '0')
/** `YYYY-MM-DD` in local time, the way ttyld names its days. */
export const ymd = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`

/** The graph's first day: the Sunday `weeks - 1` weeks before this week's. */
export const firstDay = (today: Date, weeks = WEEKS) =>
  new Date(today.getFullYear(), today.getMonth(), today.getDate() - (weeks - 1) * 7 - today.getDay())

export interface ActivitySummary {
  /** Handoffs and merges over the days the graph shows. */
  total: number
  /** The day with the most, the later of a tie; none without any. */
  busiest: { date: string; count: number } | null
  /** Each mate's last 7 days, most first; `share` is its count over the top one's, for its bar. */
  mates: { mate_id: string; count: number; share: number }[]
}

export function activitySummary(view: ActivityView, today: Date): ActivitySummary {
  const from = ymd(firstDay(today))
  let total = 0
  let busiest: ActivitySummary['busiest'] = null
  for (const { date, count } of view.days) {
    if (date < from) continue
    total += count
    if (count > 0 && (!busiest || count > busiest.count || (count === busiest.count && date > busiest.date))) busiest = { date, count }
  }
  const mates = view.mates ?? []
  const top = Math.max(0, ...mates.map((m) => m.count))
  return { total, busiest, mates: mates.map((m) => ({ ...m, share: top ? m.count / top : 0 })) }
}
