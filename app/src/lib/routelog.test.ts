import { expect, test } from 'bun:test'
import { ruleLabel, withRoute } from './routelog.ts'
import type { RouteLogEntry, RouteView } from './types.ts'

const route = (id: string, state: RouteView['state'] = 'delivered'): RouteView => ({
  id,
  rule: 'router',
  state,
  workspace: 1,
  decision: { continue: { mate_id: 'c_1' } },
})
const entry = (id: string): RouteLogEntry => ({ route: route(id), sent: `sent ${id}`, created_at: 0 })

test('a route the log has changes in place; a new one asks for a reload', () => {
  const log = [entry('rt_2'), entry('rt_1')]
  const undone = withRoute(log, route('rt_1', 'undone'))
  expect(undone.reload).toBe(false)
  expect(undone.log.map((e) => [e.route.id, e.route.state])).toEqual([
    ['rt_2', 'delivered'],
    ['rt_1', 'undone'],
  ])
  expect(undone.log[1]!.sent).toBe('sent rt_1')
  expect(withRoute(log, route('rt_3')).reload).toBe(true)
  expect(withRoute(log, { rule: 'mention' }).reload).toBe(false)
})

test('every rule has a label', () => {
  for (const r of ['mention', 'leading', 'sticky', 'box', 'new', 'only_mate', 'router', 'lead', 'last_used', 'owner', 'handoff', 'import', 'unknown'] as const)
    expect(ruleLabel(r)).not.toBe('')
})
