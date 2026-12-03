import { describe, expect, test } from 'bun:test'
import { OVERFLOW, foldTabs, tabWidth } from './Workspaces.tsx'

describe('a tab', () => {
  test('its stack stops at three tiles: more mates only add "+N"', () => {
    expect(tabWidth(1, 3, 'ttyl')).toBeGreaterThan(tabWidth(1, 1, 'ttyl'))
    expect(tabWidth(1, 9, 'ttyl') - tabWidth(1, 3, 'ttyl')).toBeLessThan(30)
    expect(tabWidth(1, 9, 'ttyl')).toBe(tabWidth(1, 4, 'ttyl'))
  })

  test('a long name truncates past 150 px', () => {
    expect(tabWidth(1, 2, 'x'.repeat(40))).toBe(tabWidth(1, 2, 'x'.repeat(400)))
  })
})

describe('more workspaces than fit', () => {
  // Thirty projects: no cap on workspaces.
  const thirty = Array.from({ length: 30 }, (_, i) => {
    const n = i + 1
    const mates = n % 7 === 0 ? 2 : 0
    return { n, mates, needs: false, width: tabWidth(n, mates, `project-${n}`) }
  })
  const width = (ns: number[]) => thirty.filter((x) => ns.includes(x.n)).reduce((s, x) => s + x.width + 3, -3)

  test('everything shows while it fits', () => {
    expect(foldTabs(thirty.slice(0, 3), 1, 2000)).toEqual({ shown: [1, 2, 3], folded: [] })
  })

  test('folds the rest into "…", keeping the current one, then those needing you, then those with mates', () => {
    const many = thirty.map((x) => (x.n === 25 ? { ...x, mates: 1, needs: true } : x))
    const { shown, folded } = foldTabs(many, 17, 600)
    expect(folded.length).toBeGreaterThan(0)
    expect(shown).toContain(17)
    expect(shown).toContain(25)
    // Number order, and nothing lost.
    expect(shown).toEqual([...shown].sort((a, b) => a - b))
    expect([...shown, ...folded].sort((a, b) => a - b)).toEqual(thirty.map((x) => x.n))
    // Every workspace with mates shows before any empty one.
    const withMates = many.filter((x) => x.mates > 0).map((x) => x.n)
    if (folded.some((n) => withMates.includes(n))) expect(shown.every((n) => n === 17 || withMates.includes(n))).toBe(true)
    // Among equals the highest numbers fold first.
    const emptyShown = shown.filter((n) => !withMates.includes(n) && n !== 17)
    const emptyFolded = folded.filter((n) => !withMates.includes(n))
    if (emptyShown.length && emptyFolded.length) expect(Math.max(...emptyShown)).toBeLessThan(Math.min(...emptyFolded))
  })

  test('what shows, plus "…", fits the room', () => {
    for (const room of [200, 600, 1200]) {
      const { shown } = foldTabs(thirty, 1, room)
      expect(width(shown) + OVERFLOW).toBeLessThanOrEqual(room)
    }
  })
})
