import { describe as group, expect, test } from 'bun:test'
import { describe, fromCron, isGithub, outcome, toCron, until, type Preset } from './schedule.ts'

group('presets round-trip through cron', () => {
  const cases: [Preset, string][] = [
    [{ kind: 'daily', hour: 8, minute: 0 }, '0 8 * * *'],
    [{ kind: 'weekdays', hour: 9, minute: 30 }, '30 9 * * 1-5'],
    [{ kind: 'weekly', day: 5, hour: 17, minute: 0 }, '0 17 * * 5'],
    [{ kind: 'hourly', minute: 15 }, '15 * * * *'],
  ]
  for (const [p, cron] of cases) {
    test(cron, () => {
      expect(toCron(p)).toBe(cron)
      expect(fromCron(cron)).toEqual(p)
    })
  }

  test('names, aliases and anything else', () => {
    expect(fromCron('0 8 * * mon-fri')).toEqual({ kind: 'weekdays', hour: 8, minute: 0 })
    expect(fromCron('0 9 * * sun')).toEqual({ kind: 'weekly', day: 0, hour: 9, minute: 0 })
    expect(fromCron('0 9 * * 7')).toEqual({ kind: 'weekly', day: 0, hour: 9, minute: 0 })
    expect(fromCron('@daily')).toEqual({ kind: 'daily', hour: 0, minute: 0 })
    expect(fromCron('*/10 9-17 * * 1-5')).toEqual({ kind: 'custom', cron: '*/10 9-17 * * 1-5' })
  })
})

test('describe', () => {
  expect(describe('0 8 * * 1-5')).toBe('Weekdays at 08:00')
  expect(describe('5 18 * * *')).toBe('Every day at 18:05')
  expect(describe('0 17 * * 5')).toBe('Fridays at 17:00')
  expect(describe('@hourly')).toBe('Every hour')
  expect(describe('15 * * * *')).toBe('Every hour at :15')
  expect(describe('@monthly')).toBe('The 1st of every month at 00:00')
  expect(describe('*/10 9-17 * * 1-5')).toBe('Cron: */10 9-17 * * 1-5')
  expect(describe('30 9 1 * *')).toBe('Monthly on the 1st at 09:30')
  expect(describe('0 7 22 * *')).toBe('Monthly on the 22nd at 07:00')
})

test('until', () => {
  const now = new Date(2026, 10, 25, 10, 0).getTime()
  expect(until(null, now)).toBe('paused')
  expect(until(now + 30_000, now)).toBe('in under a minute')
  expect(until(now + 5 * 60_000, now)).toBe('in 5 min')
  expect(until(new Date(2026, 10, 25, 18, 30).getTime(), now)).toBe('today 18:30')
  expect(until(new Date(2026, 10, 26, 8, 0).getTime(), now)).toBe('tomorrow 08:00')
  expect(until(new Date(2026, 10, 30, 8, 0).getTime(), now)).toBe('Mon 08:00')
  expect(until(new Date(2026, 11, 9, 8, 0).getTime(), now)).toBe('9 Dec 08:00')
})

test('outcome', () => {
  expect(outcome(null)).toEqual({ tone: 'none', text: 'never run' })
  expect(outcome('sent')).toEqual({ tone: 'ok', text: 'sent' })
  expect(outcome('skipped: 30 routine runs today in `default`').tone).toBe('warn')
  expect(outcome('skipped: 9 mates are open; close one first').text).toBe('9 mates are open; close one first')
})

test('github schedules', () => {
  const s = toCron({ kind: 'github', repo: 'warpy-ai/clippy', events: ['pr_merged', 'ci_failed'] })
  expect(s).toBe('github warpy-ai/clippy pr_merged,ci_failed')
  expect(fromCron(s)).toEqual({ kind: 'github', repo: 'warpy-ai/clippy', events: ['pr_merged', 'ci_failed'] })
  expect(isGithub(s)).toBe(true)
  expect(isGithub('0 8 * * 1-5')).toBe(false)
  expect(describe(s)).toBe('When a pull request merges or a workflow run fails in warpy-ai/clippy')
  expect(describe('github o/r release')).toBe('When a release is published in o/r')
  expect(describe('github o/r pr_opened,issue_opened,comment')).toBe(
    'When a pull request opens, an issue opens or someone comments in o/r',
  )
})
