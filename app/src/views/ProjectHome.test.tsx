import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, beforeAll, beforeEach, expect, test } from 'bun:test'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import type { Bridge } from '../lib/bridge.ts'
import type { HomeTab } from '../lib/home.ts'
import { setPlatformForTests } from '../lib/keys.ts'
import { useLaneView } from '../lib/crew.ts'
import { setAgents } from '../lib/agents.ts'
import { DEMO_AGENTS } from '../lib/demo-agents.ts'
import type { DaemonState } from '../lib/store.ts'
import type { WorkspaceView } from '../lib/types.ts'
import { RouterPanel } from '../components/RouterChat.tsx'
import type { LiveTalk } from '../lib/types.ts'
import { ProjectHome } from './ProjectHome.tsx'
import { forgetDrafts } from './InlineComposer.tsx'

// The Project home (H0): the header with the Captain line that ⌘K pulls
// inline (H3), seven tabs that ⌥1–7 and ⌃Tab reach, Esc back to the boxes, and
// a resting home that keeps no keys.

let animate: Element['animate']
beforeAll(() => {
  GlobalRegistrator.register({ url: 'http://localhost:5173/' })
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  setPlatformForTests('mac')
  animate = Element.prototype.animate
  Element.prototype.animate = (() => ({
    cancel() {}, addEventListener() {}, removeEventListener() {}, effect: null, finished: Promise.resolve(),
  })) as unknown as Element['animate']
})
afterAll(() => {
  Element.prototype.animate = animate
  GlobalRegistrator.unregister()
})

const state = {
  mates: [
    { id: 'pm', number: 1, name: 'pm', workspace: 1, model: 'opus', status: 'waiting', last_reply: 'Shipped.' },
    { id: 'eng', number: 2, name: 'eng', workspace: 1, model: 'codex', status: 'working', last_reply: 'On it.' },
    { id: 'other', number: 1, name: 'site', workspace: 2, model: 'opus', status: 'waiting' },
  ],
  helpers: [],
  approvals: [],
} as unknown as DaemonState
const ws = { n: 1, name: 'ttyl', dir: '~/ttyl', dirs: ['~/ttyl'], branch: 'main', worktrees: true, crew: true, repos: [], context: '', env_keys: [], mates: ['pm', 'eng'] } as WorkspaceView

const line = (id: string, role: string, text: string) => ({ id, role, text, tasks: [], created_at: 1 })

async function mount(tab: HomeTab, opts: { resting?: boolean; crew?: boolean; run?: string; panel?: boolean; wait?: Promise<void>; extra?: Record<string, unknown>[] } = {}) {
  const calls: string[] = []
  const subs = new Set<(ev: unknown) => void>()
  let turn: string | undefined
  const chat = [line('l1', 'owner', 'earlier'), line('l2', 'router', 'An earlier answer.'), ...(opts.extra ?? [])] as Record<string, unknown>[]
  const bridge = {
    api: async (m: string, path: string, body?: { text?: string; client_turn?: string }) => {
      if (m === 'POST') calls.push(`POST ${path} ${body?.text}`)
      if (path.startsWith('/v1/crew/debug')) return { crew: true, events: [], last_seq: 0, warnings: [], stages: [], queue: [], leases: [{ stage: 'review', run: 'r_48', run_tag: 'LIN-48', mate_id: 'eng' }] }
      if (path === '/v1/router') return { pick: null, auto: { agent: 'claude', model: 'haiku' }, answer_ms: {}, ask: true }
      if (path.endsWith('/router/chat')) {
        if (m === 'POST') {
          turn = body?.client_turn
          await opts.wait
          const owner = { ...line('new-owner', 'owner', body!.text!), created_at: Date.now() }
          const reply = { ...line('new-reply', 'router', 'Two runs wait on review.'), created_at: owner.created_at + 1 }
          chat.push(owner, reply)
          return { workspace: 1, messages: [...chat], reply_id: reply.id }
        }
        return { workspace: 1, messages: [...chat] }
      }
      return {}
    },
    palette: (open?: boolean) => void calls.push(`palette ${open}`),
    showCrew: async (run: string | null, to?: HomeTab) => void calls.push(`home ${run} ${to}`),
    hideCrew: async () => void calls.push('hide'),
    focusBar: async () => void calls.push('bar'),
    showRouter: () => void calls.push('captain'),
    showProject: async () => void calls.push('project'),
    openBox: async (id: string) => void calls.push(`open ${id}`),
    setTarget: () => {},
    onEvent: (cb: (ev: unknown) => void) => (subs.add(cb), () => void subs.delete(cb)),
    onConnection: () => () => {},
  } as unknown as Bridge
  const el = document.createElement('div')
  document.body.append(el)
  const root = createRoot(el)
  const render = async (run: string | null) => {
    await act(async () => root.render([
      createElement(ProjectHome, { key: 'home', bridge, state, workspace: 1, ws: { ...ws, crew: opts.crew ?? true }, name: 'ttyl', tab, run, resting: opts.resting }),
      opts.panel && createElement(RouterPanel, { key: 'panel', bridge, workspace: 1 }),
    ]))
    await act(async () => void (await new Promise((r) => setTimeout(r, 40))))
  }
  await render(opts.run ?? null)
  return { el, calls, render, turn: () => turn, emit: (ev: unknown) => act(async () => subs.forEach((cb) => cb(ev))), done: () => act(() => (root.unmount(), el.remove())) }
}

