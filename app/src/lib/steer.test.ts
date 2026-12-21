import { describe, expect, test } from 'bun:test'
import { DEMO_AGENTS } from './demo-agents.ts'
import { setAgents, type AgentView } from './agents.ts'
import { isolate } from './testing.ts'
import {
  allowedModel,
  anchor,
  clampEffort,
  clampMode,
  clampModel,
  edge,
  effortCells,
  groupsOf,
  hit,
  mid,
  modeCells,
  patchOf,
  point,
  rimMatches,
  rimOf,
  ringAt,
  scaleFor,
  sectorAt,
  shortName,
  standing,
  step,
  SWING,
  type Bounds,
} from './steer.ts'

isolate()
setAgents(DEMO_AGENTS)

const near = (a: number, b: number) => expect(Math.abs(a - b)).toBeLessThan(0.11)

describe('the fan', () => {
  test('sectors split the swing evenly, left to right', () => {
    expect(edge(4, 0)).toBe(-SWING)
    expect(edge(4, 4)).toBe(SWING)
    expect(mid(4, 2)).toBe(15.5)
    expect(mid(6, 3)).toBeCloseTo(10.33, 2)
  })

  test('a point on a ring is where the designs draw it', () => {
    // S1: accept edits on ring 1 and high on ring 2, from a knob at (252, 818).
    const a = point(252, 818, mid(4, 2), 96)
    near(a.x, 277.7)
    near(a.y, 725.5)
    const h = point(252, 818, mid(6, 3), 158)
    near(h.x, 280.3)
    near(h.y, 662.6)
  })

  test('each ring owns the band halfway to its neighbours', () => {
    expect([0, 126.9, 127, 191.9, 192, 400].map((r) => ringAt(r))).toEqual([0, 0, 1, 1, 2, 2])
    expect(ringAt(100, 0.75)).toBe(1)
  })

  test('an angle picks its sector, and angles past the swing clamp to the end', () => {
    expect(sectorAt(-62, 4)).toBe(0)
    expect(sectorAt(-90, 4)).toBe(0)
    expect(sectorAt(-1, 4)).toBe(1)
    expect(sectorAt(1, 4)).toBe(2)
    expect(sectorAt(62, 4)).toBe(3)
    expect(sectorAt(170, 10)).toBe(9)
  })

  test('a hit is the ring and the sector, none below the knob or past the backdrop', () => {
    const counts = [4, 6, 10]
    expect(hit(0, -100, counts)).toEqual({ ring: 0, sector: 2 })
    expect(hit(-150, -60, counts)).toEqual({ ring: 1, sector: 0 })
    expect(hit(30, -220, counts)).toEqual({ ring: 2, sector: 5 })
    expect(hit(0, 20, counts)).toBeNull()
    expect(hit(0, -300, counts)).toBeNull()
  })

  test('a short window shrinks the radii together, no smaller than 0.75', () => {
    expect(scaleFor(400)).toBe(1)
    expect(scaleFor(270)).toBe(0.9)
    expect(scaleFor(100)).toBe(0.75)
  })

  test('names near the top sit centred above; the rest lean away from the middle', () => {
    expect(anchor(6.2)).toEqual({ anchor: 'middle', baseline: 'auto' })
    expect(anchor(15.5)).toEqual({ anchor: 'start', baseline: 'central' })
    expect(anchor(-18.6)).toEqual({ anchor: 'end', baseline: 'central' })
  })
})

describe('the rim', () => {
  test('groups Claude, Codex and each ACP agent, least to most capable', () => {
    const rim = rimOf(DEMO_AGENTS, 'codex/gpt-5.5')
    expect(rim.map((m) => m.short)).toEqual(['haiku', 'sonnet', 'opus', 'fable', 'mini', 'gpt-5.5', 'auto', '2.5 pro', '3 flash'])
    expect(groupsOf(rim).map((g) => g.name)).toEqual(['CLAUDE', 'CODEX', 'GEMINI'])
  })

  test('shows the current agent even when this Mac lacks it, faint', () => {
    const rim = rimOf(DEMO_AGENTS, 'goose')
    expect(rim.at(-1)).toMatchObject({ id: 'goose', short: 'goose', installed: false, group: 'ACP' })
  })

  test('keeps an agent default when the mate runs on it', () => {
    expect(rimOf(DEMO_AGENTS, null)[0]).toMatchObject({ id: null, short: 'default' })
    expect(rimOf(DEMO_AGENTS, 'codex').map((m) => m.id)).toContain('codex')
  })

  test('names models as the rim writes them', () => {
    expect(shortName('Opus 5.5', 'Claude Code')).toBe('opus')
    expect(shortName('GPT-5.5 Codex Mini', 'Codex')).toBe('mini')
    expect(shortName('gemini-2.5-pro', 'Gemini CLI')).toBe('2.5 pro')
    expect(shortName('OpenCode', 'OpenCode')).toBe('opencode')
  })

  test('typing leaves only the matching sectors lit: gem leaves Gemini', () => {
    const rim = rimOf(DEMO_AGENTS, 'opus')
    const lit = rimMatches(rim, 'gem')
    expect(rim.filter((_, i) => lit[i]).every((m) => m.agent === 'gemini')).toBe(true)
    expect(step(lit, 0, 1)).toBe(lit.indexOf(true))
    expect(step([true, false, false], 0, 1)).toBe(0)
  })
})

