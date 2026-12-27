import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import type { Bridge } from '../lib/bridge.ts'
import type { DaemonState } from '../lib/store.ts'
import type { WorkspaceView } from '../lib/types.ts'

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

function harness(scores: unknown[] = [], extra: { rubric?: unknown; touches?: unknown[]; debug?: unknown } = {}) {
  const calls: string[] = []
  const bridge = {
    api: async (_m: string, path: string) => {
      if (path.startsWith('/v1/crew/debug')) return extra.debug ?? debug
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
  // A handoff along a guarded edge passed its checks (C2).
  expect(side.querySelector('.crew-step-checks')!.textContent).toBe('ci_greenhandoff to review')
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
    run_score: { rubric: 'eng-pr', score: 0.84, passing: 0.7, pass: true, criteria: [crit('scope', 'Scope matches the issue', 0.92), crit('tests', 'Tests cover the change', 0.62)], ungraded: ['The PR says what and why'] },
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
  expect(side.textContent).toContain('Not graded, the run shows too little to tell: The PR says what and why')
  expect(side.querySelector('.crew-stage-rubric .crew-full-cap')!.textContent).toContain('Stage rubric · review')
  expect(side.querySelector('.crew-crit-bar u')!.getAttribute('style')).toContain('left: 70%')
  const steps = [...el.querySelectorAll('.crew-journey.full .crew-step')]
  expect(steps[0]!.textContent).toContain('First match: small, well understood → implement.')
  expect(steps[0]!.textContent).toContain('lane 1')
  // The detail names the branch once, at the foot; a first claim with no slot says nothing of itself.
  expect(steps[1]!.querySelector('.crew-step-claim')).toBeNull()
  expect(el.querySelector('.crew-run-foot')!.textContent).toContain('branch ttyl/lin-42')
  await done()
})

test('C6 journey: how each claim came, refused and passed guards, the agent once per mate, a lost lease, the merge card', async () => {
  let n = 0
  const at = (min: number, kind: string, mate_id: string | null, run: string | null, detail: string) => ({ seq: ++n, at: T0 + min * 60_000, kind, mate_id, run, detail })
  const log = [
    at(0, 'handoff', null, 'LIN-48', 'router to stage triage, queued: Copy link from the share sheet'),
    at(0, 'claim', 'pm', 'LIN-48', 'took stage triage, epoch 1'),
    at(4, 'handoff', 'pm', 'LIN-48', 'to stage implement, queued: Copy link from the share sheet'),
    at(5, 'claim', 'eng', 'LIN-48', 'took stage implement, epoch 2, slot B'),
    at(36, 'guard_failed', 'eng', 'LIN-48', 'to stage review: ci_green failed: 2 failing in `share.test.ts`'),
    at(39, 'handoff', 'eng', 'LIN-48', 'to stage review, queued: ready'),
    at(40, 'claim', 'rev', 'LIN-48', 'took stage review, epoch 3'),
    at(48, 'handoff', 'rev', 'LIN-48', 'to stage implement, queued: Changes asked: the toast stays'),
    at(49, 'claim', 'eng', 'LIN-48', 'took stage implement, epoch 4'),
    at(60, 'claim_lost', 'eng', 'LIN-48', 'implement epoch 4: the worker stopped'),
    at(61, 'claim', 'eng', 'LIN-48', 'took stage implement, epoch 5, slot C'),
    at(70, 'handoff', 'eng', 'LIN-48', 'to stage review, queued: ready'),
    at(71, 'claim', 'rev', 'LIN-48', 'took stage review, epoch 6'),
    at(76, 'handoff', 'rev', 'LIN-48', 'to stage end, queued: approved'),
    at(77, 'merge', 'rev', null, 'merge_request: acme/app#611'),
    at(78, 'merge', 'rev', null, 'merged: acme/app#611'),
  ]
  const board = {
    ...debug,
    events: log,
    last_seq: n,
    stages: [
      { stage: 'triage', role: 'pm', mates: [{ mate_id: 'pm', label: '#1 pm', busy: false, run: null }], queued: 0, to: [{ stage: 'implement', when: 'small, well understood' }] },
      { stage: 'implement', role: 'eng', mates: [{ mate_id: 'eng', label: '#2 eng', busy: false, run: null }], queued: 0, to: [{ stage: 'review', guard: 'pr_open, ci_green' }] },
      { stage: 'review', role: 'review', mates: [{ mate_id: 'rev', label: '#3 review', busy: false, run: null }], queued: 0, to: [{ stage: 'implement', when: 'changes asked', bounces: 2 }, { stage: 'end' }] },
    ],
  }
  const { bridge } = harness([], { debug: board })
  const { el, done } = await mount(bridge, 'LIN-48')
  expect(el.querySelector('.crew-badge')!.textContent).toBe('Merged')
  expect(el.querySelector('.crew-chips .fail')).toBeNull()
  const steps = [...el.querySelectorAll('.crew-journey.full .crew-step')]
  expect(steps.map((s) => s.className)).toEqual(['crew-step done', 'crew-step done', 'crew-step back', 'crew-step lost', 'crew-step done', 'crew-step done', 'crew-step done'])
  const text = (i: number, sel: string) => steps[i]!.querySelector(sel)?.textContent ?? null
  // The first match says where triage sent it, so no handed-on row follows.
  expect(steps[0]!.textContent).toContain('First match: small, well understood → implement.')
  expect(text(0, '.crew-step-checks')).toBeNull()
  // A slot taken after a minute in the queue; a guard refused, then both passed.
  expect(text(1, '.crew-step-claim')).toBe('Waited 1 min as new work. Claim epoch 2 · slot B.')
  expect(text(1, '.crew-run-notes li')).toMatch(/^ci_green.*\d\d:\d\d, handoff refused: 2 failing in share\.test\.ts$/)
  expect(steps[1]!.querySelectorAll('.crew-run-notes .crew-check.fail').length).toBe(1)
  expect(text(1, '.crew-step-checks')).toMatch(/^pr_openci_green.*\d\d:\d\d, handed to review$/)
  expect(steps[1]!.querySelectorAll('.crew-step-checks .crew-check.ok').length).toBe(2)
  // Review sent it back, against the rule's limit; no claim line where nothing was fenced.
  expect(text(2, '.crew-step-claim')).toBeNull()
  expect(steps[2]!.textContent).toContain('Changes asked: the toast stays')
  expect(text(2, '.crew-step-end.rework')).toBe('Back to implement as rework · round 1 of 2')
  // Rework went first; its lease was lost, and the next claim fenced it out.
  expect(text(3, '.crew-step-claim')).toBe('Rework went first. Claim epoch 4.')
  expect(text(3, '.crew-step-end.fail')).toMatch(/^Lease lost at .*\d\d:\d\dthe worker stopped$/)
  expect(text(4, '.crew-step-claim')).toBe('Claim epoch 5 · slot C.')
  expect(text(4, '.crew-step-checks')).toBe('pr_openci_greenhanded to review')
  expect(text(5, '.crew-step-checks')).toBe('→ Done')
  // Each mate's agent once, on its first step.
  expect(steps.map((s) => !!s.querySelector('.crew-step-agent'))).toEqual([true, true, true, false, false, false, false])
  // The merge card from when it was raised to when you merged; the merge isn't a note too.
  expect(text(6, '.crew-step-head .mono')).toMatch(/\d\d:\d\d → .*\d\d:\d\d$/)
  expect(text(6, 'p')).toBe('You merged #611.')
  expect(steps[6]!.querySelector('p code')!.textContent).toBe('#611')
  expect(steps[5]!.querySelector('.crew-run-notes')).toBeNull()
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
  // H7's head: the counts and the key; it opens on the mate holding the most runs, ringed, its inspector on the side and no run's path.
  expect(el.querySelector('.crew-flow-head > .dim')!.textContent).toBe('3 mates · 1 Captain / 1 run')
  expect([...el.querySelectorAll('.crew-flow-head .crew-key span')].map((x) => x.textContent)).toEqual(['Route', 'Handoff', 'Result', 'Bounce', 'Asks you'])
  expect(el.querySelector('.crew-fn.mate.on')!.getAttribute('aria-label')).toBe('eng: implement · LIN-42')
  expect(el.querySelector('.crew-full-side .crew-inspector-head')!.textContent).toBe('eng#2')
  expect(el.querySelectorAll('.crew-path')).toHaveLength(0)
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
  // A run picked in the strip is C2: its tag on the side, its lanes drawn over the others as its path, the head says what lines are.
  await click(row.querySelector('.crew-strip-run')!)
  expect(el.querySelector('.crew-full-side .crew-run-title')!.textContent).toBe('LIN-42 Link previews in the bar')
  expect(el.querySelector('.crew-fn.mate.on')).toBeNull()
  expect(el.querySelector('.crew-full-body.flow.run .crew-flow-head .crew-full-cap')!.textContent).toBe('Crew · live')
  expect([...el.querySelectorAll('.crew-full-main > .crew-key span')].map((x) => x.textContent)).toEqual(['route', 'handoff', 'result', 'bounce', 'asks you', "LIN-42's path"])
  expect(el.querySelectorAll('.crew-path').length).toBeGreaterThan(0)
  await act(async () => (root.unmount(), el.remove()))
})

// #1024: the flow body's panes.
async function mountFlow() {
  const { bridge } = harness()
  const leased = { ...debug, leases: [{ stage: 'implement', run: 'LIN-42', run_tag: 'LIN-42', mate_id: 'eng', epoch: 2, claimed_at: T0 + 40 * 60_000, lease_until: T0 + 50 * 60_000 }] }
  const api = bridge.api
  ;(bridge as unknown as { api: Bridge['api'] }).api = (async (m: string, path: string) => (path.startsWith('/v1/crew/debug') ? leased : api(m, path))) as Bridge['api']
  return mount(bridge, null)
}
const key = (el: Element, k: string, shift = false) => act(async () => void el.dispatchEvent(new KeyboardEvent('keydown', { key: k, shiftKey: shift, bubbles: true, cancelable: true })))
const saved = () => JSON.parse(localStorage.getItem('ttyl.crew.panes.1') ?? 'null')

test('#1024: Inspected closes from its head, comes back from the Crew head, and the choice is kept', async () => {
  localStorage.clear()
  const m = await mountFlow()
  expect(m.el.querySelector('.crew-full-side')).not.toBeNull()
  expect(m.el.querySelector('.crew-pane-sep.x')).not.toBeNull()
  await click(m.el.querySelector('.crew-full-side .crew-pane-close')!)
  expect(m.el.querySelector('.crew-full-side')).toBeNull()
  expect(m.el.querySelector('.crew-pane-sep.x')).toBeNull()
  expect(m.el.querySelector('.crew-full-body.flow')!.classList.contains('side-closed')).toBe(true)
  // Runs is untouched.
  expect(m.el.querySelector('.crew-strip')).not.toBeNull()
  expect(saved().sideOpen).toBe(false)
  expect(saved().runsOpen).toBe(true)
  // Closed stays closed on the next open.
  await m.done()
  const again = await mountFlow()
  expect(again.el.querySelector('.crew-full-side')).toBeNull()
  await click(button(again.el, 'Show Inspected'))
  expect(again.el.querySelector('.crew-full-side')).not.toBeNull()
  expect(saved().sideOpen).toBe(true)
  await again.done()
})

test('#1024: Runs closes and reopens on its own', async () => {
  localStorage.clear()
  const m = await mountFlow()
  await click(m.el.querySelector('.crew-strip .crew-pane-close')!)
  expect(m.el.querySelector('.crew-strip')).toBeNull()
  expect(m.el.querySelector('.crew-pane-sep.y')).toBeNull()
  expect(m.el.querySelector('.crew-full-side')).not.toBeNull()
  expect(saved().runsOpen).toBe(false)
  expect(saved().sideOpen).toBe(true)
  await click(button(m.el, 'Show Runs'))
  expect(m.el.querySelector('.crew-strip')).not.toBeNull()
  // Both closed: both chips, and the graph is the whole body.
  await click(m.el.querySelector('.crew-strip .crew-pane-close')!)
  await click(m.el.querySelector('.crew-full-side .crew-pane-close')!)
  expect(m.el.querySelector('.crew-full-side, .crew-strip')).toBeNull()
  expect(button(m.el, 'Show Inspected')).toBeDefined()
  expect(button(m.el, 'Show Runs')).toBeDefined()
  // Picking a mate on the graph shows its inspector again.
  await click(m.el.querySelector('.crew-fn.mate[aria-label^="eng"]')!)
  expect(m.el.querySelector('.crew-full-side .crew-inspector-head')!.textContent).toBe('eng#2')
  expect(saved().sideOpen).toBe(true)
  await m.done()
})

test('#1024: the dividers are separators; arrow keys resize, Shift steps further, Home/End go to the limits, a double-click resets, and sizes are kept', async () => {
  localStorage.clear()
  const m = await mountFlow()
  const body = m.el.querySelector<HTMLElement>('.crew-full-body.flow')!
  const v = m.el.querySelector('.crew-pane-sep.x')!
  const h = m.el.querySelector('.crew-pane-sep.y')!
  expect(v.getAttribute('role')).toBe('separator')
  expect(v.getAttribute('aria-orientation')).toBe('vertical')
  expect(h.getAttribute('aria-orientation')).toBe('horizontal')
  expect(v.getAttribute('aria-valuenow')).toBe('340')
  // Left grows the Inspected pane, right shrinks it.
  await key(v, 'ArrowLeft')
  expect(v.getAttribute('aria-valuenow')).toBe('356')
  expect(body.style.getPropertyValue('--side')).toBe('356px')
  await key(v, 'ArrowLeft', true)
  expect(v.getAttribute('aria-valuenow')).toBe('420')
  await key(v, 'ArrowRight')
  expect(v.getAttribute('aria-valuenow')).toBe('404')
  await key(v, 'Home')
  expect(v.getAttribute('aria-valuenow')).toBe('240')
  // No keyboard path takes it below the minimum.
  await key(v, 'ArrowRight', true)
  expect(v.getAttribute('aria-valuenow')).toBe('240')
  // Up grows Runs.
  await key(h, 'ArrowUp')
  expect(h.getAttribute('aria-valuenow')).toBe('184')
  expect(body.style.getPropertyValue('--runs')).toBe('184px')
  await key(h, 'ArrowDown', true)
  await key(h, 'ArrowDown', true)
  await key(h, 'ArrowDown', true)
  expect(h.getAttribute('aria-valuenow')).toBe('72')
  expect(saved()).toMatchObject({ side: 240, runs: 72 })
  // Sizes come back on the next open.
  await m.done()
  const again = await mountFlow()
  expect(again.el.querySelector('.crew-pane-sep.x')!.getAttribute('aria-valuenow')).toBe('240')
  expect(again.el.querySelector('.crew-pane-sep.y')!.getAttribute('aria-valuenow')).toBe('72')
  await act(async () => void again.el.querySelector('.crew-pane-sep.x')!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })))
  expect(again.el.querySelector('.crew-pane-sep.x')!.getAttribute('aria-valuenow')).toBe('340')
  await again.done()
})