const key = (target: EventTarget, init: KeyboardEventInit) => act(async () => void target.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })))

// Model names come from the agent list, which other files also set: start each test from the demo's.
beforeEach(() => {
  forgetDrafts()
  setAgents(DEMO_AGENTS)
})

test('the header: the name, the Captain and this project’s mates, where it runs, and the seven tabs', async () => {
  const { el, done } = await mount('threads')
  expect(el.querySelector('h1')!.textContent).toBe('ttyl')
  expect([...el.querySelectorAll('.home-face')].map((f) => f.getAttribute('title'))).toEqual(['Captain', 'pm', 'eng'])
  expect([...el.querySelectorAll('.home-meta > span')].map((s) => s.textContent)).toEqual(['This Mac', 'main', 'Worktrees', 'Crew on'])
  expect(el.querySelector('.home-meta > span')!.getAttribute('title')).toBe('~/ttyl')
  expect([...el.querySelectorAll('.home-tabs [role=tab]')].map((b) => b.firstChild!.textContent)).toEqual(['Activity', 'Threads', 'Graph', 'Lanes', 'Board', 'Map', 'Prototypes'])
  // Only the open tab names its key (H1–H8).
  expect(el.querySelector('[aria-selected=true]')!.textContent).toBe('Threads⌥2')
  expect(el.querySelectorAll('.home-tab-key')).toHaveLength(1)
  expect(el.querySelector('.threads')).not.toBeNull()
  done()
})

test('⌥3 and ⌃Tab move between tabs; Esc goes back to the boxes', async () => {
  const { el, calls, done } = await mount('threads')
  const home = el.querySelector('.project-home')!
  await key(home, { key: '3', code: 'Digit3', altKey: true })
  await key(window, { key: 'Tab', code: 'Tab', ctrlKey: true })
  await key(window, { key: 'Tab', code: 'Tab', ctrlKey: true, shiftKey: true })
  await key(window, { key: 'Escape', code: 'Escape' })
  expect(calls).toEqual(['home null graph', 'home null graph', 'home null activity', 'hide', 'bar'])
  done()
})

test('a run’s detail (C6): the crumb takes the Graph switch’s place, and Esc closes the run before the home', async () => {
  const { el, calls, render, done } = await mount('graph', { run: 'r_48' })
  expect(el.querySelector('.home-graph-mode')).toBeNull()
  expect(el.querySelector('.home-run-crumb')!.textContent).toBe('Graph › LIN-48 · esc back')
  await key(window, { key: 'Escape', code: 'Escape' })
  expect(calls).toEqual(['home null undefined'])
  // The run is closed: the switch is back, and the next Esc leaves the home.
  await render(null)
  expect(el.querySelector('.home-run-crumb')).toBeNull()
  expect(el.querySelector('.home-graph-mode')).not.toBeNull()
  await key(window, { key: 'Escape', code: 'Escape' })
  expect(calls).toEqual(['home null undefined', 'hide', 'bar'])
  done()
})

