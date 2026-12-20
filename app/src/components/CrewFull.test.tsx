import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import type { Bridge } from '../lib/bridge.ts'
import type { DaemonState } from '../lib/store.ts'

// Crew's full view (C2): the map with each edge's rule, the selected run's
// steps on the right, "Open the run" for its detail (C6), Esc to step back.

beforeAll(() => {
  GlobalRegistrator.register({ url: 'http://localhost:5173/' })
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})
afterAll(() => GlobalRegistrator.unregister())

const state = {
  mates: [
    { id: 'pm', number: 1, name: 'pm', workspace: 1, model: 'opus' },
    { id: 'eng', number: 2, name: 'eng', workspace: 1, model: 'codex' },
    { id: 'rev', number: 3, name: 'review', workspace: 1, model: 'opus' },
  ],
  helpers: [],
} as unknown as DaemonState

const T0 = Date.UTC(2026, 11, 13, 13, 0)
let seq = 0
const ev = (min: number, kind: string, mate_id: string | null, run: string | null, detail: string) => ({ seq: ++seq, at: T0 + min * 60_000, kind, mate_id, run, detail })
const events = [
  ev(0, 'handoff', null, 'LIN-42', 'router to stage triage, queued: Link previews in the bar'),
  ev(1, 'claim', 'pm', 'LIN-42', 'took stage triage, epoch 1'),
  ev(4, 'handoff', 'pm', 'LIN-42', 'to stage implement, queued: Link previews in the bar'),
  ev(5, 'claim', 'eng', 'LIN-42', 'took stage implement, epoch 1'),
  ev(30, 'handoff', 'eng', 'LIN-42', 'to stage review, queued: ready'),
  ev(31, 'claim', 'rev', 'LIN-42', 'took stage review, epoch 1'),
  ev(38, 'handoff', 'rev', 'LIN-42', 'to stage implement, queued: the preview needs a timeout'),
  ev(40, 'claim', 'eng', 'LIN-42', 'took stage implement, epoch 2'),
  ev(41, 'guard_failed', 'eng', 'LIN-42', 'to stage review: ci_green failed: 1 failing'),
]
const debug = {
  crew: true,
  events,
  last_seq: seq,
  warnings: [],
  stages: [
    { stage: 'triage', role: 'pm', mates: [{ mate_id: 'pm', label: '#1 pm', busy: false, run: null }], queued: 0, to: [{ stage: 'implement', when: 'small, well understood' }] },
    { stage: 'implement', role: 'eng', mates: [{ mate_id: 'eng', label: '#2 eng', busy: true, run: 'LIN-42' }], queued: 0, to: [{ stage: 'review', guard: 'ci_green' }] },
    { stage: 'review', role: 'review', mates: [{ mate_id: 'rev', label: '#3 review', busy: false, run: null }], queued: 0, to: [{ stage: 'implement', when: 'changes asked' }, { stage: 'end' }] },
  ],
  queue: [],
}

function harness(scores: unknown[] = [], extra: { rubric?: unknown; touches?: unknown[] } = {}) {
  const calls: string[] = []
  const bridge = {
    api: async (_m: string, path: string) => {
      if (path.startsWith('/v1/crew/debug')) return debug
      if (path.startsWith('/v1/crew/runs/') && path.includes('/score')) {
        if (!extra.rubric) throw new Error('404')
        return extra.rubric
      }
      if (path.startsWith('/v1/crew/touches')) return { workspace: 1, touches: extra.touches ?? [] }
      if (path.startsWith('/v1/crew/scores')) return { workspace: 1, scores, mean: null }
      return { events: [], cursor: seq, more: false }
    },
    onEvent: () => () => {},
    showCrew: async (run?: string | null) => void calls.push(`showCrew:${run ?? ''}`),
    hideCrew: async () => void calls.push('hideCrew'),
    focusBar: async () => {},
    openBox: async (id: string) => void calls.push(`openBox:${id}`),
  } as unknown as Bridge
  return { bridge, calls }
}

