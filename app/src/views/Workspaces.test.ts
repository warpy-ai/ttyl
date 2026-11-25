import { describe, expect, test } from 'bun:test'
import { fitWorkspaces, rowWidth } from './Workspaces.tsx'

describe('workspace row', () => {
  const groups = [
    { n: 1, count: 4 },
    { n: 2, count: 3 },
    { n: 3, count: 1 },
  ]
  test('shows up to three icons each when there is room', () => {
    expect([...fitWorkspaces(groups, 1, 2000).values()]).toEqual([3, 3, 1])
  })
  test('folds the busiest other workspaces first to fit', () => {
    const fit = fitWorkspaces(groups, 1, 380)
    expect(rowWidth(groups.map((g) => ({ ...g, shown: fit.get(g.n)! })))).toBeLessThanOrEqual(380)
    expect(fit.get(1)).toBeGreaterThanOrEqual(fit.get(2)!)
  })
  test('stops at numbers only', () => {
    expect([...fitWorkspaces(groups, 1, 10).values()]).toEqual([0, 0, 0])
  })
})
