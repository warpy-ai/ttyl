import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, beforeAll, beforeEach, expect, test } from 'bun:test'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import type { Bridge } from '../lib/bridge.ts'
import type { DaemonState } from '../lib/store.ts'

// The Crew tab: the Graph of the crew map with live stages and queues, the
// Stream of the log's tail newest first, narrowed by mate; dark when Crew is off.

beforeAll(() => {
  GlobalRegistrator.register({ url: 'http://localhost:5173/' })
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})
afterAll(() => GlobalRegistrator.unregister())
// The Graph tab draws mates unless the stages drawing was picked; tests of the stages drawing pick it.
beforeEach(() => localStorage.removeItem('ttyl.crew.graph'))
const stagesView = () => localStorage.setItem('ttyl.crew.graph', 'stages')

const state = {
  mates: [
    { id: 'c_1', number: 1, name: 'lead' },
    { id: 'c_2', number: 2, name: 'desktop-ui' },
  ],
  helpers: [],
} as unknown as DaemonState

const e = (seq: number, mate_id: string, kind: string, detail: string) => ({ seq, at: Date.now(), kind, mate_id, run: null, detail })

function bridgeWith(debug: unknown, paths: string[] = []) {
  return {
    api: async (_m: string, path: string) => {
      paths.push(path)
      return path.startsWith('/v1/crew/debug') ? debug : { events: [], cursor: 3, more: false }
    },
    onEvent: () => () => {},
  } as unknown as Bridge
}

async function tab(el: HTMLElement, name: string) {
  const b = [...el.querySelectorAll<HTMLButtonElement>('.crew-seg button')].find((x) => x.textContent === name)!
  await act(async () => {
    b.click()
    await new Promise((r) => setTimeout(r, 10))
  })
}

async function mount(bridge: Bridge) {
  const { CrewTab } = await import('./Crew.tsx')
  const el = document.createElement('div')
  document.body.appendChild(el)
  const root = createRoot(el)
  await act(async () => root.render(createElement(CrewTab, { bridge, state, workspace: 1 })))
  await act(async () => {
    await new Promise((r) => setTimeout(r, 10))
  })
  return { el, done: () => act(async () => (root.unmount(), el.remove())) }
}

test('Stream lists the tail newest first and the mate filter narrows it', async () => {
  const paths: string[] = []
  const events = [e(1, 'c_1', 'handoff', 'to desktop-ui'), e(2, 'c_2', 'ci', 'CI red'), e(3, 'c_1', 'merge', 'merged')]
  const { el, done } = await mount(bridgeWith({ crew: true, events, last_seq: 3, stages: [], queue: [], warnings: [] }, paths))
  expect(paths).toContain('/v1/crew/debug?workspace=1&tail=200')
  await tab(el, 'Stream')
  const rows = () => [...el.querySelectorAll('.crew-ev')].map((r) => r.querySelector('.crew-text')!.textContent)
  expect(rows()).toEqual(['lead merged', 'desktop-ui CI red', 'lead to desktop-ui'])
  const chip = (label: string) => el.querySelector<HTMLButtonElement>(`.crew-chip-btn[aria-label="${label}"]`)!
  const choose = async (label: string, name: string) => {
    await act(async () => chip(label).click())
    const opt = [...el.querySelectorAll<HTMLButtonElement>('.crew-pick-list [role="option"]')].find((o) => o.textContent === name)!
    await act(async () => opt.click())
  }
  await choose('Filter by mate', 'desktop-ui')
  expect(rows()).toEqual(['desktop-ui CI red'])
  await done()
})

test('Stream groups rows by minute, tags them in colour, filters by run, and says what it keeps', async () => {
  // Today, so `when` shows the bare clock whatever day the suite runs on.
  const at = new Date().setHours(14, 40, 10, 0)
  const ev = (seq: number, ms: number, kind: string, detail: string, run: string | null) => ({ seq, at: at + ms, kind, mate_id: 'c_1', run, detail })
  const events = [
    ev(1, 0, 'claim_lost', 'implement epoch 1: its session is gone', 'LIN-42'),
    ev(2, 20_000, 'ci', 'o/r#614 failing: Bar.test.tsx', 'LIN-42'),
    ev(3, 70_000, 'merge', 'merged: o/r#611', 'LIN-48'),
    ev(4, 80_000, 'ci', 'o/r#614 passing', 'LIN-51'),
  ]
  const { el, done } = await mount(bridgeWith({ crew: true, events, last_seq: 4, stages: [], queue: [], warnings: [] }))
  await tab(el, 'Stream')
  // Two minutes, newest first, the time once each.
  expect([...el.querySelectorAll('.crew-min time')].map((x) => x.textContent)).toEqual(['14:41', '14:40'])
  expect([...el.querySelectorAll('.crew-min')].map((g) => g.querySelectorAll('.crew-ev').length)).toEqual([2, 2])
  const tags = [...el.querySelectorAll('.crew-ev')].map((x) => [x.querySelector('.crew-ev-kind')!.textContent, x.getAttribute('data-tone')])
  expect(tags).toEqual([
    ['CI', 'done'],
    ['Merged', 'done'],
    ['CI', 'error'],
    ['Claim', 'error'],
  ])
  expect(el.querySelector('.crew-live')!.textContent).toBe('Live')
  // A run tag stays whole: it carries its own no-wrap class and a plain space before it.
  const runTag = el.querySelector('.crew-ev .crew-run-tag')!
  expect(runTag.textContent).toMatch(/^(LIN-\d+)$/)
  expect(runTag.previousSibling!.textContent).toBe(' ')
  expect(el.querySelector('.crew-foot')!.textContent).toBe('Newest first · 4 kept of 10,000Hover a time for the date')
  // Run is a chip too, and narrows the rows.
  await act(async () => el.querySelector<HTMLButtonElement>('.crew-chip-btn[aria-label="Filter by run"]')!.click())
  expect([...el.querySelectorAll('.crew-pick-list [role="option"]')].map((o) => o.textContent)).toEqual(['All runs', 'LIN-51', 'LIN-48', 'LIN-42'])
  await act(async () => [...el.querySelectorAll<HTMLButtonElement>('.crew-pick-list [role="option"]')].find((o) => o.textContent === 'LIN-42')!.click())
  expect(el.querySelectorAll('.crew-ev')).toHaveLength(2)
  expect(el.querySelector('.crew-pick-list')).toBeNull()
  // Claims lost, ended or requeued all answer to the one Claim kind.
  await act(async () => el.querySelector<HTMLButtonElement>('.crew-chip-btn[aria-label="Filter by kind"]')!.click())
  expect([...el.querySelectorAll('.crew-pick-list [role="option"]')].map((o) => o.textContent)).toEqual(['All kinds', 'Claim', 'CI', 'Merged'])
  await done()
})