test('#1024: the graph scales to the height its box has, down to a floor, and not at all when it fits', async () => {
  localStorage.clear()
  const boxes: Array<(w: number, h: number) => void> = []
  ;(globalThis as { ResizeObserver?: unknown }).ResizeObserver = class {
    cb: ResizeObserverCallback
    constructor(cb: ResizeObserverCallback) {
      this.cb = cb
    }
    observe(el: Element) {
      boxes.push((w, h) => this.cb([{ target: el, contentRect: { width: w, height: h } } as ResizeObserverEntry], this as unknown as ResizeObserver))
    }
    disconnect() {}
    unobserve() {}
  }
  const m = await mountFlow()
  const scale = () => Number(m.el.querySelector('.crew-flow')!.getAttribute('data-scale'))
  const fit = (w: number, h: number) => act(async () => boxes.forEach((b) => b(w, h)))
  await fit(900, 2000)
  expect(scale()).toBe(1)
  expect(m.el.querySelector<HTMLElement>('.crew-flow-canvas')!.style.transform).toBe('')
  await fit(900, 20)
  expect(scale()).toBe(0.6)
  const canvas = m.el.querySelector<HTMLElement>('.crew-flow-canvas')!
  expect(canvas.style.transform).toBe('scale(0.6)')
  // The scaled graph takes the room it needs in the box, so nothing is cut off at the bottom.
  const natural = parseFloat(canvas.style.height)
  expect(parseFloat((m.el.querySelector('.crew-flow-fit') as HTMLElement).style.height)).toBeCloseTo(natural * 0.6)
  await m.done()
  delete (globalThis as { ResizeObserver?: unknown }).ResizeObserver
})

