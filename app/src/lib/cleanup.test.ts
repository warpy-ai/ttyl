import { expect, test } from 'bun:test'
import { cleanupLine, keptIn, shortPath } from './cleanup.ts'

const v = (removed: number, branches: number, last_run?: number) => ({
  last_run,
  removed: Array(removed).fill('/p'),
  deleted_branches: Array(branches).fill('/r: b'),
  kept: [
    { mate_id: 'c_1', workspace: 2, path: '/p/eng/workspaces/c_1/api', reason: 'uncommitted changes' },
    { mate_id: 'c_2', path: '/src/web', branch: 'ttyl/x', reason: 'unpushed commits' },
  ],
})

test('cleanupLine', () => {
  expect(cleanupLine(v(0, 0), 0)).toBe('No cleanup yet. ttyl tidies up once a day.')
  expect(cleanupLine(v(3, 1, 0), 2 * 3_600_000)).toBe('Cleaned up 2 hours ago: removed 3 worktrees and deleted 1 branch.')
  expect(cleanupLine(v(1, 2, 0), 10_000)).toBe('Cleaned up just now: removed 1 worktree and deleted 2 branches.')
  expect(cleanupLine(v(0, 0, 0), 5 * 60_000)).toBe('Cleaned up 5 min ago: nothing to remove.')
})

test('keptIn and shortPath', () => {
  expect(keptIn(v(0, 0), 2).map((k) => k.mate_id)).toEqual(['c_1'])
  expect(keptIn(v(0, 0), 1).map((k) => k.mate_id)).toEqual(['c_2'])
  expect(shortPath('/p/eng/workspaces/c_1/api')).toBe('c_1/api')
})
