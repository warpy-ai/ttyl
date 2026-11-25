import { expect, test } from 'bun:test'
import { activity } from './activity.ts'

test('running notes pick an icon', () => {
  expect(activity('running', 'reading auth.ts')).toBe('researching')
  expect(activity('running', 'editing the date parser')).toBe('writing')
  expect(activity('running', 'running the tests')).toBe('analyzing')
  expect(activity('running', 'pondering')).toBe('thinking')
  expect(activity('running', null)).toBe('thinking')
})

test('other states', () => {
  expect(activity('waiting', 'reading')).toBeNull()
  expect(activity('ask', null)).toBeNull()
  expect(activity('stalled', 'no output for 5 min')).toBe('stalled')
  expect(activity('error', 'crashed')).toBe('error')
})
