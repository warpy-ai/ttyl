import { describe, expect, test } from 'bun:test'
import { canInvite, guestIn, inRoster, rosters } from './roster.ts'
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
})