test("Feed's picker lists the roster with tiles, and the lane pills are the mate's runs", async () => {
  const paths: string[] = []
  const feed = (mate: string) => ({ workspace: 1, mate_id: mate, urgent_from: 0.9, digest_from: 0.6, urgent: [], digest: { of: 5, used: 0, items: [] }, held: { total: 0, by_reason: [], items: [] } })
  const claim = (seq: number, mate_id: string, run: string) => ({ seq, at: Date.now(), kind: 'claim', mate_id, run, detail: 'took it' })
  const debug = { crew: true, events: [claim(1, 'c_1', 'LIN-42'), claim(2, 'c_1', 'LIN-51'), claim(3, 'c_2', 'LIN-60')], last_seq: 3, stages: [], queue: [], warnings: [] }
  const bridge = {
    api: async (_m: string, path: string) => {
      paths.push(path)
      return path.startsWith('/v1/crew/debug') ? debug : path.startsWith('/v1/crew/feed') ? feed(path.includes('mate=c_2') ? 'c_2' : 'c_1') : { events: [], cursor: 3, more: false }
    },
    onEvent: () => () => {},
  } as unknown as Bridge
  const { el, done } = await mount(bridge)
  await tab(el, 'Feed')
  const picker = () => el.querySelector<HTMLButtonElement>('.crew-chip-btn[aria-label="Whose feed"]')!
  expect(picker().textContent).toBe('lead2 lanes')
  expect([...el.querySelectorAll('.crew-pills button')].map((b) => b.textContent)).toEqual(['All lanes', 'LIN-51', 'LIN-42'])
  // A lane narrows the feed to that run.
  await act(async () => [...el.querySelectorAll<HTMLButtonElement>('.crew-pills button')].find((b) => b.textContent === 'LIN-42')!.click())
  expect(paths.some((p) => p.includes('mate=c_1') && p.includes('run=LIN-42'))).toBe(true)
  // The list has every mate of the workspace, each with its tile.
  await act(async () => picker().click())
  const options = [...el.querySelectorAll('.crew-pick-list [role="option"]')]
  expect(options.map((o) => o.textContent)).toEqual(['#1 lead', '#2 desktop-ui'])
  expect(options.every((o) => o.querySelector('.mate-tile'))).toBe(true)
  await act(async () => (options[1] as HTMLButtonElement).click())
  // Another mate: its own lanes, and the run narrowing is cleared.
  expect(picker().textContent).toBe('desktop-ui1 lane')
  expect([...el.querySelectorAll('.crew-pills button')].map((b) => b.textContent)).toEqual(['All lanes', 'LIN-60'])
  expect(el.querySelector('.crew-pills button.on')!.textContent).toBe('All lanes')
  await done()
})

test('says Crew is off, and polls nothing more, when ttyld says so', async () => {
  const paths: string[] = []
  const { el, done } = await mount(bridgeWith({ crew: false, events: [], last_seq: 0 }, paths))
  expect(el.textContent).toContain('Crew is off for this project')
  expect(paths.filter((p) => p.startsWith('/v1/crew/events'))).toEqual([])
  await done()
})

test('Graph draws the stages with their counts, run dots, and opens a stage', async () => {
  stagesView()
  const debug = {
    crew: true,
    events: [],
    last_seq: 0,
    warnings: [],
    stages: [
      { stage: 'implement', role: 'eng', mates: [{ mate_id: 'c_2', label: '#2 desktop-ui', busy: true, run: 'r_a' }], queued: 0, to: [{ stage: 'review', when: 'PR open' }] },
      { stage: 'review', role: 'review', mates: [], queued: 2, to: [{ stage: 'implement', when: 'changes' }, { stage: 'end' }] },
    ],
    queue: [
      { stage: 'review', role: 'review', kind: 'rework', run: 'r_b', from: '#1 lead', task: 'fix it', enqueued_at: 1 },
      { stage: 'review', role: 'review', kind: 'new', run: 'r_c', from: '#1 lead', task: 'look', enqueued_at: 2 },
    ],
  }
  const paths: string[] = []
  const { el, done } = await mount(bridgeWith(debug, paths))
  await tab(el, 'Graph')
  // The board asks for today's counts, from local midnight.
  expect(paths).toContain(`/v1/crew/debug?workspace=1&tail=1&since=${new Date().setHours(0, 0, 0, 0)}`)
  const nodes = [...el.querySelectorAll('.crew-node[role="button"]')].map((n) => n.getAttribute('aria-label'))
  // review has no mate: a map problem, marked on its stage.
  expect(nodes).toEqual(['implement: 1 busy · 0 queued', 'review: no mate has the role review. 2 runs wait.'])
  expect(el.querySelector('.crew-node.end')!.textContent).toBe('Done')
  expect(el.querySelectorAll('.crew-run')).toHaveLength(3)
  expect(el.querySelectorAll('.crew-run.queued.rework')).toHaveLength(1)
  expect(el.querySelectorAll('.crew-edge.back')).toHaveLength(1)
  await act(async () => {
    el.querySelectorAll<SVGGElement>('.crew-node[role="button"]')[1].dispatchEvent(new MouseEvent('click', { bubbles: true }))
  })
  const items = [...el.querySelectorAll('.crew-queue li')].map((li) => li.textContent)
  expect(items.map((i) => i!.replace(/Waiting \d+ min/, 'Waiting N min'))).toEqual([
    '1Reworkr_bfix itBack from #1 lead, so it goes first.',
    '2Newr_clookNew work, oldest first. Waiting N min.',
  ])
  // The card says "N of M mates busy" until ttyld sends lanes; the side tab draws no legend (C10).
  expect(el.querySelector('.crew-stage-count')!.textContent).toBe('0 of 0 mates busy')
  expect(el.querySelector('.crew-queue-head')!.textContent).toBe('Queue · priority order')
  expect(el.querySelector('.crew-key')).toBeNull()
  await done()
})

test('Graph: a fresh handoff rides its edge with its label; an open stage counts lanes once ttyld sends them', async () => {
  stagesView()
  const debug = {
    crew: true,
    events: [],
    last_seq: 0,
    warnings: [],
    stages: [
      { stage: 'implement', role: 'eng', mates: [{ mate_id: 'c_2', label: '#2 desktop-ui', busy: true, run: 'r_a', lanes: { open: 3, busy: 2 } }], queued: 0, to: [{ stage: 'review' }] },
      { stage: 'review', role: 'review', mates: [{ mate_id: 'c_3', label: '#3 review', busy: false, run: null, lanes: { open: 2, busy: 0 } }], queued: 1, to: [{ stage: 'end' }] },
    ],
    queue: [{ stage: 'review', role: 'review', kind: 'new', run: 'r_c', from: '#2 desktop-ui', task: 'look', enqueued_at: Date.now() }],
  }
  const { el, done } = await mount(bridgeWith(debug))
  await tab(el, 'Graph')
  expect(el.querySelector('.crew-fly-label')!.textContent).toBe('r_c → review')
  // The flying run is not also a dot in its queue.
  expect(el.querySelectorAll('.crew-run')).toHaveLength(2)
  await act(async () => {
    el.querySelectorAll<SVGGElement>('.crew-node[role="button"]')[0].dispatchEvent(new MouseEvent('click', { bubbles: true }))
  })
  expect(el.querySelector('.crew-stage-count')!.textContent).toBe('2 of 3 lanes busy')
  expect(el.querySelector('.crew-mates li')!.textContent).toContain('busy · 2 of 3 lanes')
  await done()
})