const tick = () => act(async () => void (await new Promise((r) => setTimeout(r, 15))))

async function mount(bridge: Bridge, run: string | null, extra: { covered?: boolean; graph?: 'mates' | 'stages' } = {}) {
  const { CrewFull } = await import('./CrewFull.tsx')
  const el = document.createElement('div')
  document.body.appendChild(el)
  const root = createRoot(el)
  const render = (r: string | null) => act(async () => root.render(createElement(CrewFull, { bridge, state, workspace: 1, run: r, name: 'ttyl', ...extra })))
  await render(run)
  await tick()
  return { el, render, done: () => act(async () => (root.unmount(), el.remove())) }
}

const click = (b: Element) => act(async () => void (b as HTMLElement).click())
const button = (el: HTMLElement, text: string) => [...el.querySelectorAll('button')].find((b) => b.textContent === text)!
const esc = () => act(async () => void window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))

test('the stages drawing writes each edge rule, rings the selected run and draws its path; the side lists its steps', async () => {
  const { bridge, calls } = harness()
  const { el, done } = await mount(bridge, null, { graph: 'stages' })
  const labels = [...el.querySelectorAll('.crew-edge-label')].map((x) => x.textContent)
  expect(labels).toEqual(['small, well understood', 'guard ci_green', 'changes asked'])
  expect(el.querySelector('.crew-run.sel')).not.toBeNull()
  expect(el.querySelectorAll('.crew-edge.path').length).toBe(3)
  expect(el.querySelector('.crew-full-counts')!.textContent).toBe('3 mates · 1 run live · 1 of 3 lanes running')
  const side = el.querySelector('.crew-full-side')!
  expect(side.querySelector('.crew-run-title')!.textContent).toBe('LIN-42 Link previews in the bar')
  expect(side.textContent).toContain('1 bounce')
  expect(side.textContent).toContain('eng is on it now')
  expect([...side.querySelectorAll('.crew-step b')].map((b) => b.textContent)).toEqual(['triage', 'implement', 'review', 'implement', 'review'])
  // What follows the running step: the stages ahead, and what ends the run.
  const ahead = side.querySelector('.crew-step.next')!
  expect(ahead.textContent).toBe('reviewnextThen Done after review.')
  expect(side.querySelector('.crew-full-actions .btn .mate-tile')).not.toBeNull()
  expect(side.querySelector('.crew-step-end.rework')!.textContent).toBe('Back to implement as rework')
  // The side keeps failed checks only; the detail has them all.
  expect(side.querySelector('.crew-run-notes .fail')!.textContent).toContain('ci_green')
  await click(button(el, 'Open the run'))
  await click(button(el, 'Open eng'))
  expect(calls).toEqual(['showCrew:LIN-42', 'openBox:eng'])
  await done()
})

test("the run's detail: badge, chips, each step's agent, scores; Esc goes back to the map, then closes", async () => {
  const { bridge, calls } = harness([{ subject: 'LIN-42', scorer: 'evals', mate_id: 'eng', score: 4, reason: 'Scope matches the issue', at: T0 }])
  const { el, render, done } = await mount(bridge, 'LIN-42')
  expect(el.querySelector('.crew-crumbs')!.textContent).toBe('Crew›LIN-42ttyl')
  expect(el.querySelector('.crew-badge')!.textContent).toBe('Running')
  expect([...el.querySelectorAll('.crew-chips span')].map((s) => s.textContent)).toEqual(['41m', '4 handoffs', '1 bounce', '4 claim epochs', '1 guard refused'])
  expect(el.querySelectorAll('.crew-journey.full .crew-step').length).toBe(4)
  expect(el.querySelector('.crew-step-agent')!.textContent).not.toBe('')
  expect(el.querySelector('.crew-score-big')!.textContent).toBe('4.0of 5, mean of 1')
  expect(el.querySelector('.crew-scores')!.textContent).toContain('Scope matches the issue')
  await esc()
  expect(calls).toEqual(['showCrew:'])
  await render(null)
  await esc()
  expect(calls).toEqual(['showCrew:', 'hideCrew'])
  await done()
})

