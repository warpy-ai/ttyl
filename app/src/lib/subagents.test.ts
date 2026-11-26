import { describe, expect, test } from 'bun:test'
import { mergeSubagent } from './store.ts'
import { subagentLine, visibleSubagents } from '../components/Subagents.tsx'
import type { SubagentDetail, SubagentView } from './types.ts'

const view = (over: Partial<SubagentView> = {}): SubagentView => ({
  id: 't1',
  status: 'running',
  description: 'Find callers',
  background: false,
  tokens: 0,
  tool_uses: 0,
  duration_ms: 0,
  started_at: 0,
  ...over,
})

describe('mergeSubagent', () => {
  test('adds new ones, updates known ones and appends only new lines', () => {
    const line = { kind: 'tool' as const, text: 'Grep x', at: 5 }
    let list: SubagentDetail[] = []
    list = mergeSubagent(list, { type: 'subagent', mate_id: 'm', subagent: view(), entries: [line] })
    expect(list).toHaveLength(1)
    // The same line again (a list fetched after the event) is not doubled.
    list = mergeSubagent(list, { type: 'subagent', mate_id: 'm', subagent: view({ tokens: 9 }), entries: [line] })
    expect(list[0]!.entries).toHaveLength(1)
    expect(list[0]!.tokens).toBe(9)
    list = mergeSubagent(list, { type: 'subagent', mate_id: 'm', subagent: view({ id: 't2' }) })
    expect(list.map((a) => a.id)).toEqual(['t1', 't2'])
  })
})

test('the footer shows running ones and recently finished ones', () => {
  const now = 100 * 60_000
  const old = { ...view({ id: 'old', status: 'completed', ended_at: now - 20 * 60_000 }), entries: [] }
  const fresh = { ...view({ id: 'fresh', status: 'completed', ended_at: now - 60_000 }), entries: [] }
  const live = { ...view({ id: 'live' }), entries: [] }
  expect(visibleSubagents([old, fresh, live], now).shown.map((a) => a.id)).toEqual(['fresh', 'live'])
  const many = Array.from({ length: 6 }, (_, i) => ({ ...view({ id: `r${i}` }), entries: [] }))
  expect(visibleSubagents(many, now)).toMatchObject({ more: 2 })
})

test('the header line says how it went', () => {
  const done = { ...view({ status: 'completed', started_at: 0, ended_at: 48_000, tool_uses: 9 }), entries: [] }
  expect(subagentLine(done, 0)).toBe('done in 48s · 9 tool calls')
  const running = { ...view({ started_at: 0, tool_uses: 1 }), entries: [] }
  expect(subagentLine(running, 72_000)).toBe('running 1m 12s · 1 tool call')
})
