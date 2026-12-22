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
  EFFORT_RING,
  effortCells,
  FUTURE_INSET,
  hit,
  mid,
  modeCells,
  nearOf,
  overlaps,
  placeNames,
  patchOf,
  PERMISSIONS,
  placeOf,
  point,
  RADII,
  rimOf,
  ringAt,
  ROOM,
  scaleFor,
  sectorAt,
  shortName,
  standing,
  step,
  SWING,
  ringMatches,
  tiersOf,
  type Bounds,
} from './steer.ts'

isolate()
setAgents(DEMO_AGENTS)

const near = (a: number, b: number) => expect(Math.abs(a - b)).toBeLessThan(0.11)

describe('the fan', () => {
  test('sectors split the ±60° swing evenly, left to right', () => {
    expect(SWING).toBe(60)
    expect(edge(4, 0)).toBe(-60)
    expect(edge(4, 4)).toBe(60)
    expect(mid(4, 2)).toBe(15)
    expect(mid(6, 3)).toBe(10)
  })

  test('the wheel is small: four rings inside 160 px, the readout about 200 px above the knob', () => {
    expect([...RADII]).toEqual([52, 88, 124, 160])
    expect(ROOM).toBeLessThanOrEqual(215)
    const a = point(252, 818, mid(4, 2), RADII[0])
    near(a.x, 265.5)
    near(a.y, 767.8)
  })

  test('each ring owns the band halfway to its neighbours', () => {
    expect([0, 69.9, 70, 105.9, 106, 141.9, 142, 300].map((r) => ringAt(r))).toEqual([0, 0, 1, 1, 2, 2, 3, 3])
    expect(ringAt(60, 0.75)).toBe(1)
  })

  test('an angle picks its sector, and angles past the swing clamp to the end', () => {
    expect(sectorAt(-60, 4)).toBe(0)
    expect(sectorAt(-90, 4)).toBe(0)
    expect(sectorAt(-1, 4)).toBe(1)
    expect(sectorAt(1, 4)).toBe(2)
    expect(sectorAt(60, 4)).toBe(3)
    expect(sectorAt(170, 10)).toBe(9)
  })

  test('a hit is the ring and the sector; none below the knob or far out', () => {
    const counts = [4, 6, 5, 6]
    expect(hit(0, -52, counts)).toEqual({ ring: 0, sector: 2 })
    expect(hit(-70, -50, counts)).toEqual({ ring: 1, sector: 0 })
    expect(hit(20, -122, counts)).toEqual({ ring: 2, sector: 2 })
    expect(hit(20, -170, counts)).toEqual({ ring: 3, sector: 3 })
    expect(hit(0, 20, counts)).toBeNull()
    expect(hit(0, -210, counts)).toBeNull()
  })

  test('a short window shrinks the radii together, no smaller than 0.75', () => {
    expect(scaleFor(400)).toBe(1)
    expect(scaleFor(ROOM * 0.9)).toBeCloseTo(0.9, 5)
    expect(scaleFor(60)).toBe(0.75)
  })

  test('names within 10° of the top sit centred above; the rest lean away from the middle', () => {
    expect(anchor(7.5)).toEqual({ anchor: 'middle', baseline: 'bottom' })
    expect(anchor(10)).toEqual({ anchor: 'middle', baseline: 'bottom' })
    expect(anchor(10.1)).toEqual({ anchor: 'start', baseline: 'middle' })
    expect(anchor(-30)).toEqual({ anchor: 'end', baseline: 'middle' })
  })

  test('the ring in play names its candidate and one neighbour each side', () => {
    expect(nearOf(6, 0)).toEqual([0, 1])
    expect(nearOf(6, 3)).toEqual([2, 3, 4])
    expect(nearOf(6, 5)).toEqual([4, 5])
    expect(nearOf(1, 0)).toEqual([0])
  })

  test('on every ring, every candidate shows with both neighbours, leaning away, none touching', () => {
    const rings = [PERMISSIONS.map((x) => x.short), tiersOf(DEMO_AGENTS, 'opus').map((x) => x.name), tiersOf(DEMO_AGENTS, 'opus')[0]!.models.map((m) => m.short), EFFORT_RING.map((x) => x.short)]
    for (const [i, names] of rings.entries())
      for (let k = 0; k < names.length; k++) {
        const shown = placeNames([{ ring: i as 0, names, r: RADII[i]!, selected: k, only: nearOf(names.length, k) }], i as 0, 700, 800)
        expect([i, k, shown.map((l) => l.k)]).toEqual([i, k, nearOf(names.length, k)])
        for (const l of shown) if (l.k !== k) expect(l.at.anchor).toBe(l.k < k ? 'end' : 'start')
        for (const a of shown) for (const b of shown) if (a !== b) expect(overlaps(a.box, b.box)).toBe(false)
      }
  })

  test('on a real list, every set ring keeps its word whichever ring is in play, at either edge, clear of the future knob, none touching', () => {
    const tiers = tiersOf(DEMO_AGENTS, 'opus')
    const perm = PERMISSIONS.map((x) => x.short)
    const eff = EFFORT_RING.map((x) => x.short)
    const prov = tiers.map((x) => x.name)
    let lost = 0
    for (const [pi, t] of tiers.entries()) {
      const names = [perm, prov, t.models.map((m) => m.short), eff]
      for (let p = 0; p < perm.length; p++)
        for (let m = 0; m < names[2]!.length; m++)
          for (let e = 0; e < eff.length; e++)
            for (const active of [0, 1, 2, 3] as const)
              for (const cx of [236.6, 1203.4]) {
                const ks = [p, pi, m, e]
                const rings = ([0, 1, 2, 3] as const).map((i) => ({ ring: i, names: names[i]!, r: RADII[i]!, selected: ks[i]!, ...(i === active ? { only: nearOf(names[i]!.length, ks[i]!) } : { only: [ks[i]!], set: true }) }))
                // The future knob, as the wheel blocks it.
                const fu = point(cx, 874, mid(names[active]!.length, ks[active]!), RADII[active]! - FUTURE_INSET)
                const out = placeNames(rings, active, cx, 874, [{ x: fu.x - 9, y: fu.y - 9, width: 18, height: 18 }], { w: 1440, h: 900 })
                if (out.filter((l) => l.set).length < 3) lost++
                for (const a of out) for (const b of out) if (a !== b && overlaps(a.box, b.box)) lost++
              }
    }
    expect(lost).toBe(0)
  })

  test('a name that would touch gives way, never the candidate; a set ring’s word places before neighbours', () => {
    const names = Array.from({ length: 14 }, (_, i) => `model ${i}`)
    const shown = placeNames([{ ring: 2, names, r: RADII[2], selected: 6, only: nearOf(14, 6) }], 2, 0, 0, [{ x: -200, y: -300, width: 400, height: 300 }])
    expect(shown.map((l) => l.k)).toEqual([6])
    const both = placeNames(
      [
        { ring: 1, names: ['a', 'b'], r: RADII[1], selected: 0, only: [0], set: true },
        { ring: 2, names, r: RADII[2], selected: 6, only: nearOf(14, 6) },
      ],
      2,
      0,
      0,
    )
    expect(both.find((l) => l.ring === 1)?.set).toBe(true)
  })
})

