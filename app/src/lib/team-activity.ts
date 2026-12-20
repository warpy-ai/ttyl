// The coding team's activity in numbers, for its graph (Team tab) and the
// Project home's Activity tab (H1, H2): the days a map shows, their total
// and busiest day, and each mate's runs shipped in a period. ttyld counts
// (`GET /v1/factory/activity`); this adds up what it sent.

import type { ActivityView } from './types.ts'

type Days = ActivityView['days']

/** The Team tab graph's width: a year of weeks. */
export const WEEKS = 52
/** H1's map: a year of weeks and this one, each column Monday to Sunday. */
export const MAP_WEEKS = 53

const pad = (n: number) => String(n).padStart(2, '0')
/** `YYYY-MM-DD` in local time, the way ttyld names its days. */
export const ymd = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`

/** The Team tab graph's first day: the Sunday `weeks - 1` weeks before this week's. */
export const firstDay = (today: Date, weeks = WEEKS) =>
  new Date(today.getFullYear(), today.getMonth(), today.getDate() - (weeks - 1) * 7 - today.getDay())

/** A Monday-first map's first day: the Monday `weeks - 1` weeks before this week's. */
export const mapStart = (today: Date, weeks: number) =>
  new Date(today.getFullYear(), today.getMonth(), today.getDate() - (weeks - 1) * 7 - ((today.getDay() + 6) % 7))

/** A day's shade on a map, 0 for none to 4 for a busy one. */
export const level = (count: number): 0 | 1 | 2 | 3 | 4 => (count === 0 ? 0 : count === 1 ? 1 : count <= 3 ? 2 : count <= 6 ? 3 : 4)

/** What the headline counts: runs that reached a merge, or every handoff and merge. */
export type Measure = 'shipped' | 'moves'
export const MEASURES: readonly Measure[] = ['shipped', 'moves']

/** The days `measure` counts; an older ttyld sends no runs shipped. */
export const seriesOf = (view: ActivityView, measure: Measure): Days => (measure === 'shipped' ? (view.shipped ?? []) : view.days)

/** How far back the list by mate counts. */
export type Period = 'week' | 'month' | 'year'
export const PERIODS: readonly Period[] = ['week', 'month', 'year']

/** A period's first day: this week's Monday, the 1st of this month, or 1 January. */
export function periodStart(period: Period, today: Date): string {
  const y = today.getFullYear()
  const m = today.getMonth()
  if (period === 'year') return ymd(new Date(y, 0, 1))
  if (period === 'month') return ymd(new Date(y, m, 1))
  return ymd(new Date(y, m, today.getDate() - ((today.getDay() + 6) % 7)))
}

/** `days` from `from` on: their sum, and the day with the most, the later of a tie. */
export function summary(days: Days, from: string): { total: number; busiest: { date: string; count: number } | null } {
  let total = 0
  let busiest: { date: string; count: number } | null = null
  for (const { date, count } of days) {
    if (date < from) continue
    total += count
    if (count > 0 && (!busiest || count > busiest.count || (count === busiest.count && date > busiest.date))) busiest = { date, count }
  }
  return { total, busiest }
}

export interface MateCount {
  mate_id: string
  role: string
  count: number
}

/** Each mate's runs shipped from `from` on, most first, a tie by id; mates with none are left out. */
export function mateCounts(view: ActivityView, from: string): MateCount[] {
  return (view.mate_runs ?? [])
    .map((m) => ({ mate_id: m.mate_id, role: m.role, count: summary(m.days, from).total }))
    .filter((m) => m.count > 0)
    .sort((a, b) => b.count - a.count || a.mate_id.localeCompare(b.mate_id))
}
