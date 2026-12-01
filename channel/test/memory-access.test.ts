import { describe, expect, test } from 'bun:test'
import { symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { memoryAccess, memoryRoots, type FileOp } from '../src/memory-access.ts'
import { memoryLayout } from './memory-layout.ts'

describe('memory access', () => {
  const m = memoryLayout()
  const access = (op: FileOp, ...paths: string[]) => memoryAccess(m.roots, { op, paths }, m.repo)

  test("its own and its project's memory are read and written without asking", () => {
    expect(access('write', join(m.own, 'memory/role.md'))).toBe('allow')
    expect(access('write', join(m.project, 'memory/deploys.md'))).toBe('allow')
    // A folder that doesn't exist yet, like 3.6's consolidation copy.
    expect(access('write', join(m.project, 'consolidation/memory/deploys.md'))).toBe('allow')
    expect(access('read', join(m.project, 'CLAUDE.md'))).toBe('allow')
    expect(access('write', join(m.own, 'memory/a.md'), join(m.project, 'memory/b.md'))).toBe('allow')
  })

  test("a teammate's memory is read without asking and never written", () => {
    expect(access('read', join(m.teammate, 'memory/stripe.md'))).toBe('allow')
    expect(access('read', join(m.teammate, 'memory'))).toBe('allow')
    // A teammate whose folder ttyld hasn't made yet.
    expect(access('read', join(m.root, 'm/mates/c_new/memory/x.md'))).toBe('allow')
    expect(access('write', join(m.teammate, 'memory/stripe.md'))).toBe('ask')
  })

  test("another project's memory, a mate outside the roster and the repository ask", () => {
    expect(access('read', join(m.other, 'memory/secret.md'))).toBe('ask')
    expect(access('write', join(m.other, 'memory/secret.md'))).toBe('ask')
    expect(access('read', join(m.stranger, 'memory'))).toBe('ask')
    expect(access('write', join(m.repo, 'README.md'))).toBe('ask')
    expect(access('write', 'README.md')).toBe('ask')
    // One path outside is enough.
    expect(access('write', join(m.own, 'memory/a.md'), join(m.repo, 'a.md'))).toBe('ask')
    // A folder that only starts with the same name.
    expect(access('write', `${m.project}0/memory/x.md`)).toBe('ask')
  })

  test('no call or no path asks', () => {
    expect(memoryAccess(m.roots, null, m.repo)).toBe('ask')
    expect(access('write')).toBe('ask')
  })

  test('a path with `..` asks, even one that lands back in memory', () => {
    expect(access('write', join(m.own, 'memory/../../../../repo/x.md'))).toBe('ask')
    expect(access('write', `${m.own}/memory/../../../../repo/x.md`)).toBe('ask')
    expect(access('write', `${m.own}/memory/../memory/x.md`)).toBe('ask')
    expect(access('read', `${m.teammate}/../c_9/memory`)).toBe('ask')
  })

  test('a symlink out of memory asks, one into it counts as memory', () => {
    symlinkSync(m.repo, join(m.own, 'memory/out'))
    expect(access('write', join(m.own, 'memory/out/x.md'))).toBe('ask')
    expect(access('write', join(m.own, 'memory/out'))).toBe('ask')
    // A link that points nowhere yet would create its target outside.
    symlinkSync(join(m.repo, 'new.md'), join(m.own, 'memory/dangling.md'))
    expect(access('write', join(m.own, 'memory/dangling.md'))).toBe('ask')
    symlinkSync(join(m.own, 'memory'), join(m.repo, 'into'))
    expect(access('write', join(m.repo, 'into/x.md'))).toBe('allow')
    expect(access('write', 'into/x.md')).toBe('allow')
  })

  test('the folders come from the environment once; a missing variable is no folder', () => {
    const none = memoryRoots({})
    expect(none).toEqual({ write: [], read: [] })
    expect(memoryAccess(none, { op: 'write', paths: [join(m.own, 'memory/x.md')] }, m.repo)).toBe('ask')
    // A helper has no memory of its own.
    const helper = memoryRoots({ TTYL_PROJECT_MEMORY: m.project })
    expect(memoryAccess(helper, { op: 'write', paths: [join(m.own, 'memory/x.md')] }, m.repo)).toBe('ask')
    expect(memoryAccess(helper, { op: 'write', paths: [join(m.project, 'memory/x.md')] }, m.repo)).toBe('allow')
  })
})