test('a run off the board is named by its id; a resting home still goes back from it on Esc', async () => {
  const { el, calls, done } = await mount('graph', { run: 'r_9', resting: true })
  expect(el.querySelector('.home-run-crumb')!.textContent).toBe('Graph › r_9 · esc back')
  await key(window, { key: 'Escape', code: 'Escape' })
  expect(calls).toEqual(['home null undefined'])
  done()
})

test('a resting home leaves Esc to the bar', async () => {
  const { calls, done } = await mount('graph', { resting: true })
  await key(window, { key: 'Escape', code: 'Escape' })
  expect(calls).toEqual([])
  done()
})

const mod = { key: 'k', code: 'KeyK', metaKey: true }
const captainLine = (el: HTMLElement) => el.querySelector<HTMLTextAreaElement>('.home-ask textarea')!
// happy-dom doesn't raise React's onChange for a textarea, so call the handler React put on it.
async function typeIn(field: HTMLTextAreaElement, value: string) {
  const props = Object.entries(field).find(([k]) => k.startsWith('__reactProps$'))![1] as { onChange(e: unknown): void }
  await act(async () => props.onChange({ target: { value }, currentTarget: field }))
}

test('⌘K in the home pulls the Captain inline above the tabs, with the caret in its line, not the palette', async () => {
  const { el, calls, done } = await mount('graph', { resting: true })
  expect(el.querySelector('.home-captain')).toBeNull()
  await key(document.body, mod)
  const card = el.querySelector('.home-captain')!
  expect(card.nextElementSibling!.className).toBe('home-tabs')
  expect(document.activeElement).toBe(captainLine(el))
  expect(captainLine(el).placeholder).toBe('Ask the Captain about ttyl, or give the crew work')
  // What it said last shows until you ask again.
  expect(card.querySelector('.home-captain-text')!.textContent).toBe('An earlier answer.')
  expect(calls.filter((c) => c.startsWith('palette'))).toEqual([])
  done()
})

test('the Captain answers in the home and its panel stays closed until you open it', async () => {
  const { el, calls, done } = await mount('threads')
  await key(document.body, mod)
  await typeIn(captainLine(el), 'who is blocked on review?')
  await key(captainLine(el), { key: 'Enter', code: 'Enter' })
  await act(async () => void (await new Promise((r) => setTimeout(r, 40))))
  expect(calls).toEqual(['POST /v1/workspaces/1/router/chat who is blocked on review?'])
  expect(el.querySelector('.home-captain-text')!.textContent).toBe('Two runs wait on review.')
  expect(captainLine(el).value).toBe('')
  await act(async () => [...el.querySelectorAll<HTMLButtonElement>('.home-captain button')].find((b) => b.textContent?.startsWith('Open the Captain panel'))!.click())
  expect(calls.at(-1)).toBe('captain')
  done()
})

