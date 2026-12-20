import { expect, test } from 'bun:test'
import { activitySummary, mateYears } from './team-activity.ts'

// The Activity tab's numbers (H1): the graph's year in total, its busiest
// day, and each mate's bar against the top one.

const today = new Date(2026, 11, 16) // a Wednesday; the graph starts Sunday 21 Dec 2025
const day = (date: string, count: number) => ({ date, count })

test('the total counts the days the graph shows, from its first Sunday on', () => {
  const view = { days: [day('2025-12-20', 50), day('2025-12-21', 1), day('2026-06-01', 4), day('2026-12-16', 2)], repos: [] }
  expect(activitySummary(view, today).total).toBe(7)
})

test('the busiest day is the one with the most, the later of a tie', () => {
  const view = { days: [day('2025-12-01', 20), day('2026-03-02', 6), day('2026-09-09', 8), day('2026-11-10', 8), day('2026-12-01', 2)], repos: [] }
  expect(activitySummary(view, today).busiest).toEqual({ date: '2026-11-10', count: 8 })
})

test('a quiet year has no busiest day', () => {
  const s = activitySummary({ days: [], repos: [] }, today)
  expect(s.total).toBe(0)
  expect(s.busiest).toBeNull()
})

test('each mate’s bar is its count over the top count, in ttyld’s order', () => {
  const view = { days: [], repos: [], mates: [{ mate_id: 'eng', count: 8 }, { mate_id: 'router', count: 4 }, { mate_id: 'review', count: 2 }] }
  expect(activitySummary(view, today).mates).toEqual([
    { mate_id: 'eng', count: 8, share: 1 },
    { mate_id: 'router', count: 4, share: 0.5 },
    { mate_id: 'review', count: 2, share: 0.25 },
  ])
})

test('an older ttyld sends no mates, so there are no rows', () => {
  expect(activitySummary({ days: [day('2026-12-01', 3)], repos: [] }, today).mates).toEqual([])
})

test('each mate’s year sums its days in the graph, busiest first, a tie by id', () => {
  const md = (mate_id: string, date: string, count: number) => ({ mate_id, date, count })
  const view = { days: [], repos: [], mate_days: [md('eng', '2025-12-20', 50), md('eng', '2026-02-01', 3), md('review', '2026-03-01', 4), md('router', '2026-04-01', 3), md('eng', '2026-05-01', 1)] }
  expect(mateYears(view, today).map((y) => [y.mate_id, y.total, y.days.length])).toEqual([
    ['eng', 4, 2],
    ['review', 4, 1],
    ['router', 3, 1],
  ])
})

test('an older ttyld without mate days gives no years', () => {
  expect(mateYears({ days: [], repos: [] }, today)).toEqual([])
})