test("C6 reads the run's 0-1 rubric score, the first-match line, the lane and the branch", async () => {
  const crit = (id: string, label: string, score: number) => ({ id, label, hint: `${label} hint`, score })
  const rubric = {
    workspace: 1,
    run: 'LIN-42',
    scored_at: T0 + 90 * 60_000,
    sampling: 'every',
    run_score: { rubric: 'eng-pr', score: 0.84, passing: 0.7, pass: true, criteria: [crit('scope', 'Scope matches the issue', 0.92), crit('tests', 'Tests cover the change', 0.62)] },
    stages: [{ stage: 'review', rubric: 'eng-review', score: 0.83, passing: 0.7, pass: true, criteria: [crit('real', 'Caught a real problem', 0.9)] }],
  }
  const touches = [{ session: 's1', mate_id: 'eng', kind: 'branch', name: 'ttyl/lin-42', first_at: T0 + 6 * 60_000, last_at: T0 + 20 * 60_000, count: 3 }]
  const { bridge } = harness([], { rubric, touches })
  const { el, done } = await mount(bridge, 'LIN-42')
  const side = el.querySelector('.crew-full-side')!
  expect(side.querySelector('.crew-score-big')!.textContent).toBe('0.84Passrubric eng-pr · passing 0.70')
  expect(side.querySelector('.crew-full-capr')!.textContent).toContain('every finished run')
  expect([...side.querySelectorAll('.crew-crit-n')].map((n) => [n.textContent, n.className.includes('low')])).toEqual([
    ['0.92', false],
    ['0.62', true],
    ['0.90', false],
  ])
  expect(side.querySelector('.crew-stage-rubric .crew-full-cap')!.textContent).toContain('Stage rubric · review')
  expect(side.querySelector('.crew-crit-bar u')!.getAttribute('style')).toContain('left: 70%')
  const steps = [...el.querySelectorAll('.crew-journey.full .crew-step')]
  expect(steps[0]!.textContent).toContain('First match: small, well understood → implement.')
  expect(steps[0]!.textContent).toContain('lane 1')
  expect(steps[1]!.querySelector('.crew-step-claim')!.textContent).toBe('Claim epoch 1 · branch ttyl/lin-42')
  expect(el.querySelector('.crew-run-foot')!.textContent).toContain('branch ttyl/lin-42')
  await done()
})

test('a run no rubric has scored falls back to the evals grades', async () => {
  const { bridge } = harness([{ subject: 'LIN-42', scorer: 'evals', mate_id: 'eng', score: 4, reason: 'ok', at: T0 }])
  const { el, done } = await mount(bridge, 'LIN-42')
  expect(el.querySelector('.crew-crit')).toBeNull()
  expect(el.querySelector('.crew-scores')).not.toBeNull()
  await done()
})

test('a run the log no longer holds says so', async () => {
  const { bridge } = harness()
  const { el, done } = await mount(bridge, 'LIN-1')
  expect(el.textContent).toContain('LIN-1 has no events in the last')
  await done()
})

test('while the log loads, a run says so instead of "no events in the last 0"', async () => {
  const { bridge } = harness()
  ;(bridge as { api: unknown }).api = () => new Promise(() => {})
  const { el, done } = await mount(bridge, 'LIN-42')
  expect(el.querySelector('.crew-empty')!.textContent).toBe('Loading…')
  await done()
})

test('with a sheet over the view, Esc is the sheet\'s: the view stays', async () => {
  const { bridge, calls } = harness()
  const { done } = await mount(bridge, 'LIN-42', { covered: true })
  await esc()
  expect(calls).toEqual([])
  await done()
})