test('Graph: the full view puts the Captain and You beside the stages, today on Captain and Done, and the lines that moved lately pulse; the side tab draws the map alone (C10)', async () => {
  stagesView()
  const now = Date.now()
  const ev = (seq: number, kind: string, mate_id: string | null, run: string, detail: string) => ({ seq, at: now - (10 - seq) * 1000, kind, mate_id, run, detail })
  const debug = {
    crew: true,
    events: [],
    last_seq: 0,
    warnings: [],
    today: { since: 0, routed: 6, returned: 2, merged: 4 },
    stages: [
      { stage: 'triage', role: 'pm', mates: [{ mate_id: 'c_1', label: '#1 lead', busy: true, run: 'r_a' }], queued: 0, to: [{ stage: 'implement' }] },
      { stage: 'implement', role: 'eng', mates: [{ mate_id: 'c_2', label: '#2 desktop-ui', busy: true, run: 'r_a' }], queued: 0, to: [{ stage: 'end' }] },
    ],
    queue: [],
  }
  const events = [
    ev(1, 'handoff', null, 'r_a', 'router to stage triage, queued: a'),
    ev(2, 'claim', 'c_1', 'r_a', 'took stage triage, epoch 1'),
    ev(3, 'handoff', 'c_1', 'r_a', 'to stage implement, queued: a'),
    ev(4, 'claim', 'c_2', 'r_a', 'took stage implement, epoch 1'),
    ev(5, 'claim_done', 'c_2', 'r_a', 'completed'),
  ]
  const bridge = {
    api: async (_m: string, path: string) => (path.startsWith('/v1/crew/debug') ? { ...debug, events: path.includes('tail=200') ? events : [], last_seq: 5 } : { events: [], cursor: 5, more: false }),
    onEvent: () => () => {},
  } as unknown as Bridge
  const { CrewTab } = await import('./Crew.tsx')
  const el = document.createElement('div')
  document.body.appendChild(el)
  const root = createRoot(el)
  // desktop-ui waits on you: an approval is open.
  const asking = { ...state, approvals: [{ id: 'a1', mate_id: 'c_2', tool_name: 'Bash', description: '', input_preview: '', created_at: now }] } as DaemonState
  await act(async () => root.render(createElement(CrewTab, { bridge, state: asking, workspace: 1 })))
  await act(async () => new Promise((r) => setTimeout(r, 20)))
  const lines = () => [...el.querySelectorAll('.crew-edge')].map((p) => p.querySelector('title')!.textContent)
  const pulses = () => [...el.querySelectorAll('.crew-pulse')].map((p) => p.getAttribute('class'))
  // The side tab: the stages and Done, nothing above them, no count under Done.
  expect(el.querySelector('.crew-node.captain')).toBeNull()
  expect(el.querySelector('.crew-node.you')).toBeNull()
  expect(el.querySelector('.crew-node.end')!.textContent).toBe('Done')
  expect(lines()).toEqual(['handoff: triage → implement', 'handoff: implement → Done'])
  expect(pulses()).toEqual(['crew-pulse handoff'])
  // The full view's size draws the rest.
  const { Graph } = await import('./Crew.tsx')
  const { crewFlows, FULL_GRAPH } = await import('../lib/crew.ts')
  const board = { ...debug, events } as unknown as Parameters<typeof crewFlows>[1]
  await act(async () => root.render(createElement(Graph, { board, who: (id: string) => id, problems: [], stale: false, size: FULL_GRAPH, flows: crewFlows(events, board), asking: ['c_2'] })))
  const label = (cls: string) => el.querySelector(`.crew-node.${cls}`)!.getAttribute('aria-label')
  expect(label('captain')).toBe('Captain: routed 6 · returned 2')
  expect(label('you')).toBe('You: asks · 1 waiting')
  expect(el.querySelector('.crew-node.end')!.textContent).toBe('Donemerged today · 4')
  // One line of each kind: routed into triage, handed to implement, its result back, and the ask.
  expect(lines()).toEqual(['handoff: triage → implement', 'handoff: implement → Done', 'route: Captain → triage', 'result: implement → Captain', 'asks you: implement → You'])
  // What moved in the last minutes pulses; the edge to Done saw nothing.
  expect(pulses()).toEqual(['crew-pulse handoff', 'crew-pulse route', 'crew-pulse result', 'crew-pulse ask'])
  await act(async () => (root.unmount(), el.remove()))
})

test('Graph draws the crew as mates (C1): the Captain, You, each mate with its stage and runs, Done; a lane per open run; a mate opens its stage', async () => {
  const now = Date.now()
  const ev = (seq: number, kind: string, mate_id: string | null, run: string, detail: string) => ({ seq, at: now - (10 - seq) * 1000, kind, mate_id, run, detail })
  const debug = {
    crew: true,
    events: [],
    last_seq: 0,
    warnings: [],
    today: { since: 0, routed: 2, returned: 1, merged: 3 },
    stages: [
      { stage: 'triage', role: 'pm', mates: [{ mate_id: 'c_1', label: '#1 lead', busy: false, run: null }], queued: 1, to: [{ stage: 'implement' }] },
      { stage: 'implement', role: 'eng', mates: [{ mate_id: 'c_2', label: '#2 desktop-ui', busy: true, run: 'r_a' }], queued: 0, to: [{ stage: 'end' }] },
    ],
    queue: [{ stage: 'triage', role: 'pm', kind: 'new', run: 'r_b', run_tag: 'LIN-2', from: 'router', task: 'b', enqueued_at: now - 60_000 }],
    leases: [{ stage: 'implement', run: 'r_a', run_tag: 'LIN-1', mate_id: 'c_2', claimed_at: now - 5000 }],
  }
  const events = [
    ev(1, 'handoff', null, 'r_a', 'router to stage triage, queued: a'),
    ev(2, 'claim', 'c_1', 'r_a', 'took stage triage, epoch 1'),
    ev(3, 'handoff', 'c_1', 'r_a', 'to stage implement, queued: a'),
    ev(4, 'claim', 'c_2', 'r_a', 'took stage implement, epoch 1'),
  ]
  const posts: string[] = []
  const bridge = {
    api: async (m: string, path: string) => {
      if (m === 'POST') return void posts.push(path)
      return path.startsWith('/v1/crew/debug') ? { ...debug, events: path.includes('tail=200') ? events : [], last_seq: 4 } : { events: [], cursor: 4, more: false }
    },
    onEvent: () => () => {},
  } as unknown as Bridge
  const { el, done } = await mount(bridge)
  await tab(el, 'Graph')
  // The Captain on top with today's counts, then You, the mates in map order and Done.
  expect([...el.querySelectorAll('.crew-fn')].map((n) => n.getAttribute('aria-label'))).toEqual([
    'Captain: routing, routed 2 · returned 1',
    'You: nothing waiting',
    'lead: triage · idle',
    'desktop-ui: implement · LIN-1',
    'Done: merged today · 3',
  ])
  // Every line is a run between the Captain and a mate: the held run to its holder, the queued one to its stage's only mate; the handoff goes between the mates.
  expect([...el.querySelectorAll('.crew-lane .wire title')].map((x) => x.textContent)).toEqual([
    'asks you: Captain → You',
    'route: Captain → lead · LIN-2',
    'route: Captain → desktop-ui · LIN-1',
    'result: Captain → Done',
    'handoff: lead → desktop-ui',
  ])
  // What moved in the last minutes carries dots; nobody waits on you, so that line is still.
  expect([...el.querySelectorAll('.crew-dots')].map((d) => d.parentElement!.getAttribute('class'))).toEqual(['crew-lane route', 'crew-lane route', 'crew-lane handoff'])
  expect(el.querySelector('.crew-pill.route')!.textContent).toBe('↑ 2 runs')
  expect([...el.querySelectorAll('.crew-key span')].map((x) => x.textContent)).toEqual(['route', 'handoff', 'result', 'bounce', 'asks you'])
  // A mate opens its stage's card, with Hold.
  await act(async () => el.querySelector<HTMLButtonElement>('.crew-fn.mate[aria-label^="desktop-ui"]')!.click())
  expect(el.querySelector('.crew-fn.mate.on')!.getAttribute('aria-label')).toBe('desktop-ui: implement · LIN-1')
  expect(el.querySelector('.crew-stage-head b')!.textContent).toBe('implement')
  await act(async () => [...el.querySelectorAll<HTMLButtonElement>('.crew-stage-head button')].find((b) => b.textContent === 'Hold')!.click())
  expect(posts).toEqual(['/v1/crew/stages/implement/hold?workspace=1'])
  await done()
})