test('a Project send shows one live turn in both views and only its own consult replaces Thinking', async () => {
  const wait = Promise.withResolvers<void>()
  const { el, calls, turn, emit, done } = await mount('threads', { panel: true, wait: wait.promise })
  await key(document.body, mod)
  await typeIn(captainLine(el), 'what is waiting?')
  await key(captainLine(el), { key: 'Enter', code: 'Enter' })
  const home = el.querySelector('.home-captain')!
  const panel = el.querySelector('.router-panel')!
  const status = (view: Element) => view.querySelector('[data-slot=ai-status]')
  expect(home.querySelector('.home-captain-owner')?.textContent).toBe('what is waiting?')
  expect([...panel.querySelectorAll('.router-line.owner .router-text')].at(-1)?.textContent).toBe('what is waiting?')
  for (const view of [home, panel]) {
    expect(status(view)?.getAttribute('data-state')).toBe('thinking')
    expect(view.querySelectorAll('[data-active=true]')).toHaveLength(1)
    expect(status(view)?.querySelector('[data-slot=ai-status-timer]')?.textContent).toBe('0s')
  }

  const other: LiveTalk = { id: 'lt_other', kind: 'consult', workspace: 1, from_id: 'router', from_label: 'Router', to_id: 'eng', to_label: '#2 eng', summary: 'another question', started_at: Date.now(), client_turn: 'other' }
  await emit({ type: 'talking', talk: other })
  expect(panel.querySelector('.router-asking')?.textContent).toContain('another question')
  expect(status(panel)?.getAttribute('data-state')).toBe('thinking')
  await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 1100))))
  const own = { ...other, id: 'lt_own', to_id: 'pm', to_label: '#1 pm', client_turn: turn(), summary: 'what is waiting?' }
  await emit({ type: 'talking', talk: own })
  for (const view of [home, panel]) {
    expect(view.querySelectorAll('[data-active=true]')).toHaveLength(1)
    expect(status(view)?.getAttribute('data-state')).toBe('consulting')
    expect(status(view)?.textContent).toContain('Asking pm')
    expect(status(view)?.querySelector('[data-slot=ai-status-timer]')?.textContent).toMatch(/^[1-9]\d*s$/)
  }
  expect(panel.querySelectorAll('.router-asking')).toHaveLength(1)
  await key(captainLine(el), { key: 'Escape', code: 'Escape' })
  expect(calls.at(-1)).toContain('/router/consults/lt_own/cancel')
  await emit({ type: 'talking', talk: { ...own, ended_at: Date.now(), ok: false } })
  expect(status(home)?.getAttribute('data-state')).toBe('thinking')
  expect(status(panel)?.getAttribute('data-state')).toBe('thinking')
  await emit({ type: 'router_chat', workspace: 1, message: { ...line('run-note', 'router', 'Another run finished.'), kind: 'status', run: 'r_other', state: 'done' } })
  await act(async () => wait.resolve())
  for (const view of [home, panel]) {
    expect(view.textContent).toContain('Two runs wait on review.')
    expect(view.querySelector('[data-active=true]')).toBeNull()
    expect(status(view)?.textContent).toMatch(/Worked for \d+s/)
  }
  expect(panel.querySelector('.router-note')?.textContent).toContain('Another run finished.')
  expect(panel.querySelector('.router-asking')?.textContent).toContain('another question')
  await done()
})

test('a failed Project send clears the live status and restores the draft', async () => {
  const wait = Promise.withResolvers<void>()
  const { el, done } = await mount('threads', { wait: wait.promise })
  await key(document.body, mod)
  await typeIn(captainLine(el), 'try this')
  await key(captainLine(el), { key: 'Enter', code: 'Enter' })
  expect(el.querySelector('[data-state=thinking]')).not.toBeNull()
  await act(async () => wait.reject(new Error('Captain unavailable')))
  expect(el.querySelector('.home-captain-error')?.textContent).toBe('Captain unavailable')
  expect(el.querySelector('[data-slot=ai-status]')).toBeNull()
  expect(captainLine(el).value).toBe('try this')
  await done()
})

test('the Captain line’s row: who it talks to and whether it asks, the model it runs, and send', async () => {
  const { el, calls, done } = await mount('threads')
  const foot = el.querySelector('.home-ask-foot')!
  expect(foot.querySelector('.home-ask-who')!.textContent).toBe('Captain· Ask first')
  expect(foot.querySelector('.mp-chip')!.textContent).toBe('Haiku 5.5 Auto')
  expect(el.querySelector('.home-ask-key')!.textContent).toBe('⌘K')
  // The chips open the model picker until steering sets them in place.
  await act(async () => foot.querySelector<HTMLButtonElement>('.home-ask-who')!.click())
  expect(foot.querySelector('.mp-panel')).not.toBeNull()
  const send = foot.querySelector<HTMLButtonElement>('.home-ask-send')!
  expect(send.disabled).toBe(true)
  await typeIn(captainLine(el), 'who is blocked on review?')
  expect(send.disabled).toBe(false)
  await act(async () => send.click())
  await act(async () => void (await new Promise((r) => setTimeout(r, 40))))
  expect(calls).toEqual(['POST /v1/workspaces/1/router/chat who is blocked on review?'])
  expect(captainLine(el).value).toBe('')
  done()
})

