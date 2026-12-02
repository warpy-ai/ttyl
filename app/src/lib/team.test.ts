import { describe, expect, test } from 'bun:test'
import { applyHandoff, applyMerge, applySession, phaseText, roleOf, runPhase, runTitle } from './team.ts'
import type { HandoffView, MergeView, SessionView } from './types.ts'

const h = (id: string, run: string, from: string, to: string, task: string, at: number): HandoffView => ({
  id,
  run,
  from_id: `c_${from}`,
  from_label: from,
  to_id: `c_${to}`,
  to_label: to,
  task,
  msg_id: `m_${id}`,
  created_at: at,
})

const merge = (state: MergeView['state'], run = 'r1'): MergeView => ({
  id: 'pr1',
  mate_id: 'c_review',
  run,
  repo: 'o/r',
  number: 7,
  url: 'https://github.com/o/r/pull/7',
  summary: 'ok',
  state,
  created_at: 50,
  ...(state === 'merged' ? { resolved_at: 60 } : {}),
})

describe('runs', () => {
  test('handoffs build runs, newest first, without duplicates', () => {
    let runs = applyHandoff([], h('h1', 'r1', '#1 pm', '#2 eng', 'LIN-42: CSV export\nspec', 10))
    runs = applyHandoff(runs, h('h2', 'r2', '#1 pm', '#2 eng', 'LIN-43', 20))
    runs = applyHandoff(runs, h('h3', 'r1', '#2 eng', '#3 review', 'Review o/r#7', 30))
    runs = applyHandoff(runs, h('h3', 'r1', '#2 eng', '#3 review', 'Review o/r#7', 30))
    expect(runs.map((r) => r.id)).toEqual(['r1', 'r2'])
    expect(runs[0]!.steps.length).toBe(2)
    expect(runTitle(runs[0]!)).toBe('LIN-42: CSV export')
    expect(runPhase(runs[0]!)).toBe('working')
  })

  test('merge cards move the run along', () => {
    let runs = applyHandoff([], h('h1', 'r1', '#1 pm', '#2 eng', 'LIN-42', 10))
    expect(applyMerge(runs, merge('open', 'nope'))).toBe(runs)
    runs = applyMerge(runs, merge('open'))
    expect(runPhase(runs[0]!)).toBe('needs-you')
    expect(phaseText(runs[0]!)).toBe('1 handoff · waiting for your merge')
    runs = applyMerge(runs, merge('merged'))
    expect(runs[0]!.merges.length).toBe(1)
    expect(runPhase(runs[0]!)).toBe('shipped')
    expect(runs[0]!.updated_at).toBe(60)
  })

  test('role names come from labels', () => {
    expect(roleOf('#2 eng')).toBe('eng')
    expect(roleOf('#4')).toBe('#4')
  })
})

describe('a run\'s active step (docs/PROJECTS-PHASE-4.md, 4.7)', () => {
  const step = (mate_id: string): SessionView => ({ id: 'se_1', title: 'LIN-42', state: 'active', agent: 'claude', mate_id, run_id: 'r1', updated_at: 1, last_message: null, workspace: 1 })
  test('a reassign gives it another mate; other sessions change nothing', () => {
    const runs = [{ ...applyHandoff([], h('h1', 'r1', '#1 pm', '#2 eng', 'LIN-42', 10))[0]!, active: step('c_eng') }]
    expect(applySession(runs, step('c_eng2'))[0]!.active?.mate_id).toBe('c_eng2')
    expect(applySession(runs, { ...step('c_eng2'), id: 'se_other' })).toBe(runs)
  })
})