describe('a commit', () => {
  const before = { mode: 'ask' as const, effort: 'high', model: 'opus' }
  test('sends only what changed', () => {
    expect(patchOf(before, before, true)).toEqual({})
    expect(patchOf(before, { ...before, model: 'codex/gpt-5.5' }, true)).toEqual({ model: 'codex/gpt-5.5' })
    expect(patchOf(before, { mode: 'accept_edits', effort: null, model: null }, true)).toEqual({ permission_mode: 'accept_edits', effort: '', model: '' })
  })
  test('leaves effort out when it does not reach the agent', () => {
    expect(patchOf(before, { ...before, effort: 'max' }, false)).toEqual({})
  })
})

describe('the clamps', () => {
  test('permission: the highest allowed at or below; never raised', () => {
    expect(clampMode('auto', 'accept_edits')).toBe('accept_edits')
    expect(clampMode('plan', 'accept_edits')).toBe('plan')
    expect(clampMode('ask', 'plan')).toBe('plan')
  })

  test('effort: into the range, the model’s own counts as inside', () => {
    expect(clampEffort('max', 'low', 'xhigh')).toBe('xhigh')
    expect(clampEffort('low', 'medium', 'max')).toBe('medium')
    expect(clampEffort(null, 'low', 'high')).toBeNull()
  })

  test('model: same agent, then same family, then the meters', () => {
    expect(allowedModel('codex/gpt-5.5', ['codex'])).toBe(true)
    expect(allowedModel(null, ['codex'])).toBe(false)
    expect(clampModel('fable', ['opus', 'codex'], DEMO_AGENTS)).toBe('opus')
    expect(clampModel('gemini/gemini-2.5-pro', ['codex/gpt-5.5', 'opus'], DEMO_AGENTS)).toBe('opus')
    expect(clampModel('haiku', ['codex'], DEMO_AGENTS)).toBe('codex/gpt-5.5-codex-mini')
  })

  test('model: never one this Mac lacks, and nothing when none is installed', () => {
    const gone: AgentView[] = DEMO_AGENTS.map((a) => (a.id === 'codex' ? { ...a, installed: false } : a))
    expect(clampModel('opus', ['codex'], gone)).toBeNull()
  })

  test('where a mate stands', () => {
    const b: Bounds = { max_mode: 'accept_edits', effort_min: 'low', effort_max: 'xhigh', models: ['claude', 'codex', 'gemini'], rules: { raise_on_bounce: true, switch_on_cap: true, lower_on_easy: false, ask_before_auto: true }, set_at: 0 }
    expect(standing({ mode: 'ask', effort: 'max', model: 'gemini/gemini-2.5-pro' }, b, false, DEMO_AGENTS)).toBe('above')
    expect(standing({ mode: 'accept_edits', effort: 'high', model: 'codex/gpt-5.5' }, b, false, DEMO_AGENTS)).toBe('inside')
    expect(standing({ mode: 'plan', effort: 'max', model: 'fable' }, b, true, DEMO_AGENTS)).toBe('pinned')
    expect(modeCells('accept_edits')).toEqual([true, true, true, false])
    expect(effortCells('low', 'xhigh')).toEqual([false, true, true, true, true, false])
  })
})

test('crew mode: an agent with every sector allowed goes by its id, a partial one by its models', async () => {
  const { modelsOf, rimOf } = await import('./steer.ts')
  const rim = rimOf(DEMO_AGENTS, null)
  const all = rim.map(() => true)
  expect(modelsOf(rim, all)).toEqual([...new Set(rim.map((m) => m.agent))])
  const firstCodex = rim.findIndex((m) => m.agent === 'codex')
  const someCodex = rim.map((m, i) => m.agent !== 'codex' || i === firstCodex)
  expect(modelsOf(rim, someCodex)).toContain(rim[firstCodex]!.id!)
  expect(modelsOf(rim, someCodex)).not.toContain('codex')
})

test('crew mode: a range end never crosses the other, and the nearer end moves', async () => {
  const { moveEnd, nearerEnd, rangesOf, OPEN_BOUNDS } = await import('./steer.ts')
  expect(moveEnd(1, 4, 'lo', 5, 1, 5)).toEqual([4, 4])
  expect(moveEnd(2, 4, 'hi', 0, 1, 5)).toEqual([2, 2])
  expect(nearerEnd(1, 4, 2)).toBe('lo')
  expect(nearerEnd(1, 4, 3)).toBe('hi')
  expect(rangesOf({ ...OPEN_BOUNDS, max_mode: 'accept_edits', effort_min: 'low', effort_max: 'xhigh' })).toEqual({ modeHi: 2, effLo: 1, effHi: 4 })
})