test('#1024: ten mates fit beneath the Project Graph header with Runs open', async () => {
  const workspace = 1
  localStorage.removeItem('ttyl.crew.panes.1')
  const restore = globalThis.ResizeObserver
  const boxes = new Map<Element, ResizeObserverCallback>()
  globalThis.ResizeObserver = class {
    constructor(private callback: ResizeObserverCallback) {}
    observe(el: Element) { boxes.set(el, this.callback) }
    unobserve(el: Element) { boxes.delete(el) }
    disconnect() {
      for (const [el, callback] of boxes) if (callback === this.callback) boxes.delete(el)
    }
  }
  const extras = Array.from({ length: 7 }, (_, i) => ({ id: `idle-${i}`, number: i + 4, name: `idle-${i}`, workspace, status: 'idle' as const }))
  const leased = {
    ...debug,
    leases: [{ stage: 'implement', run: 'LIN-42', run_tag: 'LIN-42', mate_id: 'eng', epoch: 2 }],
    stages: debug.stages.map((s, i) => ({
      ...s,
      mates: [...s.mates, ...extras.filter((_, n) => n % debug.stages.length === i).map((m) => ({ mate_id: m.id, label: m.name, busy: false, run: null }))],
    })),
  }
  const { bridge } = harness([], { debug: leased })
  const { ProjectHome } = await import('../views/ProjectHome.tsx')
  const fixture = { ...state, mates: [...state.mates, ...extras] } as DaemonState
  const ws = { crew: true } as WorkspaceView
  const el = document.createElement('div')
  document.body.append(el)
  const root = createRoot(el)
  const resize = (target: Element, width: number, height: number) => boxes.get(target)?.([{ target, contentRect: { width, height } } as ResizeObserverEntry], {} as ResizeObserver)
  try {
    await act(async () => root.render(createElement(ProjectHome, { bridge, state: fixture, workspace, ws, name: 'ttyl', tab: 'graph' })))
    await tick()
    // Both drawing modes are controlled by the live ProjectHome header.
    await click(button(el.querySelector('.home-head') as HTMLElement, 'stages'))
    expect(el.querySelector('.crew-flow.fit')).toBeNull()
    await click(button(el.querySelector('.home-head') as HTMLElement, 'mates'))
    expect(el.querySelector('.home-head [role=tab][aria-selected=true]')?.textContent).toContain('Graph')

    const flow = el.querySelector('.crew-full-body.flow')!
    const graph = el.querySelector('.crew-flow.fit')!
    expect(graph.querySelectorAll('.crew-fn.mate')).toHaveLength(10)
    expect(graph.querySelector('.crew-fn.done')).not.toBeNull()
    expect(el.querySelector('.crew-strip')).not.toBeNull()
    for (const [width, height, paneHeight] of [[1026, 392, 640], [866, 304, 480]] as const) {
      await act(async () => {
        resize(flow, width + 390, paneHeight)
        resize(graph, width, height)
      })
      const bounds = graph.querySelector<HTMLElement>('.crew-flow-fit')!
      const scale = Number(graph.getAttribute('data-scale'))
      expect(scale).toBeGreaterThanOrEqual(0.6)
      expect(parseFloat(bounds.style.height)).toBeLessThanOrEqual(height + 1)
      expect(parseFloat(bounds.style.width)).toBeLessThanOrEqual(width + 1)
    }
    expect(el.querySelector('.crew-pane-sep.y')?.getAttribute('aria-valuenow')).toBe('96')
    await act(async () => resize(flow, 1416, 640))
    expect(el.querySelector('.crew-pane-sep.y')?.getAttribute('aria-valuenow')).toBe('168')
    expect(localStorage.getItem('ttyl.crew.panes.1')).toBeNull()
  } finally {
    await act(async () => root.unmount())
    el.remove()
    globalThis.ResizeObserver = restore
  }
})
