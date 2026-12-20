import { expect, test } from 'bun:test'
import { mapStart, mateCounts, periodStart, seriesOf, summary, ymd } from './team-activity.ts'

// The Activity tab's numbers (H1, H2): a map's days in total, its busiest
// day, and each mate's runs shipped in a period against the top one.

const today = new Date(2026, 11, 16) // a Wednesday
const day = (date: string, count: number) => ({ date, count })

test('the map starts on the Monday a year of weeks before this one', () => {
  expect(ymd(mapStart(today, 53))).toBe('2025-12-15')
  expect(ymd(mapStart(new Date(2026, 11, 20), 53))).toBe('2025-12-15') // a Sunday ends its own week
})

test('a period starts on this week’s Monday, the 1st, or 1 January', () => {
  expect(periodStart('week', today)).toBe('2026-12-14')
  expect(periodStart('week', new Date(2026, 11, 20))).toBe('2026-12-14')
  expect(periodStart('month', today)).toBe('2026-12-01')
  expect(periodStart('year', today)).toBe('2026-01-01')
})

test('the total counts the days from the first on, and the busiest is the later of a tie', () => {
  const days = [day('2025-12-14', 50), day('2026-03-02', 6), day('2026-09-09', 8), day('2026-11-10', 8), day('2026-12-16', 2)]
  expect(summary(days, '2025-12-15')).toEqual({ total: 24, busiest: { date: '2026-11-10', count: 8 } })
  expect(summary([], '2025-12-15')).toEqual({ total: 0, busiest: null })
})

test('the headline counts runs shipped or every handoff and merge; an older ttyld sends no runs', () => {
  const view = { days: [day('2026-12-01', 5)], repos: [], shipped: [day('2026-12-01', 2)] }
  expect(seriesOf(view, 'shipped')).toEqual([day('2026-12-01', 2)])
  expect(seriesOf(view, 'moves')).toEqual([day('2026-12-01', 5)])
  expect(seriesOf({ days: [], repos: [] }, 'shipped')).toEqual([])
})

test('each mate’s runs in the period rank it, and none leaves it out', () => {
  const runs = (mate_id: string, role: string, ...days: { date: string; count: number }[]) => ({ mate_id, role, days })
  const view = {
    days: [],
    repos: [],
    mate_runs: [
      runs('review', 'review', day('2026-12-15', 2)),
      runs('eng', 'eng', day('2026-12-01', 9), day('2026-12-14', 3), day('2026-12-16', 1)),
      runs('router', 'router', day('2026-12-14', 2)),
      runs('pm', 'pm', day('2026-12-01', 4)),
    ],
  }
  expect(mateCounts(view, periodStart('week', today))).toEqual([
    { mate_id: 'eng', role: 'eng', count: 4 },
    { mate_id: 'review', role: 'review', count: 2 },
    { mate_id: 'router', role: 'router', count: 2 },
  ])
  expect(mateCounts(view, periodStart('month', today)).map((m) => [m.mate_id, m.count])).toEqual([
    ['eng', 13],
    ['pm', 4],
    ['review', 2],
    ['router', 2],
  ])
  expect(mateCounts({ days: [], repos: [] }, '2026-01-01')).toEqual([])
})
