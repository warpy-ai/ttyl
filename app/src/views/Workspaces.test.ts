import { describe, expect, test } from 'bun:test'
import { BIG, SMALL, TINY, fitWorkspaces, rowWidth } from './Workspaces.tsx'

const groups = [
  { n: 1, count: 4 },
  { n: 2, count: 3 },
  { n: 3, count: 1 },
]
const width = (fit: ReturnType<typeof fitWorkspaces>) => rowWidth(groups.map((g) => ({ ...g, ...fit.get(g.n)! })))

describe('workspace row', () => {
  test('the current workspace shows every mate big, the others small', () => {
    const fit = fitWorkspaces(groups, 2, 2000)
    expect(fit.get(2)).toEqual({ size: BIG, shown: 3 })
    expect(fit.get(1)).toEqual({ size: SMALL, shown: 4 })
  })

  test('shrinks the others before the current one, and fits', () => {
    const fit = fitWorkspaces(groups, 1, 340)
    expect(width(fit)).toBeLessThanOrEqual(340)
    expect(fit.get(1)!.shown).toBe(4)
    expect(fit.get(2)!.size).toBeLessThanOrEqual(TINY)
  })

  test('past every plan the current workspace folds into +N', () => {
    const many = [{ n: 1, count: 9 }, ...[2, 3, 4, 5, 6].map((n) => ({ n, count: 1 }))]
    const fit = fitWorkspaces(many, 1, 260)
    expect(fit.get(1)!.shown).toBeLessThan(9)
    expect(fit.get(2)!.shown).toBe(0)
  })

  test('uniform and focus styles', () => {
    expect(fitWorkspaces(groups, 1, 2000, 'uniform').get(2)!.size).toBe(fitWorkspaces(groups, 1, 2000, 'uniform').get(1)!.size)
    expect(fitWorkspaces(groups, 1, 2000, 'focus').get(2)).toEqual({ size: 0, shown: 0 })
  })
})