describe('the provider and model rings', () => {
  test('offers the providers this Mac has, Claude, Codex, then each ACP agent', () => {
    const tiers = tiersOf(DEMO_AGENTS, 'codex/gpt-5.5')
    expect(tiers.map((p) => p.name)).toEqual(['claude', 'codex', 'gemini', 'opencode', 'cursor', 'copilot'])
    expect(rimOf(DEMO_AGENTS, 'codex/gpt-5.5').length).toBeGreaterThanOrEqual(30)
  })

  test('each provider’s models read distinct, versions kept: never opus three times', () => {
    const tiers = tiersOf(DEMO_AGENTS, null)
    for (const p of tiers) expect(new Set(p.models.map((m) => m.short)).size).toBe(p.models.length)
    const claude = tiers[0]!.models.map((m) => m.short)
    expect(claude).toContain('opus 5.5')
    expect(claude).toContain('opus 4.7')
    expect(claude).toContain('opus 4.6')
    expect(claude[0]).toBe('default')
    expect(tiers[1]!.models.map((m) => m.short)).toEqual(['default', 'gpt-5.4', 'gpt-5.3', 'gpt-5.5 mini', 'gpt-5.5'])
  })

  test('shows the current agent even when this Mac lacks it, faint', () => {
    const tiers = tiersOf(DEMO_AGENTS, 'goose')
    expect(tiers.at(-1)).toMatchObject({ agent: 'goose', name: 'goose', installed: false })
    expect(placeOf(tiers, 'goose')).toEqual({ p: tiers.length - 1, m: 0 })
  })

  test('a model set with /model that the agent does not list still has a sector', () => {
    const tiers = tiersOf(DEMO_AGENTS, 'codex/o9')
    const { p, m } = placeOf(tiers, 'codex/o9')
    expect(tiers[p]!.models[m]).toMatchObject({ id: 'codex/o9', short: 'o9' })
  })

  test('names models as the rim writes them', () => {
    expect(shortName('Opus 5.5', 'Claude Code')).toBe('opus 5.5')
    expect(shortName('GPT-5.5 Codex Mini', 'Codex')).toBe('gpt-5.5 mini')
    expect(shortName('gemini-2.5-pro', 'Gemini CLI')).toBe('2.5 pro')
    expect(shortName('Grok 4', 'Grok Build')).toBe('grok 4')
    expect(shortName('OpenCode', 'OpenCode')).toBe('opencode')
  })

  test('typing leaves only the matching sectors lit', () => {
    const tiers = tiersOf(DEMO_AGENTS, 'opus')
    const lit = ringMatches(tiers.map((p) => [p.name, p.label]), 'gem')
    expect(tiers.filter((_, i) => lit[i]).map((p) => p.name)).toEqual(['gemini'])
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
  const firstCodex = rim.findIndex((m) => m.id === 'codex/gpt-5.5')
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

// The catalog reaches the wheel too (lib/agents.ts): a model this login
// turned down keeps its sector but the wheel can't land on it, so the wheel
// can never commit a model the next send would only be held on.
const DENIED = (over: Partial<import('./agents.ts').AgentCatalogView>, agent = 'codex'): AgentView[] =>
  DEMO_AGENTS.map((a) => (a.id === agent ? { ...a, catalog: { revision: 3, status: 'fresh', source: 'codex_model_list', account_known: true, unavailable_models: [], ...over } } : a))

test('a denied model keeps its sector on the wheel and is marked held', () => {
  const codex = tiersOf(DENIED({ unavailable_models: ['codex/gpt-5.5'] }), 'opus').find((p) => p.agent === 'codex')!
  const gpt = codex.models.find((m) => m.id === 'codex/gpt-5.5')!
  // The sector stays, so the ring keeps its shape and its names.
  expect(gpt.installed).toBe(true)
  expect(gpt.held).toContain('denied')
  // Its neighbours are untouched, and so is the provider.
  expect(codex.models.filter((m) => m.held).length).toBe(1)
  expect(codex.held).toBeUndefined()
})

test('a signed-out provider holds its whole sector', () => {
  const tiers = tiersOf(DENIED({ status: 'disconnected' }), 'opus')
  const codex = tiers.find((p) => p.agent === 'codex')!
  expect(codex.held).toContain('Reconnect')
  expect(codex.models.every((m) => m.held)).toBe(true)
  // Claude says nothing about Codex's login.
  expect(tiers.find((p) => p.agent === 'claude')!.held).toBeUndefined()
})

test('a build with no catalog holds nothing on the wheel', () => {
  expect(tiersOf(DEMO_AGENTS, 'opus').flatMap((p) => p.models).some((m) => m.held)).toBe(false)
})
