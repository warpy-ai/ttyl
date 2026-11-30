import { describe, expect, test } from 'bun:test'
import { BIG, OVERFLOW, SMALL, TINY, fitWorkspaces, foldWorkspaces, rowWidth } from './Workspaces.tsx'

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

describe('more workspaces than fit', () => {
  // Thirty projects: no cap on workspaces.
  const thirty = Array.from({ length: 30 }, (_, i) => ({ n: i + 1, count: i % 7 === 0 ? 2 : 0, label: i + 1 >= 10 ? 8 : 0 }))

  test('everything shows while it fits', () => {
    expect(foldWorkspaces(groups, 1, 2000)).toEqual({ shown: [1, 2, 3], folded: [] })
  })

  test('folds the rest into "…", keeping the current one, then those needing you, then those with mates', () => {
    const many = thirty.map((g) => (g.n === 25 ? { ...g, count: 1, needs: true } : g))
    const { shown, folded } = foldWorkspaces(many, 17, 300)
    expect(folded.length).toBeGreaterThan(0)
    expect(shown).toContain(17)
    expect(shown).toContain(25)
    // Number order, and nothing lost.
    expect(shown).toEqual([...shown].sort((a, b) => a - b))
    expect([...shown, ...folded].sort((a, b) => a - b)).toEqual(thirty.map((g) => g.n))
    // Every workspace with mates shows before any empty one.
    const withMates = many.filter((g) => g.count > 0).map((g) => g.n)
    if (folded.some((n) => withMates.includes(n))) expect(shown.every((n) => n === 17 || withMates.includes(n))).toBe(true)
  })

  test('what shows, plus "…", fits the room', () => {
    const room = 260
    const { shown } = foldWorkspaces(thirty, 1, room)
    const fit = fitWorkspaces(
      thirty.filter((g) => shown.includes(g.n)),
      1,
      room - OVERFLOW,
    )
    const kept = thirty.filter((g) => shown.includes(g.n))
    expect(rowWidth(kept.map((g) => ({ ...g, ...fit.get(g.n)! }))) + OVERFLOW).toBeLessThanOrEqual(room)
  })
})