test('⌘K again from the Captain’s line is the palette; Esc puts the Captain away and keeps the home', async () => {
  const { el, calls, done } = await mount('threads')
  await key(document.body, mod)
  await key(captainLine(el), mod)
  expect(calls).toEqual(['palette true'])
  await key(captainLine(el), { key: 'Escape', code: 'Escape' })
  expect(el.querySelector('.home-captain')).toBeNull()
  // The home is still up: Esc in the line was the Captain's, not the home's.
  expect(calls).toEqual(['palette true'])
  expect(document.activeElement).toBe(el.querySelector('.project-home'))
  done()
})

test('with Crew off there is no Captain line, and ⌘K stays the palette', async () => {
  const { el, done } = await mount('threads', { crew: false })
  const e = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...mod })
  await act(async () => void document.body.dispatchEvent(e))
  expect([!!el.querySelector('.home-ask'), e.defaultPrevented]).toEqual([false, false])
  done()
})

test('the Threads tab shows this project’s threads, not a placeholder', async () => {
  const { el, done } = await mount('threads')
  expect(el.querySelector('.threads')).not.toBeNull()
  done()
})

test('the Board’s views switch from the right of the tab row, open on Channels and keep the pick', async () => {
  localStorage.removeItem('ttyl.home.board')
  try {
    const { el, done } = await mount('board')
    const seg = () => [...el.querySelectorAll<HTMLElement>('.home-tabs .home-board-seg button')]
    expect(seg().map((b) => [b.textContent, b.getAttribute('aria-pressed')])).toEqual([
      ['Channels', 'true'],
      ['Tasks', 'false'],
      ['Talk', 'false'],
      ['For You', 'false'],
    ])
    await act(async () => seg()[1]!.click())
    expect(el.querySelector('.home-board-cols')).not.toBeNull()
    expect(localStorage.getItem('ttyl.home.board')).toBe('tasks')
    await done()
    // Crew off: no switch, the board offers to turn Crew on.
    const off = await mount('board', { crew: false })
    expect(off.el.querySelector('.home-board-seg')).toBeNull()
    await off.done()
  } finally {
    localStorage.removeItem('ttyl.home.board')
  }
})

test('the Lanes tab says its window and runs right of the tabs, and follows the pick in the lanes', async () => {
  const { el, done } = await mount('lanes')
  expect(el.querySelector('.home-tabs .home-graph-mode')!.textContent).toBe('Last 2 h · all runs')
  expect(el.querySelector('.ln')).not.toBeNull()
  // A window picked in the lanes (one shared pick) shows in the tabs row too.
  let set: ((next: { win?: number }) => void) | undefined
  const Probe = () => ((set = useLaneView()[1]), null)
  const root = createRoot(document.createElement('div'))
  await act(async () => root.render(createElement(Probe)))
  await act(async () => set!({ win: 30 }))
  expect(el.querySelector('.home-tabs .home-graph-mode')!.textContent).toBe('Last 30 min · all runs')
  await act(async () => set!({ win: 120 }))
  await act(async () => root.unmount())
  done()
})

