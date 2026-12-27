import { describe, expect, test } from 'bun:test'
import { applyEvent, beside, fit, lastModels, near, toBoard, zoomAt, type Board } from './prototypes.ts'
import type { AgentView } from './agents.ts'
import type { PrototypeRun, PrototypeView } from './types.ts'

const run = (id: string, state: PrototypeRun['state']): PrototypeRun => ({ id, model: 'opus', prompt: 'a cafe', state, created_at: 1 })
const proto = (id: string, runs: PrototypeRun[], at: Partial<PrototypeView> = {}): PrototypeView => ({ id, workspace_id: 1, title: id, x: 0, y: 0, w: 1280, h: 800, runs, created_at: 1, ...at })

describe('the board as events arrive', () => {
  const b: Board = { list: [proto('p1', [run('r1', 'writing')])], drafts: {} }
  const draft = (at: number, append: string, r = 'r1') => ({ type: 'prototype_draft', id: 'p1', run: r, at, append }) as const

  test('a page being written grows, and goes back to where it is told', () => {
    let c = applyEvent(b, draft(0, '<h1>Tea'), 1)
    c = applyEvent(c, draft(7, '</h1>'), 1)
    expect(c.drafts.p1).toBe('<h1>Tea</h1>')
    expect(applyEvent(c, draft(4, 'Cake'), 1).drafts.p1).toBe('<h1>Cake')
    // A piece the list already held changes nothing.
    expect(applyEvent(c, draft(7, '</h1>'), 1).drafts.p1).toBe('<h1>Tea</h1>')
  })

  test('a stopped run writes no more, and a finished one leaves its version on show', () => {
    expect(applyEvent(b, draft(0, 'x', 'r0'), 1)).toBe(b)
    const c = applyEvent(b, draft(0, 'x'), 1)
    const over = applyEvent(c, { type: 'prototype', prototype: proto('p1', [run('r1', 'done')]) }, 1)
    expect(over.drafts).toEqual({})
    expect(applyEvent(over, draft(1, 'y'), 1)).toBe(over)
  })

  test('another project’s prototype stays off it', () => {
    expect(applyEvent(b, { type: 'prototype', prototype: proto('p2', [], { workspace_id: 2 }) }, 1)).toBe(b)
    expect(applyEvent(b, { type: 'prototype', prototype: proto('p2', []) }, 1).list).toHaveLength(2)
    expect(applyEvent(b, { type: 'prototype_removed', id: 'p1', workspace: 1 }, 1).list).toEqual([])
  })
})

describe('the camera', () => {
  test('zooming keeps what is under the pointer there', () => {
    const c = { x: 10, y: 20, z: 0.5 }
    const at = { x: 300, y: 200 }
    const d = zoomAt(c, 0.8, at)
    expect(d.z).toBe(0.8)
    expect(toBoard(d, at).x).toBeCloseTo(toBoard(c, at).x)
    expect(toBoard(d, at).y).toBeCloseTo(toBoard(c, at).y)
    expect(zoomAt(c, 99, at).z).toBe(2)
  })

  test('fit takes everything in, and never blows a small one up', () => {
    const view = { w: 1000, h: 700 }
    const all = [proto('a', []), proto('b', [], { x: 1360 })]
    const c = fit(all, view)
    for (const p of all) {
      expect(p.x * c.z + c.x).toBeGreaterThanOrEqual(0)
      expect((p.x + p.w) * c.z + c.x).toBeLessThanOrEqual(view.w)
      expect(near(c, p, view)).toBe(true)
    }
    expect(fit([{ x: 0, y: 0, w: 390, h: 300 }], view).z).toBe(1)
    expect(near({ x: 0, y: 0, z: 1 }, { x: 9000, y: 0, w: 10, h: 10 }, view)).toBe(false)
  })

  test('a new one goes beside the rightmost', () => {
    expect(beside([])).toEqual({ x: 0, y: 0 })
    expect(beside([proto('b', [], { x: 1360, y: 40 }), proto('a', [])])).toMatchObject({ x: 2720, y: 40 })
  })
})

test('the models picked last come back while their agents are here', () => {
  const agent = (id: string, installed = true) => ({ id, label: id, maker: id, installed, effort: false, models: [{ id: id === 'claude' ? null : id, label: id }] }) as unknown as AgentView
  const agents = [agent('claude'), agent('codex'), agent('cursor', false)]
  expect(lastModels(agents, null)).toEqual(['claude'])
  expect(lastModels(agents, 'not json')).toEqual(['claude'])
  expect(lastModels([agent('codex')], null)).toEqual(['codex'])
})
