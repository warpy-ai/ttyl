import { describe, expect, test } from 'bun:test'
import { canInvite, guestIn, inRoster, leadOf, rosters } from './roster.ts'
import type { MateView } from './types.ts'

const mate = (number: number, workspace: number, extra: Partial<MateView> = {}) => ({ id: `c_${number}`, number, workspace, ...extra }) as MateView

describe("a project's roster", () => {
  const research = mate(4, 1, { global: true, invited: [2, 3] })
  const pm = mate(2, 2)
  const code = mate(1, 1)
  const helper = mate(9, 1, { parent: 'c_1' })

  test('is its own mates by number, then the global mates invited in; helpers are in none', () => {
    const r = rosters([research, pm, code, helper])
    expect([...r.keys()]).toEqual([1, 2, 3])
    expect(r.get(1)!.map((m) => m.id)).toEqual(['c_1', 'c_4'])
    expect(r.get(2)!.map((m) => m.id)).toEqual(['c_2', 'c_4'])
    expect(r.get(3)!.map((m) => m.id)).toEqual(['c_4'])
  })

  test('a guest can be removed only where it was invited, and only a global mate is invited', () => {
    expect([1, 2, 3, 4].filter((n) => inRoster(research, n))).toEqual([1, 2, 3])
    expect([1, 2, 3, 4].filter((n) => guestIn(research, n))).toEqual([2, 3])
    expect([1, 2, 3, 4].filter((n) => canInvite(research, n))).toEqual([4])
    expect([1, 2, 3].filter((n) => canInvite(pm, n))).toEqual([])
    expect([1, 2, 3].filter((n) => guestIn(pm, n))).toEqual([])
  })

  test("a project's lead is the owner's pick while it is in the roster, else its first own mate (docs/PROJECTS-PHASE-4.md, 4.1)", () => {
    // research is invited into 1 and created first, but a guest isn't the default.
    const first = { ...research, workspace: 2, invited: [1], created_at: 1 }
    const pm = mate(3, 1, { created_at: 2 })
    const review = mate(1, 1, { created_at: 3 })
    const child = mate(5, 1, { created_at: 0, parent: 'c_3' })
    const all = [review, first, child, pm]
    expect(leadOf(1, null, all)?.id).toBe('c_3')
    expect(leadOf(1, 'c_1', all)?.id).toBe('c_1')
    expect(leadOf(1, 'c_4', all)?.id).toBe('c_4')
    // An archived pick (gone from the list), a helper, or one outside the roster falls back.
    expect(leadOf(1, 'c_gone', all)?.id).toBe('c_3')
    expect(leadOf(1, 'c_5', all)?.id).toBe('c_3')
    expect(leadOf(3, 'c_4', all)).toBeUndefined()
  })
})
