import { expect, test } from 'bun:test'
import type { MateView } from '../lib/types.ts'
import { startProfile } from './RouterCards.tsx'

const mate = (number: number, name: string, profile: string, workspace = 1) => ({ number, name, profile, workspace }) as MateView

test('a role is not a profile: the new mate takes the profile of the role’s mate', () => {
  const mates = [mate(1, 'desktop-ui', 'default'), mate(2, 'review', 'default')]
  expect(startProfile('review', mates, 1)).toBe('default')
})

test('a mate numbered under the role, or on a profile of that name, counts', () => {
  expect(startProfile('review', [mate(1, 'review-2', 'code')], 1)).toBe('code')
  expect(startProfile('review', [mate(1, 'x', 'review')], 1)).toBe('review')
})

test('review-two and reviewer-2 do not serve review; falls back to default', () => {
  expect(startProfile('review', [mate(1, 'review-two', 'code'), mate(2, 'reviewer-2', 'code')], 1)).toBe('default')
})

test('other workspaces do not count', () => {
  expect(startProfile('review', [mate(1, 'review', 'code', 2)], 1)).toBe('default')
})