test('Lanes gives each mate of the workspace a card and a line per lane, with its stretches', async () => {
  const now = Date.now()
  const events = [
    { seq: 1, at: now - 30 * 60_000, kind: 'status', mate_id: 'c_2', run: null, detail: 'Working: #588 lanes' },
    { seq: 2, at: now - 10 * 60_000, kind: 'merge', mate_id: 'c_2', run: null, detail: 'merged: #626' },
    { seq: 3, at: now - 100 * 60_000, kind: 'claim', mate_id: 'c_1', run: 'LIN-42', detail: 'took stage implement, epoch 2' },
    { seq: 4, at: now - 90 * 60_000, kind: 'claim_lost', mate_id: 'c_1', run: 'LIN-42', detail: 'implement epoch 2: lapsed' },
    { seq: 5, at: now - 5 * 60_000, kind: 'ci', mate_id: 'c_2', run: null, detail: 'warpy-ai/ttyl#9 passing' },
  ]
  const { el, done } = await mount(bridgeWith({ crew: true, events, last_seq: 2, stages: [], queue: [], warnings: [] }))
  await tab(el, 'Lanes')
  expect([...el.querySelectorAll('.ln-card b')].map((b) => b.textContent)).toEqual(['lead', 'desktop-ui'])
  expect([...el.querySelectorAll('.ln-card .ln-lanes')].map((b) => b.textContent)).toEqual(['0 of 1 lane running', '1 of 1 lane running'])
  // The lost claim reads as its run, red and dashed; the run then sits parked until someone takes it; desktop-ui's turn runs to now.
  expect([...el.querySelectorAll('.ln-run')].map((r) => r.getAttribute('class'))).toEqual(['ln-run failed', 'ln-run parked', 'ln-run running'])
  expect([...el.querySelectorAll('.ln-label')].map((l) => [l.className, l.textContent])).toEqual([
    ['ln-label parked', 'parked, waits'],
    ['ln-label running', '#588 lanes'],
  ])
  // Ten minutes is too short in the side panel for the lost claim's words: its tooltip has them.
  expect(el.querySelector('.ln-run.failed title')!.textContent).toBe('LIN-42 · e2 · claim lost · 10 min')
  expect(el.querySelectorAll('.ln-run.running .ln-dots')).toHaveLength(1)
  // The merge and the green CI are dots on desktop-ui's line.
  expect(el.querySelectorAll('.ln-dot.green')).toHaveLength(2)
  expect([...el.querySelectorAll('.ln-no')].map((s) => s.textContent)).toEqual(['lane 1', 'lane 1'])
  expect([...el.querySelectorAll('.ln-key span')].map((s) => s.textContent)).toEqual(['running', 'done', 'parked', 'handoff', 'sent back', 'claim lost', 'merge or CI green', 'CI red'])
  expect(el.querySelector('.ln-tick.now')!.textContent).toBe('now')
  await done()
})

test('Lanes says rework over a run back at a stage it went through, and names the stage for a mate that works several', async () => {
  const now = Date.now()
  const events = [
    { seq: 1, at: now - 118 * 60_000, kind: 'claim', mate_id: 'c_1', run: 'LIN-60', detail: 'took stage triage, epoch 1' },
    { seq: 2, at: now - 70 * 60_000, kind: 'claim_done', mate_id: 'c_1', run: 'LIN-60', detail: 'handed off' },
    { seq: 3, at: now - 60 * 60_000, kind: 'claim', mate_id: 'c_1', run: 'LIN-66', detail: 'took stage plan, epoch 1' },
    { seq: 4, at: now - 110 * 60_000, kind: 'claim', mate_id: 'c_2', run: 'LIN-42', detail: 'took stage implement, epoch 1' },
    { seq: 5, at: now - 75 * 60_000, kind: 'claim_done', mate_id: 'c_2', run: 'LIN-42', detail: 'handed off' },
    { seq: 6, at: now - 60 * 60_000, kind: 'claim', mate_id: 'c_2', run: 'LIN-42', detail: 'took stage implement, epoch 2' },
  ]
  const { el, done } = await mount(bridgeWith({ crew: true, events, last_seq: 6, stages: [], queue: [], warnings: [] }))
  await tab(el, 'Lanes')
  // Each says as much as its line has room for: the epoch goes before the stage word, and that before the run.
  expect([...el.querySelectorAll('.ln-label')].map((l) => l.textContent)).toEqual(['LIN-60 triage', 'LIN-66 plan · e1', 'LIN-42', 'LIN-42 rework · e2'])
  await done()
})

