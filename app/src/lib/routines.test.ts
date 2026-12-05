import { describe, expect, test } from 'bun:test'
import { byWorkspace, mateNames, mergeRoutine, nextRunLines, openMate, routinesOf, routineWorkspace } from './routines.ts'
import type { MateView, RoutineView } from './types.ts'

const mate = (number: number, name: string | null, workspace?: number, parent?: string) => ({ id: `m${number}`, number, name, workspace, parent, profile: 'default' }) as MateView
const routine = (id: string, mate: string, workspace?: number, extra: Partial<RoutineView> = {}): RoutineView => ({
  id,
  mate,
  profile: 'default',
  workspace,
  schedule: '0 8 * * 1-5',
  prompt: 'brief',
  enabled: true,
  created_at: 0,
  next_run_at: null,
  last_run_at: null,
  last_result: null,
  ...extra,
})

describe('the workspace a routine belongs to', () => {
  const mates = [mate(7, 'reviewer', 3), mate(4, 'reviewer', 2), mate(9, 'brief')]
  test('its own when set', () => expect(routineWorkspace(routine('r', 'reviewer', 5), mates)).toBe(5))
  test("an unscoped one: the lowest-numbered open mate's with its name", () => expect(routineWorkspace(routine('r', 'reviewer'), mates)).toBe(2))
  test('an unscoped one: 1 when no mate has its name, or that mate has no workspace', () => {
    expect(routineWorkspace(routine('r', 'gone'), mates)).toBe(1)
    expect(routineWorkspace(routine('r', 'brief'), mates)).toBe(1)
  })
  test('a helper with the name never counts', () => expect(routineWorkspace(routine('r', 'scout'), [mate(1, 'scout', 4, 'm9')])).toBe(1))
})

describe("a mate's routines", () => {
  const mates = [mate(1, 'reviewer', 1), mate(2, 'reviewer', 2)]
  const list = [routine('a', 'reviewer', 1), routine('b', 'reviewer', 2), routine('c', 'reviewer', 2, { enabled: false }), routine('d', 'pm', 2)]
  test('same name in two workspaces: each sees only its own, enabled ones', () => {
    expect(routinesOf(list, mates[0]!, mates).map((r) => r.id)).toEqual(['a'])
    expect(routinesOf(list, mates[1]!, mates).map((r) => r.id)).toEqual(['b'])
  })
  test('an unnamed mate or a helper has none', () => {
    expect(routinesOf(list, mate(3, null, 1), mates)).toEqual([])
    expect(routinesOf(list, mate(4, 'reviewer', 1, 'm1'), mates)).toEqual([])
  })
})

test('grouped by workspace, lowest first, then by mate', () => {
  const mates = [mate(1, 'pm', 2)]
  const groups = byWorkspace([routine('a', 'zed', 3), routine('b', 'pm'), routine('c', 'eng', 2), routine('d', 'anna', 3)], mates)
  expect(groups.map(([n, rs]) => [n, rs.map((r) => r.id)])).toEqual([
    [2, ['c', 'b']],
    [3, ['d', 'a']],
  ])
})

test("the mate field suggests the workspace's named, top-level mates once each, by number", () => {
  const mates = [mate(5, 'eng', 2), mate(2, 'pm', 2), mate(3, null, 2), mate(4, 'eng', 1), mate(6, 'scout', 2, 'm5')]
  expect(mateNames(mates, 2)).toEqual(['pm', 'eng'])
  expect(openMate(mates, ' eng ', 1)?.id).toBe('m4')
  expect(openMate(mates, 'scout', 2)).toBeUndefined()
  expect(openMate(mates, '', 2)).toBeUndefined()
})

test('the marker lists the soonest run first', () => {
  const now = new Date(2026, 11, 5, 7, 0).getTime()
  const lines = nextRunLines([routine('a', 'pm', 1, { next_run_at: now + 3 * 3_600_000 }), routine('b', 'pm', 1, { next_run_at: now + 10 * 60_000 }), routine('c', 'pm', 1, { schedule: 'github o/r pr_merged' })], now)
  expect(lines.split('\n')).toHaveLength(3)
  expect(lines.split('\n')[0]).toContain('in 10 min')
  expect(lines.split('\n')[2]).toContain('on GitHub events')
})

test('events update the list', () => {
  const a = routine('a', 'pm', 1)
  expect(mergeRoutine([], { type: 'routine', routine: a })).toEqual([a])
  expect(mergeRoutine([a], { type: 'routine', routine: { ...a, enabled: false } })[0]!.enabled).toBe(false)
  expect(mergeRoutine([a], { type: 'routine_deleted', id: 'a' })).toEqual([])
})
