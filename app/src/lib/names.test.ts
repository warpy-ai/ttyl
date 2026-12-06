import { describe, expect, test } from 'bun:test'
import { nameProblem, renameMate } from './names.ts'
import type { Bridge } from './bridge.ts'

const me = { id: 'a', name: 'scout', workspace: 1 }
const mates = [me, { id: 'b', name: 'api', workspace: 1 }, { id: 'c', name: 'web', workspace: 2 }]

describe('nameProblem', () => {
  test('accepts good names, any case, and clearing', () => {
    expect(nameProblem('Invoices', me, mates)).toBeNull()
    expect(nameProblem('pr-bot2', me, mates)).toBeNull()
    expect(nameProblem('', me, mates)).toBeNull()
    // Names repeat across workspaces.
    expect(nameProblem('web', me, mates)).toBeNull()
  })
  test('says why a name is refused', () => {
    expect(nameProblem('a'.repeat(17), me, mates)).toContain('16')
    expect(nameProblem('9lives', me, mates)).toContain('letter')
    expect(nameProblem('my mate', me, mates)).toContain('dashes')
    expect(nameProblem('All', me, mates)).toContain('reserved')
    expect(nameProblem('Call', me, mates)).toContain('reserved')
    expect(nameProblem('unhinged', me, mates)).toContain('reserved')
    expect(nameProblem('API', me, mates)).toContain('taken')
  })
})

describe('renameMate', () => {
  const bridge = (fail?: string) => {
    const calls: unknown[] = []
    const b = {
      api: async (...args: unknown[]) => {
        calls.push(args)
        if (fail) throw fail
        return null
      },
    } as unknown as Bridge
    return { b, calls }
  }
  test('patches the name, and skips the call when nothing changes', async () => {
    const { b, calls } = bridge()
    expect(await renameMate(b, me, '  Morning ', mates)).toBeNull()
    expect(calls).toEqual([['PATCH', '/v1/mates/a', { name: 'Morning' }]])
    expect(await renameMate(b, me, 'scout', mates)).toBeNull()
    expect(calls.length).toBe(1)
  })
  test('refuses before calling ttyld, and words its conflicts', async () => {
    const { b, calls } = bridge()
    expect(await renameMate(b, me, 'all', mates)).toContain('reserved')
    expect(calls.length).toBe(0)
    const taken = bridge('a mate named `x` is open in workspace 1')
    expect(await renameMate(taken.b, me, 'x', [])).toBe('x is taken in this workspace.')
  })
})