test('H7: the runs strip lists open runs in two-minute cells; a mate picked on a stage opens its inspector, a run picked goes back', async () => {
  const { bridge, calls } = harness()
  const leased = { ...debug, leases: [{ stage: 'implement', run: 'LIN-42', run_tag: 'LIN-42', mate_id: 'eng', epoch: 2, claimed_at: T0 + 40 * 60_000, lease_until: T0 + 50 * 60_000 }] }
  const api = bridge.api
  ;(bridge as unknown as { api: Bridge['api'] }).api = (async (m: string, path: string) => (path.startsWith('/v1/crew/debug') ? leased : api(m, path))) as Bridge['api']
  const withEng = { ...state, mates: state.mates.map((m) => (m.id === 'eng' ? { ...m, status: 'running', status_since: Date.now() - 4 * 60_000, effort: 'xhigh', permission_mode: 'accept_edits' } : m)) } as DaemonState
  const { CrewFull } = await import('./CrewFull.tsx')
  const el = document.createElement('div')
  document.body.appendChild(el)
  const root = createRoot(el)
  await act(async () => root.render(createElement(CrewFull, { bridge, state: withEng, workspace: 1, run: null, name: 'ttyl' })))
  await tick()
  // The head's key is the Project home's, from the key table.
  const { hint } = await import('../lib/keys.ts')
  expect(el.querySelector('.crew-full-key')!.textContent).toBe(hint('project-view')!)
  // H7's head: the counts and the key, the selected run's lanes drawn as its path.
  expect(el.querySelector('.crew-flow-head > .dim')!.textContent).toBe('3 mates · 1 Captain · 1 run')
  expect([...el.querySelectorAll('.crew-flow-head .crew-key span')].map((x) => x.textContent)).toEqual(['Route', 'Handoff', 'Result', 'Bounce', 'Asks you', "LIN-42's path"])
  expect([...el.querySelectorAll('.crew-lane.path .wire title')].map((x) => x.textContent)).toEqual(['route: Captain → eng · LIN-42'])
  const strip = el.querySelector('.crew-strip')!
  expect(strip.querySelector('.crew-strip-head')!.textContent).toBe('Runs1 open · each cell is two minutes on a stageeng')
  const row = strip.querySelector('li')!
  // Back at implement for the second time: its place in the map, and which pass.
  expect(row.querySelector('.crew-strip-where')!.textContent).toBe('2 of 3 · implement · 2nd pass')
  expect(row.querySelectorAll('.crew-strip-cells i')).toHaveLength(60)
  expect(row.querySelectorAll('.crew-strip-cells i.work').length).toBeGreaterThan(0)
  // Pick eng on the graph: the side becomes its inspector, the mate ringed.
  await click(el.querySelector('.crew-fn.mate[aria-label^="eng"]')!)
  expect(el.querySelector('.crew-fn.mate.on')!.getAttribute('aria-label')).toBe('eng: implement · LIN-42')
  const side = el.querySelector('.crew-full-side')!
  expect(side.querySelector('.crew-inspector-head')!.textContent).toBe('eng#2')
  expect(side.querySelector('.crew-inspector-sub')!.textContent).toContain('Extra high · Accept edits')
  const facts = Object.fromEntries([...side.querySelectorAll('dt')].map((d) => [d.textContent, d.nextElementSibling!.textContent]))
  expect(facts['Turn']).toBe('running · 4m')
  expect(facts['Bounces']).toBe('1 · LIN-42')
  expect(facts['Lease']).toMatch(/^until /)
  // The run it holds, as the graph draws it from the Captain, then its runs' latest lines, newest first.
  expect([...side.querySelectorAll('.crew-inspector-runs li')].map((li) => li.textContent)).toEqual(['LIN-42 ← Captainroute', 'LIN-42 ← reviewbounce', 'LIN-42 → reviewhandoff', 'LIN-42 ← triagehandoff'])
  await click(button(el, 'Open eng'))
  expect(calls).toContain('openBox:eng')
  // A run picked in the strip brings the selected run back.
  await click(row.querySelector('.crew-strip-run')!)
  expect(el.querySelector('.crew-full-side .crew-run-title')!.textContent).toBe('LIN-42 Link previews in the bar')
  await act(async () => (root.unmount(), el.remove()))
})