test('? opens the keys sheet, its caps from the key table; Esc closes it and keeps the home', async () => {
  const { el, calls, done } = await mount('threads')
  await key(el.querySelector('.project-home')!, { key: '?', code: 'Slash', shiftKey: true })
  const sheet = el.querySelector('.keys-sheet')!
  expect(document.activeElement).toBe(sheet)
  expect([...sheet.querySelectorAll('.keys-group')].map((h) => h.textContent)).toEqual(['Everywhere', 'On the home', 'Steering', 'In a thread’s Crew drawer'])
  const rows = [...sheet.querySelectorAll('li')].map((li) => `${[...li.querySelectorAll('.keys-cap')].map((c) => c.textContent).join(' ')} ${li.querySelector('.keys-text')!.textContent}`)
  // D1: the home is ⌘P and the Captain stays on ⌘0.
  expect(rows).toEqual([
    '⌘ P Project home · every panel steps aside',
    '⌘ 1–9 Open thread 1 to 9',
    '⌘ K Ask the Captain · inline on the home',
    '⌘ 0 The Captain panel',
    '? These keys',
    '⌥ 1–7 Activity, Threads, Graph, Lanes, Board, Map, Prototypes',
    '⌃ ⇥ Next tab · ⌃⇧⇥ goes back',
    '↑ ↓ Move through threads, runs or tasks · J and K too',
    '⏎ Open it · a thread in its panel, a run in its detail',
    'Esc Back from a run to its tab',
    '⌥ 1–3 A Board thread’s actions · in place of the tabs, on its row',
    '⌘ ; Steer the mate · from its line; on the Captain’s, tab for the crew',
    '↑ ↓ Next or previous ring · ↑ sets the ring you leave',
    '← → Choose on the ring · typing filters providers and models',
    '⏎ Set all four',
    'Esc Leave, nothing changes',
    '⇥ The Captain’s chat or the crew · on the Captain’s wheel',
    '⇧ ← ⇧ → Move the range’s other end · crew mode',
    'Space ⇧ Space Allow or drop a provider or a model · with Shift, its provider',
    '⌥ 1–4 Graph, Lanes, Stream, Feed',
    '⌘ P The same view on the home',
  ])
  // The home's own keys wait while the sheet is up.
  await key(sheet, { key: '3', code: 'Digit3', altKey: true })
  expect(calls).toEqual([])
  await key(sheet, { key: 'Escape', code: 'Escape' })
  expect([el.querySelector('.keys-sheet'), document.activeElement?.className, calls]).toEqual([null, 'project-home', []])
  done()
})

test('? in a text field is typing, not the sheet', async () => {
  const { el, done } = await mount('threads')
  await key(captainLine(el), { key: '?', code: 'Slash', shiftKey: true })
  expect(el.querySelector('.keys-sheet')).toBeNull()
  done()
})

test('J and K walk the Threads rows, the arrows too, and Enter opens the row', async () => {
  const { el, calls, done } = await mount('threads')
  const home = el.querySelector('.project-home')!
  const rows = [...el.querySelectorAll('.thread-row')]
  expect(rows.length).toBeGreaterThan(1)
  await key(home, { key: 'j', code: 'KeyJ' })
  expect(document.activeElement).toBe(rows[0]!)
  await key(document.activeElement!, { key: 'j', code: 'KeyJ' })
  expect(document.activeElement).toBe(rows[1]!)
  await key(document.activeElement!, { key: 'k', code: 'KeyK' })
  expect(document.activeElement).toBe(rows[0]!)
  await key(document.activeElement!, { key: 'ArrowDown', code: 'ArrowDown' })
  expect(document.activeElement).toBe(rows[1]!)
  // The last row stays put.
  for (let i = 0; i < rows.length; i++) await key(document.activeElement!, { key: 'j', code: 'KeyJ' })
  expect(document.activeElement).toBe(rows.at(-1)!)
  await key(document.activeElement!, { key: 'Enter', code: 'Enter' })
  expect(calls.filter((c) => c.startsWith('open ')).length).toBe(1)
  done()
})

test('the home shows only the Captain’s own words, not the mates it delegated to', async () => {
  // Since #1041 the chat also carries each mate's reply, progress and
  // publication on a delegated run. Under the "Captain · answering here"
  // header those would read as the Captain's answer, so they stay in the panel.
  const onRun = { run: 'r_1', run_tag: '#1041', mate_id: 'eng', from_label: '#2 eng' }
  const { el, done } = await mount('graph', {
    resting: true,
    extra: [
      { ...line('m1', 'mate', 'I reviewed the spec. Here are the criteria.'), ...onRun },
      { ...line('p1', 'mate', 'Working: checking the spec'), ...onRun, kind: 'status', state: 'progress' },
      { ...line('a1', 'mate', 'Criteria evidence'), ...onRun, refs: [{ kind: 'artifact', id: 'a_ev', title: 'Criteria evidence', version: 2, source: 'evidence.md' }] },
      { ...line('s1', 'router', 'Inspect delegated work: criteria accepted'), run: 'r_1', kind: 'status', state: 'done' },
    ],
  })
  await key(document.body, mod)
  expect([...el.querySelectorAll('.home-captain-text')].map((p) => p.textContent)).toEqual(['An earlier answer.'])
  done()
})