test('Lanes: a dotted line labelled with the file joins two lanes that clash, and the banner offers Open both but no Hold', async () => {
  const now = Date.now()
  const events = [
    { seq: 1, at: now - 30 * 60_000, kind: 'status', mate_id: 'c_1', run: null, detail: 'Working: #612 composer' },
    { seq: 2, at: now - 25 * 60_000, kind: 'status', mate_id: 'c_2', run: null, detail: 'Working: #588 lanes' },
    { seq: 3, at: now - 8 * 60_000, kind: 'lane_clash', mate_id: 'c_1', run: null, detail: "desktop-ui's lane also touches app/src/views/Bar.tsx" },
    { seq: 4, at: now - 8 * 60_000, kind: 'lane_clash', mate_id: 'c_2', run: null, detail: "lead's lane also touches app/src/views/Bar.tsx" },
  ]
  const { el, done } = await mount(bridgeWith({ crew: true, events, last_seq: 4, stages: [], queue: [], warnings: [] }))
  await tab(el, 'Lanes')
  expect(el.querySelectorAll('.ln-run.clash .glow')).toHaveLength(2)
  // The side panel's drawing: 340 px, each card over its lane, the axis from 48 to 318 over two hours; the clash
  // began 112 minutes in, and the line runs from under lead's lane to over desktop-ui's.
  expect(el.querySelector('.ln-clash-line')!.getAttribute('d')).toBe('M300 94V160')
  // Its tag sits just over desktop-ui's lane, pulled in so it ends inside the drawing.
  const tag = el.querySelector<HTMLElement>('.ln-clash-tag')!
  expect([tag.textContent, tag.style.left, tag.style.top]).toEqual(['clash · Bar.tsx', '281.5px', '141px'])
  const banner = el.querySelector('.ln-clash')!
  expect(banner.textContent).toContain('Clash since')
  expect(banner.textContent).toContain('Glowing amber above, joined by the dotted line.')
  // ttyld holds a stage, not one run, so the banner has no Hold for the run.
  expect([...banner.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Open both'])
  await done()
})

test('the views are Graph, Lanes, Stream and Feed (the router chat has its own panel); the expand button opens the full view', async () => {
  const bridge = bridgeWith({ crew: true, events: [], last_seq: 0, stages: [], queue: [], warnings: [] })
  const { el, done } = await mount(bridge)
  expect([...el.querySelectorAll('.crew-seg button')].map((b) => b.textContent)).toEqual(['Graph', 'Lanes', 'Stream', 'Feed'])
  expect(el.querySelector('.crew-seg button.on')!.textContent).toBe('Graph')
  // The head is C1's and C10's: the views, the Project home's key and the expand icon; the map opens from a problem's card.
  expect([...el.querySelectorAll('.crew-head > *')].map((x) => x.className)).toEqual(['crew-seg', 'crew-home-key', 'crew-expand'])
  // The expand button opens the full view (C1 → C2, #868).
  const full: unknown[][] = []
  ;(bridge as unknown as { showCrew: (...a: unknown[]) => Promise<void> }).showCrew = async (...a: unknown[]) => void full.push(a)
  // Beside it, the Project home's key, from the key table.
  const { hint } = await import('../lib/keys.ts')
  const key = hint('project-view')!
  expect(el.querySelector('.crew-home-key')!.textContent).toBe(key)
  const expand = el.querySelector<HTMLButtonElement>('.crew-expand')!
  expect([expand.getAttribute('aria-label'), expand.title]).toEqual([`Open on the project home, ${key}`, 'Open on the project home'])
  await act(async () => expand.click())
  expect(full).toEqual([[null, 'graph']])
  await done()
})

test('with the keyboard in the drawer, ⌥1–4 switch its views and the home key opens the view on the home (H9)', async () => {
  const bridge = bridgeWith({ crew: true, events: [], last_seq: 0, stages: [], queue: [], warnings: [] })
  const full: unknown[][] = []
  ;(bridge as unknown as { showCrew: (...a: unknown[]) => Promise<void> }).showCrew = async (...a: unknown[]) => void full.push(a)
  const { el, done } = await mount(bridge)
  const { pressOf } = await import('../lib/keys.ts')
  // happy-dom reads AltGraph as any Alt, which off a Mac is typing; a browser holds it only for AltGr.
  const press = (k: string) => {
    const ev = new KeyboardEvent('keydown', { ...pressOf(k), bubbles: true, cancelable: true })
    Object.defineProperty(ev, 'getModifierState', { value: () => false })
    return act(async () => void document.activeElement!.dispatchEvent(ev))
  }
  el.querySelector<HTMLButtonElement>('.crew-seg button')!.focus()
  const on = () => el.querySelector('.crew-seg button.on')!.textContent
  await press('Alt+2')
  expect(on()).toBe('Lanes')
  await press('Alt+3')
  expect(on()).toBe('Stream')
  await press('Alt+1')
  expect(on()).toBe('Graph')
  await press('Mod+P')
  expect(full).toEqual([[null, 'graph']])
  await done()
})

test('Crew and router styles use signal tokens only, never a mate hue or a hex (QuietPalette)', async () => {
  const { readFileSync } = await import('node:fs')
  const css = readFileSync(new URL('../styles.css', import.meta.url), 'utf8')
  const rules = css.split('\n').filter((l) => /^\.(crew|router)-/.test(l))
  expect(rules.length).toBeGreaterThan(20)
  for (const r of rules) {
    expect(r).not.toContain('--tint-')
    expect(r).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
  }
})

// C10: the tab's states.

const stage = (name: string, role: string, mates: { mate_id: string; label: string; busy: boolean; run: string | null }[], to: { stage: string; when?: string }[]) => ({ stage: name, role, mates, queued: 0, to })
const idleMap = {
  crew: true,
  events: [],
  last_seq: 0,
  warnings: [],
  stages: [stage('triage', 'pm', [{ mate_id: 'c_1', label: '#1 lead', busy: false, run: null }], [{ stage: 'review' }]), stage('review', 'review', [{ mate_id: 'c_2', label: '#2 desktop-ui', busy: false, run: null }], [{ stage: 'end' }])],
  queue: [],
}

test('Crew off: Turn on Crew switches it on for the workspace, and the tab polls again', async () => {
  let crew = false
  const calls: string[] = []
  const bridge = {
    api: async (method: string, path: string, body?: unknown) => {
      calls.push(`${method} ${path}${body ? ` ${JSON.stringify(body)}` : ''}`)
      if (method === 'PUT') return ((crew = true), { workspace: { n: 1, crew: true } })
      return path.startsWith('/v1/crew/debug') ? { ...idleMap, crew } : { events: [], cursor: 0, more: false, messages: [] }
    },
    onEvent: () => () => {},
    showManage: async () => {},
  } as unknown as Bridge
  const { el, done } = await mount(bridge)
  const turnOn = [...el.querySelectorAll<HTMLButtonElement>('.crew-off button')].find((b) => b.textContent === 'Turn on Crew')!
  await act(async () => {
    turnOn.click()
    await new Promise((r) => setTimeout(r, 20))
  })
  expect(calls).toContain('PUT /v1/workspaces/1 {"crew":true}')
  expect(el.querySelector('.crew-off')).toBeNull()
  await done()
})

test('Crew off, then on in Settings: the tab hears it from the workspace list and polls again', async () => {
  let crew = false
  const bridge = {
    api: async (_m: string, path: string) => (path.startsWith('/v1/crew/debug') ? { ...idleMap, crew } : { events: [], cursor: 0, more: false, messages: [] }),
    onEvent: () => () => {},
  } as unknown as Bridge
  const { CrewTab } = await import('./Crew.tsx')
  const el = document.createElement('div')
  document.body.appendChild(el)
  const root = createRoot(el)
  const render = (on: boolean) => act(async () => (root.render(createElement(CrewTab, { bridge, state, workspace: 1, on })), await new Promise((r) => setTimeout(r, 10))))
  await render(false)
  expect(el.querySelector('.crew-off')).not.toBeNull()
  crew = true
  await render(true)
  expect(el.querySelector('.crew-off')).toBeNull()
  await act(async () => (root.unmount(), el.remove()))
})

test('No runs yet: the idle map, and a card that opens the Captain panel', async () => {
  stagesView()
  const bridge = bridgeWith(idleMap)
  let shown = 0
  ;(bridge as unknown as { showRouter(): void }).showRouter = () => void shown++
  const { el, done } = await mount(bridge)
  await tab(el, 'Graph')
  expect(el.querySelectorAll('.crew-node[role="button"]')).toHaveLength(2)
  expect(el.textContent).toContain('No runs yet')
  // The map stands a shade back over the card (C10).
  expect(el.querySelector('.crew-graph.side.idle')).not.toBeNull()
  const open = [...el.querySelectorAll<HTMLButtonElement>('.crew-card button')].find((b) => b.textContent === 'Open the Captain chat')!
  await act(async () => {
    open.click()
    await new Promise((r) => setTimeout(r, 10))
  })
  expect(shown).toBe(1)
  await done()
})

test("Can't reach ttyld: the last board stays, greyed, with its time and Retry", async () => {
  stagesView()
  let up = true
  let asked = 0
  const bridge = {
    api: async (_m: string, path: string) => {
      if (path.startsWith('/v1/crew/debug?workspace=1&tail=1')) {
        asked++
        if (!up) throw new Error('down')
      }
      return path.startsWith('/v1/crew/debug') ? idleMap : { events: [], cursor: 0, more: false, messages: [] }
    },
    onEvent: () => () => {},
  } as unknown as Bridge
  const { el, done } = await mount(bridge)
  await tab(el, 'Graph')
  expect(el.querySelector('.crew-graph.stale')).toBeNull()
  up = false
  const retry = async () => {
    const b = [...el.querySelectorAll<HTMLButtonElement>('.crew-down button')].find((x) => x.textContent === 'Retry')
    await act(async () => {
      b?.click()
      await new Promise((r) => setTimeout(r, 10))
    })
  }
  // Leave and come back to Graph: the hook re-reads at once and fails.
  await tab(el, 'Stream')
  await tab(el, 'Graph')
  expect(el.querySelector('.crew-down')!.textContent).toContain('Showing the crew as of')
  expect(el.querySelector('.crew-down')!.textContent).toContain('Trying again every 3 seconds.')
  expect(el.querySelector('.crew-graph.stale')).not.toBeNull()
  expect(el.querySelectorAll('.crew-node[role="button"]')).toHaveLength(2)
  const before = asked
  await retry()
  expect(asked).toBe(before + 1)
  up = true
  await retry()
  expect(el.querySelector('.crew-down')).toBeNull()
  expect(el.querySelector('.crew-graph.stale')).toBeNull()
  await done()
})

test('Map problems: listed on top, the stage and the edge at fault marked', async () => {
  stagesView()
  const debug = {
    ...idleMap,
    stages: [...idleMap.stages, stage('qa', 'reviewer', [], [{ stage: 'end' }])],
    warnings: ['triage → review: `ci_pass` isn’t a guard', 'gates not enforced in Crew 1'],
  }
  const { el, done } = await mount(bridgeWith(debug))
  await tab(el, 'Graph')
  expect(el.querySelector('.crew-problems b')!.textContent).toBe('The crew map has 3 problems')
  expect([...el.querySelectorAll('.crew-problems li')].map((li) => li.textContent)).toEqual([
    'qa: no mate has the role reviewer.',
    'triage → review: ci_pass isn’t a guard',
    'gates not enforced in Crew 1',
  ])
  expect([...el.querySelectorAll('.crew-node.fault')].map((n) => n.getAttribute('aria-label'))).toEqual(['qa: no mate has the role reviewer.'])
  expect(el.querySelector('.crew-problems li code')!.textContent).toBe('reviewer')
  expect(el.querySelector('.crew-problems p')!.textContent).toBe('Runs keep moving on the last map that worked.')
  // The edge at fault ends in a red arrow.
  const fault = el.querySelectorAll('.crew-edge.fault')
  expect(fault).toHaveLength(1)
  expect(fault[0]!.getAttribute('marker-end')).toBe('url(#crew-ar-side-fault)')
  await done()
})

test('Stream draws a line per mate, each event a dot on its line, and a handoff an arrow to the mate that took it', async () => {
  const { Stream } = await import('./Crew.tsx')
  const mates = new Map([
    ['c_1', { id: 'c_1', number: 1, name: 'lead', slot: 1, status: 'waiting' }],
    ['c_2', { id: 'c_2', number: 2, name: 'desktop-ui', slot: 2, status: 'running' }],
  ])
  const at = Date.now()
  const ev = (seq: number, mate_id: string | null, kind: string, detail: string) => ({ seq, at: at - (9 - seq) * 1000, kind, mate_id, run: 'r_1', detail })
  const events = [ev(1, 'c_1', 'claim', 'took stage implement, epoch 1'), ev(2, 'c_1', 'handoff', 'to stage review, queued: Share'), ev(3, 'c_2', 'claim', 'took stage review, epoch 1'), ev(4, 'c_2', 'ask', 'May I push?')]
  const el = document.createElement('div')
  document.body.appendChild(el)
  const root = createRoot(el)
  await act(async () => root.render(createElement(Stream, { events, who: (id: string) => mates.get(id)?.name ?? id, roster: ['c_1', 'c_2'], mateOf: (id: string) => mates.get(id) as never, tag: (r: string) => (r === 'r_1' ? 'LIN-1' : r) })))
  // Two lines, 14px apart; the working mate's flows.
  expect([...el.querySelectorAll('.crew-stream-lines line:not(.flow)')].map((l) => l.getAttribute('x1'))).toEqual(['8', '22'])
  expect([...el.querySelectorAll('.crew-stream-lines line.flow')].map((l) => l.getAttribute('x1'))).toEqual(['22'])
  const row = (text: string) => [...el.querySelectorAll('.crew-ev')].find((r) => r.textContent!.includes(text))!
  // Each dot sits on its mate's line; the ask is ringed.
  expect(row('May I push?').querySelector('.dot')!.getAttribute('cx')).toBe('22')
  expect(row('May I push?').querySelector('.ring')).not.toBeNull()
  expect(row('May I push?').getAttribute('data-tone')).toBe('ask')
  // lead handed the run on to review, and desktop-ui took it there: an arrow from lead's line to desktop-ui's.
  const handoff = row('to stage review')
  expect(handoff.getAttribute('data-tone')).toBe('handoff')
  expect(handoff.querySelector('.wire')!.getAttribute('d')).toBe('M8 15L22 15')
  expect(handoff.querySelector('.head')!.getAttribute('d')).toBe('M18 12L22 15L18 18')
  expect(handoff.querySelector('.flow')).not.toBeNull()
  // Runs read as their tags.
  expect(handoff.querySelector('.crew-run-tag')!.textContent).toBe('LIN-1')
  await act(async () => (root.unmount(), el.remove()))
})

// C5: the Feed for one mate.

const item = (seq: number, score: number, detail: string, reason: string, more: Record<string, unknown> = {}) => ({ seq, at: Date.now(), kind: 'reply', mate_id: 'c_1', run: 'LIN-42', detail, score, reason, delivered: false, ...more })
const feedOf = (mate: string, run?: string) => ({
  workspace: 1,
  mate_id: mate,
  run,
  urgent_from: 0.9,
  digest_from: 0.6,
  urgent: [item(9, 0.94, 'is editing `Bar.tsx` on #612 too', 'a file clash with your lane on LIN-42', { delivered: true })],
  digest: { of: 5, used: 1, items: [item(7, 0.71, 'CI on main is red', 'touches files your lanes edit', { kind: 'ci', mate_id: null, run: null, folded: 3 })] },
  held: {
    total: 32,
    by_reason: [
      { code: 'filtered', count: 29, label: 'dropped by the free filter: not your run, stage or files' },
      { code: 'low', count: 3, label: 'scored under 0.6, such as qa merged #611 (0.31)' },
      { code: 'slots', count: 0, label: "over the digest's 5 slots" },
    ],
    items: [] as unknown[],
  },
})

test("Feed shows the box mate's urgent, digest and held, and reads held items on ask", async () => {
  const paths: string[] = []
  let push: ((ev: unknown) => void) | null = null
  const bridge = {
    api: async (_m: string, path: string) => {
      paths.push(path)
      if (path.startsWith('/v1/crew/debug')) return { crew: true, events: [{ seq: 1, at: Date.now(), kind: 'claim', mate_id: 'c_2', run: 'LIN-42', detail: 'claimed' }], last_seq: 1, stages: [], queue: [], warnings: [] }
      if (path.startsWith('/v1/crew/feed')) {
        const f = feedOf('c_2')
        if (path.includes('held=')) f.held.items = [{ ...item(3, 0.31, 'qa merged #611', 'scored under 0.6'), held: 'low' }]
        return f
      }
      return { events: [], cursor: 1, more: false }
    },
    onEvent: (cb: (ev: unknown) => void) => ((push = cb), () => {}),
  } as unknown as Bridge
  const { CrewTab } = await import('./Crew.tsx')
  const el = document.createElement('div')
  document.body.appendChild(el)
  const root = createRoot(el)
  await act(async () => root.render(createElement(CrewTab, { bridge, state, workspace: 1, mate: 'c_2' })))
  await act(async () => {
    await new Promise((r) => setTimeout(r, 10))
  })
  await tab(el, 'Feed')
  expect(paths).toContain('/v1/crew/feed?workspace=1&mate=c_2')
  // The picker is a chip: the mate's tile, its name, and how many lanes it has.
  const picker = el.querySelector<HTMLButtonElement>('.crew-chip-btn[aria-label="Whose feed"]')!
  expect(picker.querySelector('.mate-tile')).not.toBeNull()
  expect(picker.textContent).toBe('desktop-ui1 lane')
  const parts = [...el.querySelectorAll('.crew-feed-part')]
  expect(parts[0]!.querySelector('h4')!.textContent).toBe('Urgent · now0.9 and up')
  expect(parts[0]!.querySelector('.crew-score')!.textContent).toBe('0.94')
  expect(parts[0]!.querySelector('.crew-feed-item.sent code')!.textContent).toBe('Bar.tsx')
  // The mate reads by its bare name, a reply as said, and the run by its tag after the line.
  expect(parts[0]!.querySelector('.crew-feed-text > span')!.textContent).toBe('lead: is editing Bar.tsx on #612 too LIN-42')
  expect(parts[0]!.querySelector('.crew-feed-text .crew-run-tag')!.textContent).toBe('LIN-42')
  expect(parts[1]!.querySelector('.crew-feed-text > span')!.textContent).toBe('CI on main is red (+3 folded)')
  expect(parts[0]!.textContent).toContain('why: a file clash with your lane on LIN-42')
  expect(parts[1]!.querySelector('h4')!.textContent).toContain('1 of 5 slots')
  expect(parts[1]!.textContent).toContain('(+3 folded)')
  // Counts at zero stay out; the mate tool line names the mate.
  expect([...el.querySelectorAll('.crew-held li')].map((li) => li.textContent)).toEqual(['29 dropped by the free filter: not your run, stage or files', '3 scored under 0.6, such as qa merged #611 (0.31)'])
  expect(el.querySelector('.crew-held code')!.textContent).toBe('feed desktop-ui --why')
  // Lane pills: the mate's claimed runs.
  expect([...el.querySelectorAll('.crew-pills button')].map((b) => b.textContent)).toEqual(['All lanes', 'LIN-42'])
  const show = [...el.querySelectorAll<HTMLButtonElement>('.crew-held button')].find((b) => b.textContent === 'Show what was held')!
  await act(async () => {
    show.click()
    await new Promise((r) => setTimeout(r, 10))
  })
  expect(paths).toContain('/v1/crew/feed?workspace=1&mate=c_2&held=50')
  expect(el.querySelector('.crew-held .crew-tag.low')!.textContent).toBe('low score')
  // A stream update for another mate changes nothing; for this one (held hidden) it replaces the feed.
  await act(async () => {
    show.click()
    await new Promise((r) => setTimeout(r, 10))
  })
  const n = paths.length
  await act(async () => push!({ type: 'crew_feed', feed: { ...feedOf('c_1'), urgent: [] } }))
  expect(el.querySelectorAll('.crew-feed-part')[0]!.querySelectorAll('.crew-feed-item')).toHaveLength(1)
  await act(async () => push!({ type: 'crew_feed', feed: { ...feedOf('c_2'), urgent: [] } }))
  expect(el.querySelector('.crew-feed-part')!.textContent).toContain('Nothing urgent.')
  expect(paths.length).toBe(n)
  await act(async () => (root.unmount(), el.remove()))
})

test('Hold and Release post to the stage, and the card follows the board; At limit shows on Lanes', async () => {
  stagesView()
  const posts: { path: string; body: unknown }[] = []
  let held = false
  const board = () => ({
    crew: true,
    events: [],
    last_seq: 0,
    max_running: 1,
    leases: [{ stage: 'build', run: 'LIN-1', run_tag: 'LIN-1', mate_id: 'c_2', epoch: 1, lease_until: Date.now() + 60_000 }],
    stages: [{ stage: 'build', role: 'eng', mates: [{ mate_id: 'c_2', label: 'desktop-ui', busy: true, run: 'LIN-1' }], queued: 0, ...(held ? { held: true, held_at: 1, held_by: 'owner' } : {}) }],
    queue: [],
    warnings: [],
  })
  const bridge = {
    api: async (method: string, path: string, body?: unknown) => {
      if (method === 'POST') {
        posts.push({ path, body })
        held = (body as { held: boolean }).held
        return {}
      }
      return path.startsWith('/v1/crew/debug') ? board() : { events: [], cursor: 0, more: false }
    },
    onEvent: () => () => {},
  } as unknown as Bridge
  const { el, done } = await mount(bridge)
  await tab(el, 'Graph')
  const click = async (sel: string) =>
    act(async () => {
      el.querySelector<HTMLElement>(sel)!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      await new Promise((r) => setTimeout(r, 20))
    })
  await click('.crew-node[role="button"]')
  const btn = () => [...el.querySelectorAll<HTMLButtonElement>('.crew-stage-head .btn')][0]
  expect(btn().textContent).toBe('Hold')
  await act(async () => {
    btn().click()
    await new Promise((r) => setTimeout(r, 30))
  })
  expect(posts).toEqual([{ path: '/v1/crew/stages/build/hold?workspace=1', body: { held: true } }])
  expect(btn().textContent).toBe('Release')
  expect(el.querySelector('.crew-stage-head .crew-chip-limit')?.textContent).toBe('Held')
  await act(async () => {
    btn().click()
    await new Promise((r) => setTimeout(r, 30))
  })
  expect(posts[1]!.body).toEqual({ held: false })
  expect(btn().textContent).toBe('Hold')
  await tab(el, 'Lanes')
  expect(el.querySelector('.ln-top .ln-limit')?.textContent).toBe('At limit')
  await done()
})

test('A failed hold shows on its own stage only, and a deferred board read keeps the button off until it lands', async () => {
  stagesView()
  let held = false
  let failing = true
  const gates: (() => void)[] = []
  let deferNext = false
  const stages = () =>
    ['triage', 'build'].map((s) => ({ stage: s, role: s === 'triage' ? 'pm' : 'eng', mates: [], queued: 0, ...(s === 'build' && held ? { held: true } : {}) }))
  const bridge = {
    api: async (method: string, path: string, body?: unknown) => {
      if (method === 'POST') {
        if (failing) throw new Error('no')
        held = (body as { held: boolean }).held
        return {}
      }
      if (!path.startsWith('/v1/crew/debug')) return { events: [], cursor: 0, more: false }
      const snap = { crew: true, events: [], last_seq: 0, stages: stages(), queue: [], warnings: [] }
      if (!deferNext) return snap
      return new Promise((r) => gates.push(() => r(snap)))
    },
    onEvent: () => () => {},
  } as unknown as Bridge
  const { el, done } = await mount(bridge)
  await tab(el, 'Graph')
  const open = async (n: number) =>
    act(async () => {
      el.querySelectorAll<HTMLElement>('.crew-node[role="button"]')[n]!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      await new Promise((r) => setTimeout(r, 20))
    })
  const btn = () => el.querySelector<HTMLButtonElement>('.crew-stage-head .btn')!
  const press = async () =>
    act(async () => {
      btn().click()
      await new Promise((r) => setTimeout(r, 30))
    })
  // Fail on triage, open build: no alert there; back on triage it is still shown.
  await open(0)
  await press()
  expect(el.querySelector('[role="alert"]')).not.toBeNull()
  await open(1)
  expect(el.querySelector('[role="alert"]')).toBeNull()
  // Hold build while a board read is held open: the button stays off, the read is redone after the write.
  failing = false
  deferNext = true
  await act(async () => {
    btn().click()
    await new Promise((r) => setTimeout(r, 30))
  })
  expect(btn().disabled).toBe(true)
  // Release whatever reads are pending, one at a time, until the card shows the hold.
  for (let i = 0; i < 6 && btn().textContent !== 'Release'; i++) {
    await act(async () => {
      gates.splice(0).forEach((g) => g())
      await new Promise((r) => setTimeout(r, 20))
    })
  }
  expect(btn().textContent).toBe('Release')
  expect(btn().disabled).toBe(false)
  await done()
})

function holdBridge() {
  const s = { held: false, readFails: false, defer: false, gates: [] as (() => void)[], listeners: [] as ((e: unknown) => void)[], posts: 0 }
  const bridge = {
    api: async (method: string, path: string, body?: unknown) => {
      if (method === 'POST') {
        s.posts++
        s.held = (body as { held: boolean }).held
        return {}
      }
      if (!path.startsWith('/v1/crew/debug')) return { events: [], cursor: 0, more: false }
      if (s.readFails) throw new Error('down')
      // The snapshot is taken when the read starts, as ttyld would answer it.
      const snap = { crew: true, events: [], last_seq: 0, stages: [{ stage: 'build', role: 'eng', mates: [], queued: 0, ...(s.held ? { held: true } : {}) }], queue: [], warnings: [] }
      return s.defer ? new Promise((r) => s.gates.push(() => r(snap))) : snap
    },
    onEvent: (cb: (e: unknown) => void) => (s.listeners.push(cb), () => {}),
  } as unknown as Bridge
  return { s, bridge }
}

async function openBuild(el: HTMLElement) {
  await act(async () => {
    el.querySelector<HTMLElement>('.crew-node[role="button"]')!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await new Promise((r) => setTimeout(r, 20))
  })
  const btn = () => el.querySelector<HTMLButtonElement>('.crew-stage-head .btn')!
  const wait = (ms: number) => act(async () => void (await new Promise((r) => setTimeout(r, ms))))
  return { btn, wait }
}

test('A hold written while an older board read is in flight ends on the new state, not the old snapshot', async () => {
  stagesView()
  const { s, bridge } = holdBridge()
  const { el, done } = await mount(bridge)
  await tab(el, 'Graph')
  const { btn, wait } = await openBuild(el)
  expect(btn().textContent).toBe('Hold')
  // A handoff nudges a read; hold it open with its pre-write snapshot (held: false).
  s.defer = true
  await act(async () => s.listeners.forEach((l) => l({ type: 'handoff' })))
  await wait(300)
  expect(s.gates).toHaveLength(1)
  s.defer = false
  await act(async () => {
    btn().click()
    await new Promise((r) => setTimeout(r, 30))
  })
  expect(s.posts).toBe(1)
  expect(btn().disabled).toBe(true)
  // The old read lands after the write; a second read, taken after it, follows.
  await act(async () => {
    s.gates.splice(0).forEach((g) => g())
    await new Promise((r) => setTimeout(r, 30))
  })
  expect(btn().textContent).toBe('Release')
  expect(btn().disabled).toBe(false)
  await done()
})

test('The action stays off while the board is stale: write ok, read fails, retry lands', async () => {
  stagesView()
  const { s, bridge } = holdBridge()
  const { el, done } = await mount(bridge)
  await tab(el, 'Graph')
  const { btn, wait } = await openBuild(el)
  s.readFails = true
  await act(async () => {
    btn().click()
    await new Promise((r) => setTimeout(r, 30))
  })
  expect(s.posts).toBe(1)
  // The write landed but the board can't be read: the card is greyed and offers nothing to click.
  expect(el.querySelector('.crew-graph.stale')).not.toBeNull()
  expect(btn().disabled).toBe(true)
  s.readFails = false
  const retry = [...el.querySelectorAll<HTMLButtonElement>('button')].find((b) => /retry/i.test(b.textContent ?? ''))
  if (retry) await act(async () => void (retry.click(), await new Promise((r) => setTimeout(r, 30))))
  else await wait(3500)
  expect(btn().textContent).toBe('Release')
  expect(btn().disabled).toBe(false)
  await done()
})
