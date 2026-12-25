import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, afterEach, beforeAll, expect, test } from 'bun:test'
import { act, createElement } from 'react'
import { createRoot, isolate } from '../lib/testing.ts'
import type { Shell } from '../lib/bridge.ts'
import type { RouterChat, RouterChatLine } from '../lib/routerChat.ts'

// The router panel (#663): the owner's line shows at once with the Captain
// thinking, the answer replaces it; a failed call says why and gives the
// words back. Typed lines draw as delegation rows that follow their run in
// place, one-line finish notes and answers that name their mate.

beforeAll(() => {
  GlobalRegistrator.register({ url: 'http://localhost:5173/' })
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})
afterAll(() => GlobalRegistrator.unregister())
isolate()

const tick = () => act(async () => void (await new Promise((r) => setTimeout(r, 10))))

type Listener = (ev: unknown) => void
async function mount(bridge: Shell, mates: unknown[] = [], onPeek?: (id: string) => void) {
  const b = bridge as unknown as { onEvent?: (cb: Listener) => () => void }
  b.onEvent ??= () => () => {}
  const { RouterPanel } = await import('./RouterChat.tsx')
  const el = document.createElement('div')
  document.body.appendChild(el)
  const root = createRoot(el)
  const show = async (workspace: number) => {
    await act(async () => root.render(createElement(RouterPanel, { key: workspace, bridge, workspace, name: 'ttyl', mates, onPeek } as never)))
    await tick()
  }
  await show(2)
  return { el, show, done: () => act(async () => (root.unmount(), el.remove())) }
}

/** happy-dom fires no React onChange for a textarea: call the prop directly. */
function type(el: HTMLElement, value: string) {
  const ta = el.querySelector('textarea')!
  const key = Object.keys(ta).find((k) => k.startsWith('__reactProps$'))!
  act(() => (ta as unknown as Record<string, { onChange: (e: unknown) => void }>)[key].onChange({ target: { value } }))
}

/** Enter in the panel's line sends, as in a mate's box. */
const enter = (el: HTMLElement) => {
  const ta = el.querySelector('textarea')!
  ta.focus()
  return ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }))
}

const texts = (el: HTMLElement) => [...el.querySelectorAll('.router-line .router-text')].map((p) => p.textContent)

test("Captain replies open workspace mates, the newest matching artifact and exact HTTPS links", async () => {
  const opened: unknown[] = []
  const artifact = { id: 'a1', mate_id: 'c_1', workspace_id: 2, title: 'Plan', kind: 'doc', name: 'plan.md', latest: 3, updated_at: 4 }
  const table = { ...artifact, id: 'table', kind: 'table', name: 'sales.csv' }
  const diagram = { ...artifact, id: 'diagram', kind: 'diagram', name: 'flow.mmd' }
  const pdf = { ...artifact, id: 'pdf', kind: 'code', name: 'Launch plan (draft).pdf' }
  const url = 'https://example.com/doc?tab=risks%20only#ready'
  const text = `Ask #34 or #35 about plan.md, SALES.CSV, flow.mmd, and Launch plan (draft).pdf. Missing: missing.md, missing.csv, sales.csv.bak, plan.md.bak. See “${url}” or ‘${url}’.`
  const bridge = {
    api: async (_method: string, path: string) => path === '/v1/artifacts?workspace=2'
      ? [artifact, { ...artifact, id: 'a2', latest: 8, updated_at: 3 }, { ...artifact, id: 'outside', workspace_id: 3, updated_at: 9 }, table, diagram, pdf]
      : { workspace: 2, messages: [{ id: 'reply', role: 'router', text, tasks: [], created_at: 1 }] },
    openUrl: async (target: string) => void opened.push(target),
    openArtifact: async (mate: string, ref: { id: string; version: number }) => void opened.push([mate, ref.id, ref.version]),
  } as unknown as Shell
  const { el, done } = await mount(bridge, [
    { id: 'c_1', number: 34, name: 'implement', workspace: 2, status: 'idle' },
    { id: 'c_2', number: 35, name: 'elsewhere', workspace: 3, status: 'idle' },
  ], (id) => void opened.push(id))
  const reply = el.querySelector('.router-line.router .router-text')!
  const targets = [...reply.querySelectorAll<HTMLElement>('.ref-link')]
  expect(reply.textContent).toBe(text)
  expect(targets.map((target) => target.textContent)).toEqual(['#34', 'plan.md', 'SALES.CSV', 'flow.mmd', 'Launch plan (draft).pdf', url, url])
  // A link carries its address, so it reads in the status bar and copies; a
  // mate or an artifact has none and clicks through to the app.
  expect(targets.map((link) => link.getAttribute('href'))).toEqual(['#', '#', '#', '#', '#', url, url])
  // A filename this workspace has no artifact for stays plain code.
  expect([...reply.querySelectorAll('code')].map((c) => c.textContent)).toContain('missing.md')
  for (const target of targets) await act(async () => target.click())
  expect(opened).toEqual(['c_1', ['c_1', 'a1', 3], ['c_1', 'table', 3], ['c_1', 'diagram', 3], ['c_1', 'pdf', 3], url, url])
  await done()
})

test('says a line: shows it at once, then the router answer', async () => {
  let answer!: (v: unknown) => void
  const sent = Date.now()
  const calls: [string, string, unknown][] = []
  const bridge = {
    api: (m: string, path: string, body?: unknown) => {
      calls.push([m, path, body])
      if (m === 'GET') return Promise.resolve({ workspace: 2, messages: [] })
      return new Promise((r) => (answer = r))
    },
  } as unknown as Shell
  const { el, done } = await mount(bridge)
  expect(el.textContent).toContain('Ask the Captain for work')
  type(el, '  where is the dock fix? ')
  await act(async () => void enter(el))
  expect(calls.filter((c) => c[0] === 'POST')).toEqual([['POST', '/v1/workspaces/2/router/chat', { text: 'where is the dock fix?', client_turn: expect.any(String) }]])
  expect(texts(el)).toEqual(['where is the dock fix?'])
  expect(el.querySelectorAll('[data-state=thinking]')).toHaveLength(1)
  expect(el.querySelector('textarea')!.value).toBe('')
  await act(async () =>
    answer({
      workspace: 2,
      messages: [
        { id: 'a', role: 'owner', text: 'where is the dock fix?', tasks: [], created_at: sent },
        { id: 'b', role: 'router', text: 'r_x is in review.', tasks: [], created_at: sent + 1 },
      ],
    }),
  )
  await tick()
  expect(texts(el)).toEqual(['where is the dock fix?', 'r_x is in review.'])
  expect(el.querySelector('[data-state=thinking]')).toBeNull()
  expect(el.querySelector('[data-state=done]')?.textContent).toMatch(/^Worked for \d+s$/)
  await done()
})

test('a failed call shows the error and gives the words back', async () => {
  const bridge = {
    api: (m: string) => (m === 'GET' ? Promise.resolve({ workspace: 2, messages: [] }) : Promise.reject(new Error('workspace 2 has no crew'))),
  } as unknown as Shell
  const { el, done } = await mount(bridge)
  type(el, 'ship it')
  await act(async () => void enter(el))
  await tick()
  expect(el.querySelector('.router-error')!.textContent).toBe('workspace 2 has no crew')
  expect(el.querySelector('textarea')!.value).toBe('ship it')
  expect(el.querySelector('[data-slot=ai-status]')).toBeNull()
  expect(texts(el)).toEqual([])
  await done()
})

test('a slow first load does not overwrite a newer answer', async () => {
  let load!: (v: unknown) => void
  const bridge = {
    api: (m: string) =>
      m === 'GET'
        ? new Promise((r) => (load = r))
        : Promise.resolve({ workspace: 2, messages: [{ id: 'n', role: 'router', text: 'newer', tasks: [], created_at: 2 }] }),
  } as unknown as Shell
  const { el, done } = await mount(bridge)
  type(el, 'hi')
  await act(async () => void enter(el))
  await tick()
  await act(async () => load({ workspace: 2, messages: [{ id: 'o', role: 'router', text: 'older', tasks: [], created_at: 1 }] }))
  await tick()
  expect(texts(el)).toEqual(['newer'])
  await done()
})

test('typed lines: a delegation row follows its run in place, then its finish note takes over', async () => {
  const subs = new Set<Listener>()
  const emit: Listener = (ev) => subs.forEach((cb) => cb(ev))
  const eng = { id: 'c_eng', number: 2, name: 'eng', status: 'running', slot: 1, unread: 0 }
  const task = { id: 't1', role: 'router', text: 'Rate limit the share endpoint', tasks: [{ id: 'k', run: 'r_abc123', stage: 'implement', task: 'x' }], created_at: 2, kind: 'task', run: 'r_abc123', state: 'ready' }
  const bridge = {
    api: () =>
      Promise.resolve({
        workspace: 2,
        messages: [
          { id: 'a', role: 'owner', text: 'Rate limit it', tasks: [], created_at: 1 },
          { id: 'b', role: 'router', text: 'Queued in implement.', tasks: task.tasks, created_at: 2 },
          task,
        ],
      }),
    onEvent: (cb: Listener) => (subs.add(cb), () => void subs.delete(cb)),
  } as unknown as Shell
  const { el, done } = await mount(bridge, [eng])
  const row = () => el.querySelector('.router-delegation .router-row')
  expect(row()!.textContent).toContain('implement queue')
  expect(row()!.textContent).toContain('Rate limit the share endpoint')
  expect(row()!.querySelector('.router-state')!.textContent).toBe('Queued')
  expect(el.querySelector('.router-watch')!.textContent).toBe('Watching 1 run')

  const now = Date.now()
  await act(async () => emit({ type: 'router_chat', workspace: 2, message: { ...task, state: 'running', mate_id: 'c_eng', since: now - 4 * 60_000 } }))
  expect(el.querySelectorAll('.router-delegation .router-row').length).toBe(1)
  expect(row()!.textContent).toContain('eng')
  expect(row()!.querySelector('.router-state')!.className).toContain('live')
  expect(row()!.querySelector('.router-state')!.textContent).toBe('Working · 4m')

  // Another workspace's line is not this chat's.
  await act(async () => emit({ type: 'router_chat', workspace: 3, message: { id: 'z', role: 'router', text: 'elsewhere', tasks: [], created_at: 3 } }))
  expect(el.textContent).not.toContain('elsewhere')

  await act(async () => emit({ type: 'router_chat', workspace: 2, message: { id: 's', role: 'router', text: 'Rate limit the share endpoint: #640 merged', tasks: [], created_at: 9, kind: 'status', run: 'r_abc123', state: 'done' } }))
  expect(row()).toBeNull()
  expect(el.querySelector('.router-note')!.textContent).toContain('abc123 eng Rate limit the share endpoint: #640 merged')
  expect(el.querySelector('.router-watch')!.textContent).toBe('')
  await done()
})

test('an answer says whose it is', async () => {
  const bridge = {
    api: () => Promise.resolve({ workspace: 2, messages: [{ id: 'a', role: 'router', text: 'Safe for Friday.', tasks: [], created_at: 1, kind: 'answer', from_label: 'review', talk_id: 'k1' }] }),
  } as unknown as Shell
  const { el, done } = await mount(bridge)
  expect(el.querySelector('.router-per')!.textContent).toBe('Per review:')
  expect(el.querySelector('.router-answer .router-text')!.textContent).toBe('Safe for Friday.')
  await done()
})

test('the owner line ttyld streams while the router thinks shows once', async () => {
  const subs = new Set<Listener>()
  const emit: Listener = (ev) => subs.forEach((cb) => cb(ev))
  const bridge = {
    api: (m: string) => (m === 'GET' ? Promise.resolve({ workspace: 2, messages: [] }) : new Promise(() => {})),
    onEvent: (cb: Listener) => (subs.add(cb), () => void subs.delete(cb)),
  } as unknown as Shell
  const { el, done } = await mount(bridge)
  type(el, 'ship it')
  await act(async () => void enter(el))
  await act(async () => emit({ type: 'router_chat', workspace: 2, message: { id: 'o', role: 'owner', text: 'ship it', tasks: [], created_at: Date.now() } }))
  expect(texts(el)).toEqual(['ship it'])
  expect(el.querySelectorAll('[data-state=thinking]')).toHaveLength(1)
  await done()
})

test('the field takes the caret only when Mod+0 asked, once', async () => {
  const bridge = { api: () => Promise.resolve({ workspace: 2, messages: [] }), onEvent: () => () => {} } as unknown as Shell
  const { RouterPanel } = await import('./RouterChat.tsx')
  const el = document.createElement('div')
  document.body.appendChild(el)
  const root = createRoot(el)
  let took = 0
  const render = (focus: boolean, workspace = 2) => act(async () => root.render(createElement(RouterPanel, { key: workspace, bridge, workspace, focus, onFocused: () => took++ } as never)))
  await render(false)
  expect(document.activeElement).not.toBe(el.querySelector('textarea'))
  await render(true)
  expect([document.activeElement === el.querySelector('textarea'), took]).toEqual([true, 1])
  ;(document.activeElement as HTMLElement).blur()
  // Another workspace remounts the panel: the caret stays where it is.
  await render(false, 3)
  expect([document.activeElement === el.querySelector('textarea'), took]).toEqual([false, 1])
  await act(async () => (root.unmount(), el.remove()))
})

test('a stuck run and a stage with no free mate draw as amber cards; Peek opens the holder', async () => {
  const review = { id: 'c_rev', number: 3, name: 'review', status: 'running', slot: 2, unread: 0 }
  const lines = [
    { id: 't', role: 'router', text: 'Review it', tasks: [], created_at: 1, kind: 'task', run: 'r_lin66', state: 'running', mate_id: 'c_rev' },
    { id: 'n1', role: 'router', text: 'Review it in review for 2h 05m · limit 1h\nheld by review, last active 48 min ago', tasks: [], created_at: 2, kind: 'status', run: 'r_lin66', state: 'stuck' },
    { id: 'n2', role: 'router', text: 'Review has no free mate.', tasks: [], created_at: 3, kind: 'status', run: 'r_lin67', state: 'proposal' },
  ]
  const bridge = { api: () => Promise.resolve({ workspace: 2, messages: lines }), onEvent: () => () => {} } as unknown as Shell
  const { RouterPanel } = await import('./RouterChat.tsx')
  const el = document.createElement('div')
  document.body.appendChild(el)
  const root = createRoot(el)
  const peeked: string[] = []
  await act(async () => root.render(createElement(RouterPanel, { bridge, workspace: 2, mates: [review], onPeek: (id: string) => peeked.push(id) } as never)))
  await tick()
  const cards = [...el.querySelectorAll('.router-alert')]
  expect(cards.map((c) => c.className.includes('stuck'))).toEqual([true, false])
  expect(cards[0]!.textContent).toContain('last active 48 min ago')
  expect(cards[0]!.querySelector('.router-card-head')!.textContent).toContain('Review it in review for 2h 05m · limit 1h')
  const peek = [...cards[0]!.querySelectorAll('button')].find((b) => b.textContent === 'Peek')!
  await act(async () => peek.dispatchEvent(new MouseEvent('click', { bubbles: true })))
  expect(peeked).toEqual(['c_rev'])
  // The proposal answers with Start, Send to another mate… and Not now (below).
  expect([...cards[1]!.querySelectorAll('.router-actions button')].map((b) => b.textContent)).toEqual(['Claude', 'Codex', 'ACP', 'Start another mate', 'Send to another mate…', 'Not now'])
  await act(async () => (root.unmount(), el.remove()))
})

test('Nudge and Release on a stuck card call the run; a released card has no buttons', async () => {
  const review = { id: 'c_rev', number: 3, name: 'review', status: 'running', slot: 2, unread: 0 }
  const stuck = { id: 'n1', role: 'router', text: 'review holds the claim.', tasks: [], created_at: 2, kind: 'status', run: 'r_lin66', state: 'stuck' }
  let messages: unknown[] = [stuck]
  const calls: string[] = []
  const bridge = {
    api: (method: string, path: string) => {
      if (method === 'GET') return Promise.resolve({ workspace: 2, messages })
      calls.push(`${method} ${path}`)
      return Promise.resolve(path.endsWith('nudge') ? { nudged: ['#3 review'] } : { released: [{ mate: 'c_rev', stage: 'review' }] })
    },
    onEvent: () => () => {},
  } as unknown as Shell
  const { RouterPanel } = await import('./RouterChat.tsx')
  const el = document.createElement('div')
  document.body.appendChild(el)
  const root = createRoot(el)
  await act(async () => root.render(createElement(RouterPanel, { bridge, workspace: 2, mates: [review] } as never)))
  await tick()
  const btn = (name: string) => [...el.querySelectorAll('.router-alert button')].find((b) => b.textContent === name) as HTMLElement
  await act(async () => btn('Nudge').dispatchEvent(new MouseEvent('click', { bubbles: true })))
  expect(el.querySelector('.router-result')!.textContent).toBe('Nudged #3 review')
  await act(async () => btn('Release to the queue').dispatchEvent(new MouseEvent('click', { bubbles: true })))
  expect(calls).toEqual(['POST /v1/runs/r_lin66/nudge', 'POST /v1/runs/r_lin66/release'])
  // ttyld re-sends the card as released under the same id: no alert, no buttons.
  messages = [{ ...stuck, state: 'released' }]
  await act(async () => root.render(createElement(RouterPanel, { bridge, workspace: 2, mates: [review], key: 'again' } as never)))
  await tick()
  expect([el.querySelector('.router-alert'), el.querySelector('.router-lines button')]).toEqual([null, null])
  await act(async () => (root.unmount(), el.remove()))
})

test('a merge ask draws as the merge card, in time order between the lines', async () => {
  const review = { id: 'c_rev', number: 3, name: 'review', status: 'running', slot: 2, unread: 0 }
  const lines = [
    { id: 'a', role: 'owner', text: 'Ship it', tasks: [], created_at: 1 },
    { id: 'b', role: 'router', text: 'Queued.', tasks: [], created_at: 5 },
  ]
  const merge = { id: 'm1', mate_id: 'c_rev', repo: 'warpy-ai/ttyl', number: 716, url: 'https://x/716', summary: 'Router panel cards\nCI is red on windows, merge anyway?', state: 'open', created_at: 3 }
  const bridge = { api: () => Promise.resolve({ workspace: 2, messages: lines }), onEvent: () => () => {} } as unknown as Shell
  const { RouterPanel } = await import('./RouterChat.tsx')
  const el = document.createElement('div')
  document.body.appendChild(el)
  const root = createRoot(el)
  await act(async () => root.render(createElement(RouterPanel, { bridge, workspace: 2, mates: [review], merges: [merge] } as never)))
  await tick()
  const items = [...el.querySelectorAll('.router-lines > li')].map((li) => (li.classList.contains('router-merge') ? 'merge' : 'line'))
  expect(items.slice(0, 3)).toEqual(['line', 'merge', 'line'])
  expect(el.querySelector('.router-merge')!.textContent).toContain('warpy-ai/ttyl#716')
  const slim = el.querySelector('.router-merge .merge-card.slim')!
  expect(slim.textContent).toContain('Merge #716 Router panel cards?')
  expect(slim.querySelector('.slim-rest')!.textContent).toContain('CI is red on windows')
  expect([...slim.querySelectorAll('.slim-actions .btn')].map((b) => b.textContent)).toEqual(['Merge', 'Not yet', 'Open the diff'])
  await act(async () => (root.unmount(), el.remove()))
})

test('a relayed ask draws as an amber card: an option answers it', async () => {
  const ask = { id: 'k1', role: 'router', text: 'Should link previews fetch private addresses?', tasks: [], created_at: 2, kind: 'ask', run: 'r_lin42abc', state: 'open', from_label: 'eng', mate_id: 'c_eng', options: ['Public only', 'Allow private'] }
  const calls: unknown[][] = []
  const bridge = {
    api: (method: string, path: string, body?: unknown) => {
      if (method === 'GET') return Promise.resolve({ workspace: 2, messages: [ask] })
      calls.push([method, path, body])
      return Promise.resolve({ state: 'answered', mate_id: 'c_eng' })
    },
    onEvent: () => () => {},
  } as unknown as Shell
  const { RouterPanel } = await import('./RouterChat.tsx')
  const el = document.createElement('div')
  document.body.appendChild(el)
  const root = createRoot(el)
  await act(async () => root.render(createElement(RouterPanel, { bridge, workspace: 2 } as never)))
  await tick()
  const btns = () => [...el.querySelectorAll('.router-ask button')].map((b) => b.textContent)
  expect(el.querySelector('.router-ask .router-text')!.textContent).toBe(ask.text)
  expect(btns()).toEqual(['Public only', 'Allow private', 'Answer…'])
  await act(async () => ([...el.querySelectorAll('.router-ask button')][1] as HTMLElement).dispatchEvent(new MouseEvent('click', { bubbles: true })))
  expect(calls).toEqual([['POST', '/v1/workspaces/2/router/asks/k1', { text: 'Allow private' }]])
  // Answered: the buttons give way to the answer, before ttyld re-sends the line.
  expect(btns()).toEqual([])
  expect(el.querySelector('.router-ask .router-result')!.textContent).toBe('You answered: Allow private')
  await act(async () => (root.unmount(), el.remove()))
})

test('an answered ask shows its answer; Answer… posts the typed text and a failure says why', async () => {
  const open = { id: 'k2', role: 'router', text: 'Which port?', tasks: [], created_at: 2, kind: 'ask', state: 'open', from_label: 'eng' }
  const calls: unknown[][] = []
  const bridge = {
    api: (method: string, path: string, body?: unknown) => {
      if (method === 'GET') return Promise.resolve({ workspace: 2, messages: [open, { ...open, id: 'k3', state: 'answered', answer: 'Public only' }] })
      calls.push([path, body])
      return Promise.reject(new Error('409 not open'))
    },
    onEvent: () => () => {},
  } as unknown as Shell
  const { RouterPanel } = await import('./RouterChat.tsx')
  const el = document.createElement('div')
  document.body.appendChild(el)
  const root = createRoot(el)
  await act(async () => root.render(createElement(RouterPanel, { bridge, workspace: 2 } as never)))
  await tick()
  const cards = [...el.querySelectorAll('.router-ask')] as HTMLElement[]
  expect(cards[1]!.querySelector('button')).toBeNull()
  expect(cards[1]!.textContent).toContain('You answered: Public only')
  await act(async () => (cards[0]!.querySelector('button') as HTMLElement).dispatchEvent(new MouseEvent('click', { bubbles: true })))
  const input = cards[0]!.querySelector('input')!
  const key = Object.keys(input).find((k) => k.startsWith('__reactProps$'))!
  act(() => (input as unknown as Record<string, { onChange: (e: unknown) => void }>)[key].onChange({ target: { value: ' 8080 ' } }))
  await act(async () => cards[0]!.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
  expect(calls).toEqual([['/v1/workspaces/2/router/asks/k2', { text: '8080' }]])
  expect(cards[0]!.querySelector('.router-result.err')!.textContent).toBe('409 not open')
  await act(async () => (root.unmount(), el.remove()))
})

test('a blocked fanout card (R3 5): the runs it waits on, three decisions, then the outcome', async () => {
  const card = {
    id: 'f1', role: 'router', text: 'Wire the share endpoint is blocked: a need failed.', tasks: [], created_at: 5, kind: 'status', run: 'r_abc123', state: 'fanout', task_id: 'k1',
    waits: [
      { run: 'r_def456', task_id: 'k0', stage: 'implement', state: 'failed', task: 'Add the table' },
      { run: 'r_def457', task_id: 'k2', stage: 'implement', state: 'completed', task: 'Add the route' },
    ],
  }
  const calls: unknown[][] = []
  const bridge = {
    api: (m: string, p: string, body?: unknown) => (m === 'GET' ? Promise.resolve({ workspace: 2, messages: [card] }) : (calls.push([m, p, body]), Promise.resolve({ state: 'decided', said: 'retry' }))),
    onEvent: () => () => {},
  } as unknown as Shell
  const { el, done } = await mount(bridge)
  const c = el.querySelector('.router-fanout')!
  expect(c.querySelector('.router-card-head')!.textContent).toContain('blocked on 2 runs')
  expect([...c.querySelectorAll('.router-wait')].map((w) => w.textContent)).toEqual(['1/2Add the tableFailed', '2/2Add the routeDone'])
  expect([...c.querySelectorAll('.router-actions button')].map((b) => b.textContent)).toEqual(['Retry the slice', 'Continue without it', 'Cancel the run'])
  await act(async () => c.querySelectorAll('.router-actions button')[0]!.dispatchEvent(new MouseEvent('click', { bubbles: true })))
  expect(calls).toEqual([['POST', '/v1/workspaces/2/router/fanouts/f1', { decision: 'retry' }]])
  expect(c.querySelector('.router-actions')).toBeNull()
  expect(c.querySelector('.router-result')!.textContent).toBe('You decided: Retry')
  await done()
})

test('a fanout the CLI settled shows as moved on', async () => {
  const card = { id: 'f2', role: 'router', text: 'Blocked.', tasks: [], created_at: 5, kind: 'status', run: 'r_abc123', state: 'resolved', task_id: 'k1', waits: [] }
  const bridge = { api: () => Promise.resolve({ workspace: 2, messages: [card] }), onEvent: () => () => {} } as unknown as Shell
  const { el, done } = await mount(bridge)
  expect(el.querySelector('.router-fanout .router-actions')).toBeNull()
  expect(el.querySelector('.router-fanout .router-result')!.textContent).toBe('Moved on without a decision')
  await done()
})

test('the Captain model corner shows the current pick and explains unavailable installed agents', async () => {
  const calls: [string, string, unknown][] = []
  const bridge = {
    api: (m: string, p: string, body?: unknown) => {
      calls.push([m, p, body])
      if (p === '/v1/router') return Promise.resolve({ pick: { agent: 'claude', model: 'haiku' }, auto: null, answer_ms: {}, ask: false })
      if (p === '/v1/agents') return Promise.resolve([
        { id: 'claude', label: 'Claude Code', installed: true, router: true, models: [{ id: 'haiku', label: 'haiku' }] },
        { id: 'antigravity', label: 'Antigravity', installed: true, router: false, models: [{ id: 'antigravity', label: 'Antigravity' }] },
      ])
      return Promise.resolve({ workspace: 2, messages: [] })
    },
  } as unknown as Shell
  const { el, done } = await mount(bridge)
  // In the panel's bottom-right corner, where a box keeps its mate's model; not in the line.
  expect(el.querySelector('.inline-composer .model-corner')).toBeNull()
  const chip = el.querySelector<HTMLButtonElement>('.router-main > .box-meta .model-corner .mp-chip')!
  expect(chip.textContent).toContain('haiku')
  await act(async () => chip.click())
  const picker = el.querySelector('.model-corner .mp-panel')!
  expect(picker.textContent).toContain('The Captain needs quick calls. Antigravity can run mates only.')
  expect(picker.querySelector('[data-id="antigravity"]')).toBeNull()
  await done()
})

test('the header opens a side panel with Details, Artifacts and Crew when the daemon state is passed', async () => {
  const bridge = { api: () => Promise.resolve({ workspace: 2, messages: [] }), onEvent: () => () => {} } as unknown as Shell
  const { RouterPanel } = await import('./RouterChat.tsx')
  const el = document.createElement('div')
  document.body.appendChild(el)
  const root = createRoot(el)
  const state = { mates: [{ id: 'c_a', number: 1, name: 'eng', status: 'running', slot: 1, unread: 0, workspace: 2 }], helpers: [] }
  const sides: boolean[] = []
  const render = (side: boolean) => act(async () => root.render(createElement(RouterPanel, { bridge, workspace: 2, state, side, onSide: (o: boolean) => sides.push(o) } as never)))
  await render(false)
  expect(el.querySelector('.router-side')).toBeNull()
  await act(async () => el.querySelector('.side-btn')!.dispatchEvent(new MouseEvent('click', { bubbles: true })))
  expect(sides).toEqual([true])
  await render(true)
  expect([...el.querySelectorAll('.router-side [role=tab]')].map((b) => b.textContent)).toEqual(['Details', 'Artifacts', 'Crew'])
  expect(el.querySelector('.router-details')!.textContent).toContain('eng')
  await act(async () => (root.unmount(), el.remove()))
})

test('the turn rail maps what the owner said, with the start of each answer (#767)', async () => {
  const { routerTurns, lineId } = await import('./RouterChat.tsx')
  const turns = routerTurns([
    { id: 'a', role: 'owner', text: 'Rate limit it', tasks: [], created_at: 1 },
    { id: 'b', role: 'router', text: 'Queued in\nimplement.', tasks: [], created_at: 2 },
    { id: 'c', role: 'router', text: 'Second line', tasks: [], created_at: 3 },
    { id: 'd', role: 'owner', text: 'And docs', tasks: [], created_at: 4 },
  ])
  expect(turns.map((x) => [x.id, x.title, x.summary])).toEqual([
    [lineId('a'), 'Rate limit it', 'Queued in implement.'],
    [lineId('d'), 'And docs', ''],
  ])
})

test('a blocked delegation row says its stage and how long (#720)', async () => {
  const { stateWords } = await import('./RouterChat.tsx')
  const line = { id: 't', role: 'router', text: 'x', tasks: [{ id: 'k', run: 'r_a', stage: 'review', task: 'x' }], created_at: 0, kind: 'task', state: 'blocked', since: 0 } as never
  expect(stateWords(line, 12 * 60_000)).toBe('Blocked · review · 12m')
  expect(stateWords({ ...(line as object), tasks: [] } as never, 5 * 60_000)).toBe('Blocked · 5m')
  expect(stateWords({ ...(line as object), state: 'waiting_owner' } as never, 0)).toBe('Waiting on you')
})

test('a row waiting on runs says After one run by its tag, or Needs and their numbers (R2, R3 1)', async () => {
  const { stateWords } = await import('./RouterChat.tsx')
  const tags = (run: string) => ({ r_73: 'LIN-73', r_74: 'LIN-74', r_75: 'LIN-75' })[run] ?? run
  const line = (needs: string[]) => ({ id: 't', role: 'router', text: 'x', tasks: [], created_at: 0, kind: 'task', state: 'ready', needs }) as never
  expect(stateWords(line(['r_73']), 0, tags)).toBe('After LIN-73')
  expect(stateWords(line(['r_74', 'r_75']), 0, tags)).toBe('Needs 74, 75')
  expect(stateWords(line([]), 0, tags)).toBe('Queued')
})

/** A bridge that serves `messages` for the chat, `talking` for the board and fans stream events out to every subscriber. */
function serve(messages: unknown[], extra: (m: string, path: string, body?: unknown) => unknown = () => undefined, talking: unknown[] = []) {
  const subs = new Set<Listener>()
  const calls: [string, string, unknown][] = []
  const bridge = {
    api: (m: string, path: string, body?: unknown) => {
      calls.push([m, path, body])
      const x = extra(m, path, body)
      if (x !== undefined) return x instanceof Error ? Promise.reject(x) : Promise.resolve(x)
      if (path.includes('/router/chat')) return Promise.resolve({ workspace: 2, messages })
      if (path.startsWith('/v1/crew/debug')) return Promise.resolve({ workspace: 2, crew: true, stages: [], queue: [], warnings: [], talking })
      return Promise.resolve([])
    },
    onEvent: (cb: Listener) => (subs.add(cb), () => void subs.delete(cb)),
    onConnection: () => () => {},
    showCrew: (run?: string) => (calls.push(['SHOW', 'crew', run]), Promise.resolve()),
  } as unknown as Shell
  return { bridge, calls, emit: (ev: unknown) => subs.forEach((cb) => cb(ev)) }
}

const click = (el: Element) => act(async () => el.dispatchEvent(new MouseEvent('click', { bubbles: true })))
const buttonNamed = (el: ParentNode, name: string) => [...el.querySelectorAll('button')].find((b) => b.textContent!.trim().startsWith(name))!

test('run tags are ttyld’s readable ones, and fall back to the id without r_', async () => {
  const eng = { id: 'c_eng', number: 2, name: 'eng', status: 'running', slot: 1, unread: 0 }
  const mk = (id: string, run: string, tag?: string) => ({ id, role: 'router', text: 'Task ' + id, tasks: [], created_at: 2, kind: 'task', run, ...(tag ? { run_tag: tag } : {}), state: 'running', mate_id: 'c_eng' })
  const { bridge } = serve([mk('a', 'r_abcdef123', 'LIN-73'), mk('b', 'r_9f8e7d6c5b')])
  const { el, done } = await mount(bridge, [eng])
  expect([...el.querySelectorAll('.router-row .router-run')].map((r) => r.textContent)).toEqual(['LIN-73', '9f8e7d6c'])
  await done()
})

test('the roster lists the crew above the chat, helpers left out', async () => {
  const mates = [
    { id: 'c_eng', number: 2, name: 'eng', status: 'running', status_note: 'writing tests', slot: 1, unread: 0, workspace: 2 },
    { id: 'c_h', number: 9, name: 'helper', status: 'running', slot: 3, unread: 0, workspace: 2, parent: 'c_eng' },
    { id: 'c_o', number: 4, name: 'other', status: 'waiting', slot: 2, unread: 0, workspace: 1 },
  ]
  const { bridge } = serve([])
  const { el, done } = await mount(bridge, mates)
  expect([...el.querySelectorAll('.router-roster-row')].map((r) => r.textContent)).toEqual(['engwriting tests'])
  await done()
})

test('the header says router only, and Talking to who from ttyld’s live talks, not a guess', async () => {
  const { bridge, emit } = serve([])
  const { RouterPanel } = await import('./RouterChat.tsx')
  const el = document.createElement('div')
  document.body.appendChild(el)
  const root = createRoot(el)
  await act(async () => root.render(createElement(RouterPanel, { bridge, workspace: 2, name: 'ttyl', routerOnly: true, mates: [] } as never)))
  await tick()
  expect(el.querySelector('.router-sub')!.textContent).toBe('ttyl · Captain only')
  expect(el.querySelector('.router-roster')).toBeNull()
  expect(el.querySelector('.router-talking')).toBeNull()
  // A mate asking a mate is not the Captain talking (R1: "Watching 9 runs" while the crew talks).
  await act(async () => emit({ type: 'talking', talk: { id: 'lt0', kind: 'consult', workspace: 2, from_id: 'c_eng', from_label: '#1 eng', to_id: 'c_rev', to_label: '#3 review', summary: '', started_at: 5 } }))
  expect(el.querySelector('.router-talking')).toBeNull()
  const talk = { id: 'lt1', kind: 'consult', workspace: 2, from_id: 'router', from_label: 'router', to_id: 'c_rev', to_label: '#3 review', summary: '', started_at: 10 }
  await act(async () => emit({ type: 'talking', talk }))
  expect(el.querySelector('.router-talking')!.textContent).toBe('Talking to review')
  // Another workspace's talk is not ours; ending ours clears the header.
  await act(async () => emit({ type: 'talking', talk: { ...talk, id: 'lt2', workspace: 1 } }))
  expect(el.querySelector('.router-talking')!.textContent).toBe('Talking to review')
  await act(async () => emit({ type: 'talking', talk: { ...talk, ended_at: 20, ok: true } }))
  expect(el.querySelector('.router-talking')).toBeNull()
  await act(async () => (root.unmount(), el.remove()))
})

test('an answer: asked and answered chips, whose box it came from, and two ways on', async () => {
  const review = { id: 'c_rev', number: 3, name: 'review', status: 'waiting', slot: 2, unread: 0, workspace: 2 }
  const answer = { id: 'a1', role: 'router', text: 'Safe for Friday.', tasks: [], created_at: 1_700_000_100_000, kind: 'answer', from_label: '#3 review', talk_id: 'tk1', run: 'r_613', run_tag: '#613' }
  const talking = [{ id: 'lt1', kind: 'consult', workspace: 2, from_id: 'router', from_label: 'router', to_id: 'c_rev', to_label: '#3 review', summary: '', started_at: 1_700_000_000_000, ended_at: 1_700_000_100_000, ok: true, talk_id: 'tk1' }]
  const { bridge, calls } = serve([answer], () => undefined, talking)
  const opened: string[] = []
  const { RouterPanel } = await import('./RouterChat.tsx')
  const el = document.createElement('div')
  document.body.appendChild(el)
  const root = createRoot(el)
  await act(async () => root.render(createElement(RouterPanel, { bridge, workspace: 2, mates: [review], onPeek: (id: string) => opened.push(id) } as never)))
  await tick()
  const chips = [...el.querySelectorAll('.router-answer .talk-chip')]
  expect(chips.map((c) => c.textContent)).toEqual([expect.stringMatching(/^→asked \d\d:\d\d$/), expect.stringMatching(/^←\d\d:\d\d$/)])
  // R1: the question goes out as a consult, the reply comes back as an answer.
  expect(chips.map((c) => c.querySelector('.talk-icon')!.getAttribute('aria-label'))).toEqual(['Consult · done', 'Answered · done'])
  expect(el.querySelector('.router-answer .router-card-head')!.textContent).toContain('review answered · from its box on #613')
  expect(el.querySelector('.router-per')!.textContent).toBe('Per #3 review:')
  await click(buttonNamed(el, "Open review's box"))
  expect(opened).toEqual(['c_rev'])
  // Ask directly opens an inline reply to review, without leaving the chat.
  await click(buttonNamed(el, 'Ask review directly'))
  expect(el.querySelector('.router-peek')!.getAttribute('aria-label')).toBe('Peek into #3 review')
  expect(calls.some((c) => c[1] === '/v1/mates/c_rev/messages?limit=200')).toBe(true)
  await act(async () => (root.unmount(), el.remove()))
})

test('an ask names its mate and run, and says nobody in the crew knew', async () => {
  const eng = { id: 'c_eng', number: 2, name: 'eng', status: 'running', slot: 1, unread: 0, workspace: 2 }
  const ask = { id: 'k1', role: 'router', text: 'Which port?', tasks: [], created_at: 2, kind: 'ask', state: 'open', from_label: 'eng', run: 'r_42', run_tag: 'LIN-42', options: ['8080'] }
  const { bridge } = serve([ask])
  const { el, done } = await mount(bridge, [eng])
  const head = el.querySelector('.router-ask .router-card-head')!
  expect(head.textContent).toContain('eng asks')
  expect(head.textContent).toContain('LIN-42')
  expect(head.textContent).toContain('nobody in the crew knew')
  expect(head.querySelector('.mate-tile')).not.toBeNull()
  await done()
})

test('a bounce acted on is an amber note with the run to open; a fanout says Blocked fanout and its slices', async () => {
  const bounce = { id: 'b1', role: 'router', text: 'LIN-57 came back to review · 3rd time', tasks: [], created_at: 2, kind: 'bounce', run: 'r_57', run_tag: 'LIN-57', to_label: 'review', state: 'reassigned', answer: 'eng-2' }
  const fan = { id: 'f1', role: 'router', text: 'Slice 2 failed CI twice.', tasks: [], created_at: 3, kind: 'status', state: 'fanout', run: 'r_60', run_tag: 'LIN-60', task_id: 'k', waits: [{ run: 'r_a', run_tag: 'LIN-61', task_id: 'a', stage: 'implement', state: 'failed', task: 'Wake handler' }] }
  const { bridge, calls } = serve([bounce, fan])
  const { el, done } = await mount(bridge)
  const note = el.querySelector('.router-note.bounce')!
  expect(note.textContent).toContain('LIN-57 came back to review · 3rd time · Gave it to eng-2')
  expect(note.querySelector('.talk-icon.waiting')).not.toBeNull()
  await click(buttonNamed(note, 'Open the run'))
  expect(calls).toContainEqual(['SHOW', 'crew', 'r_57'])
  const head = el.querySelector('.router-fanout .router-card-head')!
  expect(head.textContent).toContain('Blocked fanout')
  expect(head.textContent).toContain('LIN-60')
  expect(el.querySelector('.router-wait')!.textContent).toBe('1/1Wake handlerFailed')
  await done()
})

test('a proposal: pick an agent, Start, Send to another mate…, or Not now, each posted to the card', async () => {
  const eng = { id: 'c_eng', number: 2, name: 'eng', status: 'waiting', slot: 1, unread: 0, workspace: 2 }
  const card = { id: 'p1', role: 'router', text: 'review has no free mate: 2 waiting, the oldest for 14 min. Start review-2?', tasks: [], created_at: 2, kind: 'status', state: 'proposal', run: 'r_80', to_label: 'review' }
  const { bridge, calls } = serve([card], (m) => (m === 'POST' ? { state: 'started' } : undefined))
  const { el, done } = await mount(bridge, [eng])
  const c = el.querySelector('.router-alert.proposal')!
  expect(c.querySelector('.router-card-head')!.textContent).toContain('review stage')
  expect(c.querySelector('.router-card-head')!.textContent).toContain('2 runs waiting 14 min')
  expect(c.querySelector('.router-sel')!.textContent).toBe('Profile · default ⌄')
  // No Codex or ACP agent installed here: only Claude can be picked.
  expect([...c.querySelectorAll('[role=radio]')].map((r) => [r.textContent, (r as HTMLButtonElement).disabled])).toEqual([['Claude', false], ['Codex', true], ['ACP', true]])
  const posts = () => calls.filter((x) => x[0] === 'POST')
  await click(buttonNamed(c, 'Start review-2'))
  expect(posts()).toEqual([['POST', '/v1/workspaces/2/router/proposals/p1', { answer: 'start' }]])
  await click(buttonNamed(c, 'Not now'))
  expect(posts()[1]).toEqual(['POST', '/v1/workspaces/2/router/proposals/p1', { answer: 'not_now' }])
  await click(buttonNamed(c, 'Send to another mate…'))
  await click(c.querySelector('[role=menuitem]')!)
  expect(posts()[2]).toEqual(['POST', '/v1/workspaces/2/router/proposals/p1', { answer: 'send', mate_id: 'c_eng' }])
  await done()
})

test('Peek on a delegation row opens the mate inline; Esc closes it and the chat stays', async () => {
  const eng = { id: 'c_eng', number: 2, name: 'eng', status: 'running', slot: 1, unread: 0, workspace: 2 }
  const task = { id: 't1', role: 'router', text: 'Rate limit', tasks: [], created_at: 2, kind: 'task', run: 'r_73', run_tag: 'LIN-73', state: 'running', mate_id: 'c_eng', since: Date.now() }
  const msgs = [{ id: 'm1', mate_id: 'c_eng', role: 'mate', text: 'The bucket is in.', group: null, recipients: null, reply_to: null, file: null, created_at: 1 }]
  const turns = [{ turn: 'u1', started_at: 1, entries: [{ kind: 'tool', text: 'Read a.rs', at: 1 }, { kind: 'text', text: 'hm', at: 2 }, { kind: 'tool', text: 'Bash cargo test -p ttyld share', at: 3 }] }]
  const { bridge, calls } = serve([task], (m, path) => (m === 'GET' && path.includes('/v1/mates/c_eng/messages') ? msgs : m === 'GET' && path.includes('/v1/mates/c_eng/turns') ? turns : undefined))
  const opened: string[] = []
  const { RouterPanel } = await import('./RouterChat.tsx')
  const el = document.createElement('div')
  document.body.appendChild(el)
  const root = createRoot(el)
  await act(async () => root.render(createElement(RouterPanel, { bridge, workspace: 2, mates: [eng], onPeek: (id: string) => opened.push(id) } as never)))
  await tick()
  expect(el.querySelector('.router-peek')).toBeNull()
  await click(buttonNamed(el.querySelector('.router-row')!, 'Peek'))
  await tick()
  const peek = el.querySelector('.router-peek')!
  expect(peek.textContent).toContain('The bucket is in.')
  // R3 7: the run tag in the header, and the steps line under it.
  expect(peek.querySelector('.router-peek-head .router-run')!.textContent).toBe('LIN-73')
  expect(peek.querySelector('.router-peek-steps')!.textContent).toBe('› 2 steps · cargo test -p ttyld share')
  // R3 7: "Working · 4m" with Stop · esc under the text.
  expect(peek.querySelector('.inline-stalled')!.textContent).toMatch(/^Working · \dm\s*Stop · esc$/)
  expect(peek.querySelector('input')!.getAttribute('aria-label')).toBe('Reply to eng')
  // Open box hands the mate to the window; the reply is a plain message to it.
  await click(buttonNamed(peek, 'Open box'))
  expect(opened).toEqual(['c_eng'])
  const field = peek.querySelector('input')!
  const key = Object.keys(field).find((k) => k.startsWith('__reactProps$'))!
  act(() => (field as unknown as Record<string, { onChange: (e: unknown) => void }>)[key].onChange({ target: { value: ' hold on ' } }))
  await act(async () => peek.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
  expect(calls).toContainEqual(['POST', '/v1/messages', { targets: { ids: ['c_eng'] }, text: 'hold on', via: 'box' }])
  await act(async () => peek.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  expect(el.querySelector('.router-peek')).toBeNull()
  expect(el.querySelector('.router-row')).not.toBeNull()
  await act(async () => (root.unmount(), el.remove()))
})

test('a recall is a chip: the query, the hits and the mate the best one is from (R2)', async () => {
  const pm = { id: 'c_pm', number: 1, name: 'pm', status: 'idle', slot: 1, unread: 0, workspace: 2 }
  const line = { id: 'rr1', role: 'router', text: 'queued writes', tasks: [], created_at: 2, kind: 'recall', to_label: 'pm', state: '1' }
  const { bridge } = serve([line])
  const { RouterPanel } = await import('./RouterChat.tsx')
  const el = document.createElement('div')
  document.body.appendChild(el)
  const root = createRoot(el)
  await act(async () => root.render(createElement(RouterPanel, { bridge, workspace: 2, mates: [pm] } as never)))
  await tick()
  const chip = el.querySelector('.router-recall .router-chip')!
  expect(chip.textContent).toContain('\u201cqueued writes\u201d · 1 hit')
  expect(chip.querySelector('.mate-tile')).not.toBeNull()
  await act(async () => (root.unmount(), el.remove()))
})

test('a consult in flight shows in the chat as Asking, and one mate asking another does not (R2)', async () => {
  const rev = { id: 'c_rev', number: 3, name: 'review', status: 'running', slot: 1, unread: 0, workspace: 2 }
  const talk = { id: 'lt1', kind: 'consult', workspace: 2, from_id: 'router', from_label: 'router', to_id: 'c_rev', to_label: '#3 review', summary: 'which reviewed #588', started_at: Date.now() - 12_000 }
  const other = { ...talk, id: 'lt2', from_id: 'c_pm', from_label: '#2 pm' }
  const { bridge, emit } = serve([], () => undefined, [talk, other])
  const { RouterPanel } = await import('./RouterChat.tsx')
  const el = document.createElement('div')
  document.body.appendChild(el)
  const root = createRoot(el)
  await act(async () => root.render(createElement(RouterPanel, { bridge, workspace: 2, mates: [rev] } as never)))
  await tick()
  expect(el.querySelectorAll('.router-asking').length).toBe(1)
  const row = el.querySelector('.router-asking')!
  expect(row.textContent).toMatch(/^Asking\s*review, which reviewed #588 · \d+sStop · esc$/)
  // It goes when ttyld ends the talk.
  await act(async () => emit({ type: 'talking', talk: { ...talk, ended_at: Date.now(), ok: true } }))
  expect(el.querySelector('.router-asking')).toBeNull()
  await act(async () => (root.unmount(), el.remove()))
})

// K2: Stop on the Asking row, or Esc anywhere in the panel, stops the consult in flight.
test('Stop and Esc stop the consult in flight; Esc does nothing to ttyld with none (K2)', async () => {
  const rev = { id: 'c_rev', number: 3, name: 'review', status: 'running', slot: 1, unread: 0, workspace: 2 }
  const talk = { id: 'lt 1', kind: 'consult', workspace: 2, from_id: 'router', from_label: 'router', to_id: 'c_rev', to_label: '#3 review', summary: 'why?', started_at: Date.now() - 3_000 }
  const { bridge, calls, emit } = serve([], (m, path) => (m === 'POST' && path.includes('/consults/') ? { stopped: true } : undefined), [talk])
  const { RouterPanel } = await import('./RouterChat.tsx')
  const el = document.createElement('div')
  document.body.appendChild(el)
  const root = createRoot(el)
  await act(async () => root.render(createElement(RouterPanel, { bridge, workspace: 2, mates: [rev] } as never)))
  await tick()
  const stops = () => calls.filter(([m, path]) => m === 'POST' && path.includes('/consults/')).map(([, path]) => path)
  await click(buttonNamed(el.querySelector('.router-asking')!, 'Stop'))
  expect(stops()).toEqual(['/v1/workspaces/2/router/consults/lt%201/cancel'])
  // Esc from the Captain's line stops it before the line sees the key.
  const ta = el.querySelector('textarea')!
  const esc = () => act(async () => void ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true })))
  let seen = 0
  ta.addEventListener('keydown', () => seen++)
  await esc()
  expect(stops().length).toBe(2)
  expect(seen).toBe(0)
  // Once ttyld ends it, Esc is the panel's again.
  await act(async () => emit({ type: 'talking', talk: { ...talk, ended_at: Date.now(), ok: false } }))
  expect(el.querySelector('.router-asking')).toBeNull()
  await esc()
  expect(stops().length).toBe(2)
  expect(seen).toBe(1)
  await act(async () => (root.unmount(), el.remove()))
})

test('a stopped consult reads "You stopped asking" with the mate, in the chat (K2)', async () => {
  const line = { id: 'x', role: 'router', text: 'You stopped asking #3 review', tasks: [], created_at: Date.now(), kind: 'status', state: 'stopped', to_label: '#3 review' }
  const { bridge } = serve([line])
  const { RouterPanel } = await import('./RouterChat.tsx')
  const el = document.createElement('div')
  document.body.appendChild(el)
  const root = createRoot(el)
  await act(async () => root.render(createElement(RouterPanel, { bridge, workspace: 2 } as never)))
  await tick()
  const note = el.querySelector('.router-note')!
  expect(note.classList.contains('failed')).toBe(false)
  expect(note.querySelector('.router-note-text')!.textContent).toBe('You stopped asking review')
  await act(async () => (root.unmount(), el.remove()))
})

// The bounce tests press ⌥ keys as on a Mac; later files expect the platform
// the page reports, so put that back after each test.
afterEach(async () => {
  const { platformOf, setPlatformForTests } = await import('../lib/keys.ts')
  setPlatformForTests(platformOf(navigator))
})

// K1, C7: a bounce the owner can still act on is a card with the loop it is
// in, the map's limit, the sender's note and three ways on, each on a key.
const bounced = (over: Record<string, unknown> = {}) => ({
  id: 'b2', role: 'router', text: 'LIN-57 went review → implement 3 times. Limit is 2.', tasks: [], created_at: 5, kind: 'bounce',
  run: 'r_57', run_tag: 'LIN-57', from_label: 'review', to_label: 'implement', mate_id: 'c_eng',
  bounce: { left: 'review', rounds: 3, limit: 2, note: 'the tests skip the empty state.' }, ...over,
})
const board = { stages: [{ stage: 'implement', mates: [{ mate_id: 'c_eng', label: 'eng', busy: true, run: 'r_57' }, { mate_id: 'c_busy', label: 'eng-3', busy: true, run: 'r_9' }, { mate_id: 'c_eng2', label: 'eng-2', busy: false }] }] }
const debug = (m: string, p: string) => (p.startsWith('/v1/crew/debug') ? board : undefined)
const pills = (el: ParentNode) => [...el.querySelectorAll('.router-pill')].map((b) => b.textContent)

test('a live bounce is C7’s card: heading, the loop in a sentence, and its pills with their keys', async () => {
  const { setPlatformForTests } = await import('../lib/keys.ts')
  setPlatformForTests('mac')
  const older = bounced({ id: 'b0', created_at: 1, text: 'LIN-57 came back to implement · 2nd time' })
  const { bridge } = serve([older, bounced()], debug)
  const { el, done } = await mount(bridge)
  await tick()
  const card = el.querySelector('.router-bounce')!
  expect(card.querySelector('.router-bounce-head')!.textContent).toBe('Bouncing · LIN-57')
  expect(card.querySelector('.router-bounce-dot')).not.toBeNull()
  expect(card.querySelector('.router-bounce-text')!.textContent).toBe('LIN-57 has gone implement → review → implement 3 times. The limit is 2 rounds. review’s last note: the tests skip the empty state.')
  // A free mate of the stage, not the one it keeps coming back to.
  expect(pills(card)).toEqual(['⌥1Open the run', '⌥2Give it to eng-2', '⌥3Pause it'])
  // The older bounce of the run is one line.
  expect(el.querySelectorAll('.router-bounce').length).toBe(1)
  expect(el.querySelector('.router-note.bounce')!.textContent).toContain('2nd time')
  await done()
})

test('Give it to reassigns the run and the card collapses to a line saying so', async () => {
  const { bridge, calls } = serve([bounced()], debug)
  const { el, done } = await mount(bridge)
  await tick()
  await click([...el.querySelectorAll('.router-pill')].find((b) => b.textContent!.includes('Give it to'))!)
  expect(calls).toContainEqual(['POST', '/v1/runs/r_57/reassign', { mate_id: 'c_eng2' }])
  expect(el.querySelector('.router-bounce')).toBeNull()
  expect(el.querySelector('.router-note.bounce')!.textContent).toContain('· Gave it to eng-2')
  await done()
})

test('⌥3 pauses the run: the line says Paused, and Resume lets it go again', async () => {
  const { setPlatformForTests } = await import('../lib/keys.ts')
  setPlatformForTests('mac')
  const { bridge, calls } = serve([bounced()], debug)
  const { el, done } = await mount(bridge)
  await tick()
  const panel = el.querySelector('.router-panel')!
  await act(async () => void panel.dispatchEvent(new KeyboardEvent('keydown', { key: '£', code: 'Digit3', altKey: true, bubbles: true, cancelable: true })))
  await tick()
  expect(calls).toContainEqual(['POST', '/v1/runs/r_57/hold', { held: true }])
  const note = el.querySelector('.router-note.bounce')!
  expect(note.textContent).toContain('· Paused')
  await click(buttonNamed(note, 'Resume'))
  expect(calls).toContainEqual(['POST', '/v1/runs/r_57/hold', { held: false }])
  expect(el.querySelector('.router-note.bounce')!.textContent).toContain('· Resumed')
  expect(buttonNamed(el.querySelector('.router-note.bounce')!, 'Resume')).toBeUndefined()
  await done()
})

test('with no other mate in the stage there is no Give pill, and ⌥2 does nothing; ⌥1 opens the run', async () => {
  const { setPlatformForTests } = await import('../lib/keys.ts')
  setPlatformForTests('mac')
  const { bridge, calls } = serve([bounced({ bounce: undefined })])
  const { el, done } = await mount(bridge)
  await tick()
  const card = el.querySelector('.router-bounce')!
  // An older ttyld sends no facts: its own line is the sentence.
  expect(card.querySelector('.router-bounce-text')!.textContent).toBe('LIN-57 went review → implement 3 times. Limit is 2.')
  expect(pills(card)).toEqual(['⌥1Open the run', '⌥3Pause it'])
  const panel = el.querySelector('.router-panel')!
  const key = (d: string) => act(async () => void panel.dispatchEvent(new KeyboardEvent('keydown', { key: d, code: `Digit${d}`, altKey: true, bubbles: true, cancelable: true })))
  await key('2')
  expect(calls.filter(([m]) => m === 'POST')).toEqual([])
  await key('1')
  expect(calls).toContainEqual(['SHOW', 'crew', 'r_57'])
  await done()
})

test("the header's More menu switches Chat with, in both modes, as Mod+Shift+0 does (R6)", async () => {
  const bridge = { api: () => Promise.resolve({ workspace: 2, messages: [] }), onEvent: () => () => {}, toggleRouterExpand() {}, hideRouter() {} } as unknown as Shell
  const { RouterPanel } = await import('./RouterChat.tsx')
  const el = document.createElement('div')
  document.body.appendChild(el)
  const root = createRoot(el)
  let switched = 0
  const items = () => [...el.querySelectorAll('[role="menuitem"]')].map((b) => b.textContent?.replace(/\s+/g, ' ').trim())
  const open = () => act(async () => (el.querySelector('.router-tools [aria-haspopup]') as HTMLElement).click())
  for (const routerOnly of [false, true]) {
    await act(async () => root.render(createElement(RouterPanel, { bridge, workspace: 2, name: 'ttyl', routerOnly, onChatWith: () => switched++ } as never)))
    await tick()
    await open()
    const first = items()[0]!
    expect(first.startsWith(routerOnly ? 'Mates and Captain' : 'Captain only')).toBe(true)
    // Captain only has no boxes to expand over or hide behind: the switch is its only item.
    expect(items().length).toBe(routerOnly ? 1 : 3)
    await act(async () => (el.querySelector('[role="menuitem"]') as HTMLElement).click())
    expect(items()).toEqual([])
  }
  expect(switched).toBe(2)
  await act(async () => (root.unmount(), el.remove()))
})

test('Code directs one turn to its workspace and late results stay in that workspace', async () => {
  const handlers = new Set<Listener>()
  const posts: string[] = []
  const chats = new Map<number, RouterChatLine[]>()
  const payload = (workspace: number): RouterChat => ({ workspace, messages: chats.get(workspace) ?? [] })
  const card: RouterChatLine = {
    id: 'card-a', coding_turn: 'turn-a', mate_id: 'mate-a', kind: 'coding',
    role: 'router', state: 'running', text: '', tasks: [], created_at: 4,
  }
  const bridge = {
    onEvent: (fn: Listener) => {
      handlers.add(fn)
      return () => { handlers.delete(fn) }
    },
    api: async (method: string, path: string) => {
      if (path === '/v1/workspaces/1/router/coding') {
        posts.push(path)
        chats.set(1, [card])
        return payload(1)
      }
      if (path === '/v1/workspaces/1/router/coding/turn-a/changes') {
        return { turn: 'turn-a', files: [], additions: 0, deletions: 0 }
      }
      const match = path.match(/^\/v1\/workspaces\/(\d+)\/router\/chat$/)
      if (!match) return []
      if (method === 'POST') posts.push(path)
      return payload(Number(match[1]))
    },
  } as unknown as Shell
  const { el, show, done } = await mount(bridge)
  const button = (text: string) => [...el.querySelectorAll('button')].find((item) => item.textContent === text)!
  try {
    await show(1)
    await act(async () => button('Code directly').click())
    expect(button('Code directly').getAttribute('aria-pressed')).toBe('true')
    type(el, 'Edit the tracked file')
    await act(async () => void enter(el))
    expect(posts).toEqual(['/v1/workspaces/1/router/coding'])
    expect(el.textContent).toContain('The Captain is coding…')

    await show(2)
    const result = { ...card, text: 'A completed its edit', state: 'done' }
    chats.set(1, [result])
    await act(async () => {
      for (const handler of handlers) handler({ type: 'router_chat', workspace: 1, message: result })
    })
    expect(el.textContent).not.toContain('A completed its edit')
    expect(el.textContent).not.toContain('The Captain is coding…')
    type(el, 'Where does this stand?')
    await act(async () => void enter(el))
    expect(posts).toEqual(['/v1/workspaces/1/router/coding', '/v1/workspaces/2/router/chat'])

    await show(1)
    expect(el.textContent).toContain('A completed its edit')
    await act(async () => button('Changes').click())
    expect(el.textContent).toContain('This turn changed no files.')
  } finally {
    await done()
  }
})

test('an owner line ttyld holds on its model keeps its place and says it sends itself', async () => {
  const held = {
    id: 'o1',
    role: 'owner',
    text: 'Ship the release notes',
    tasks: [],
    created_at: 1,
    state: 'model_held',
    answer: 'The current Codex connection denied gpt-5.5. Choose another model or the provider default to send this request.',
    attachments: [{ path: '/tmp/notes.md', name: 'notes.md' }],
  }
  const { bridge } = serve([held])
  const { el, done } = await mount(bridge)
  const line = el.querySelector('.router-line.owner')!
  expect(line.querySelector('.router-text')!.textContent).toBe('Ship the release notes')
  // The reason is ttyld's own; the chat adds what happens next.
  expect(line.querySelector('.router-held')!.textContent).toContain('denied gpt-5.5')
  expect(line.querySelector('.router-held')!.textContent).toContain('sends itself')
  // Its file is still attached to the same line: nothing to send again.
  expect(line.textContent).toContain('notes.md')
  await done()
})

test('the delegated conversation reads as its mates’, with each published version on its own chip', async () => {
  // The rows ttyld streams and stores for one delegated run (#1041): the
  // lead's progress and reply, the handoff, what the engineer published and
  // the run's outcome. Two artifacts share the filename `evidence.md`, so a
  // chip or a name in the words must open the version the update named.
  const run = 'r_1'
  const on = { run, run_tag: '#1041', tasks: [] }
  const lead = { ...on, role: 'mate', mate_id: 'c_lead', from_label: '#3 lead' }
  const eng = { ...on, role: 'mate', mate_id: 'c_eng', from_label: '#4 eng' }
  const ref = (version: number) => [{ kind: 'artifact', id: 'a_ev', title: 'Criteria evidence', version, source: 'evidence.md' }]
  const messages = [
    { id: 'o', role: 'owner', text: 'Inspect it', tasks: [], created_at: 1 },
    { id: 'r', role: 'router', text: 'Sent it to triage.', tasks: [], created_at: 2 },
    { ...on, id: 't', role: 'router', kind: 'task', state: 'running', mate_id: 'c_eng', text: 'Inspect delegated work', created_at: 2 },
    { ...lead, id: 'p1', kind: 'status', state: 'progress', text: 'Working: checking the spec', created_at: 3 },
    { ...lead, id: 'm1', text: 'I reviewed the spec.\nHere are the criteria.', created_at: 4 },
    { ...on, id: 'h', role: 'router', kind: 'handoff', from_label: '#3 lead', to_label: 'build', text: '', created_at: 5 },
    { ...eng, id: 'm2', text: 'Criteria evidence', refs: ref(1), created_at: 6 },
    { ...eng, id: 'm3', text: 'Criteria evidence', refs: ref(2), created_at: 7 },
    { ...eng, id: 'm4', text: 'The revised evidence covers both criteria: see evidence.md.', refs: ref(2), created_at: 8 },
    { ...on, id: 's', role: 'router', kind: 'status', state: 'done', text: 'Inspect delegated work: criteria accepted', created_at: 9 },
  ] as unknown as RouterChatLine[]
  const published = { id: 'a_ev', mate_id: 'c_eng', workspace_id: 2, title: 'Criteria evidence', kind: 'doc', name: 'evidence.md', latest: 2, updated_at: 7 }
  // Another mate published a newer artifact under the same filename.
  const newest = { ...published, id: 'a_other', mate_id: 'c_lead', title: 'Spec notes', latest: 9, updated_at: 99 }
  const opened: unknown[] = []
  const byId: Record<string, unknown> = { a_ev: published, a_other: newest }
  const bridge = {
    api: async (_m: string, path: string) => {
      if (path === '/v1/artifacts?workspace=2') return [published, newest]
      const one = path.match(/^\/v1\/artifacts\/([^/?]+)$/)
      if (one) return byId[one[1]!]
      return { workspace: 2, messages }
    },
    // A chip must never hand the file to the machine's app for its type.
    artifactFile: async (id: string, version: number, name: string, action: string) => { opened.push(['artifactFile', id, version, name, action]); return true },
    openArtifact: async (mate: string, a: { id: string; version: number }) => void opened.push([mate, a.id, a.version]),
  } as unknown as Shell
  const { el, done } = await mount(bridge, [
    { id: 'c_lead', number: 3, name: 'lead', workspace: 2, status: 'idle' },
    { id: 'c_eng', number: 4, name: 'eng', workspace: 2, status: 'idle' },
  ])

  // Each mate's words are its own, not the Captain's, and say which run they are on.
  expect([...el.querySelectorAll('.router-line.mate')].map((li) => li.querySelector('.router-from')!.textContent)).toEqual([
    'lead#104100:00',
    'eng#104100:00',
    'eng#104100:00',
    'eng#104100:00',
  ])
  expect([...el.querySelectorAll('.router-line.mate .router-text')].map((p) => p.textContent)).toEqual([
    // One line break inside a reply is a <br>, as markdown renders it, so the
    // break shows on screen without a newline of its own in the text.
    'I reviewed the spec.Here are the criteria.',
    'Criteria evidence',
    'Criteria evidence',
    'The revised evidence covers both criteria: see evidence.md.',
  ])
  // The Captain's own reply keeps the panel's unnamed voice.
  expect(el.querySelector('.router-line.router .router-text')!.textContent).toBe('Sent it to triage.')
  // Progress is one line under the mate's name; the outcome says who closed the run.
  expect(el.querySelector('.router-note.router-progress')!.textContent).toBe('#1041 lead Working: checking the spec00:00')
  expect(el.querySelector('.router-note.done')!.textContent).toBe('#1041 eng Inspect delegated work: criteria accepted00:00')
  // The run is over, so its delegation row is gone, and the conversation stays.
  expect(el.querySelector('.router-delegation')).toBeNull()

  // Both published versions are their own chip, by ID and version.
  const chips = [...el.querySelectorAll<HTMLElement>('.captain-artifact .inline-chip-open')]
  expect(chips.map((chip) => chip.textContent)).toEqual([
    'Criteria evidence#4 eng · evidence.md · v1',
    'Criteria evidence#4 eng · evidence.md · v2',
    'Criteria evidence#4 eng · evidence.md · v2',
  ])
  for (const chip of chips) await act(async () => chip.click())
  // The name in the words opens the version that update published, not the newest artifact of that name.
  const named = [...el.querySelectorAll<HTMLElement>('.router-line.mate .router-text .ref-link')].at(-1)!
  expect(named.textContent).toBe('evidence.md')
  await act(async () => named.click())
  // Every chip opens the preview beside the chat, at its own version, the same
  // way the filename in the words does. No `artifactFile` call: no second app.
  expect(opened).toEqual([
    ['c_eng', 'a_ev', 1],
    ['c_eng', 'a_ev', 2],
    ['c_eng', 'a_ev', 2],
    ['c_eng', 'a_ev', 2],
  ])
  await done()
})

test('a pinned artifact the workspace list hasn’t got stays plain text, not another artifact of that name', async () => {
  // The update named `a_ev`, which this workspace's list doesn't carry (yet).
  // Another mate's `evidence.md` is newer, and is not what the line meant.
  const opened: unknown[] = []
  const other = { id: 'a_other', mate_id: 'c_lead', workspace_id: 2, title: 'Spec notes', kind: 'doc', name: 'evidence.md', latest: 9, updated_at: 99 }
  const messages = [
    { id: 'o', role: 'owner', text: 'Where is it?', tasks: [], created_at: 1 },
    {
      id: 'm1', role: 'mate', mate_id: 'c_eng', from_label: '#4 eng', run: 'r_1', run_tag: '#1041', tasks: [], created_at: 2,
      text: 'The revised evidence covers both criteria: see evidence.md.',
      refs: [{ kind: 'artifact', id: 'a_ev', title: 'Criteria evidence', version: 2, source: 'evidence.md' }],
    },
  ] as unknown as RouterChatLine[]
  const bridge = {
    api: async (_m: string, path: string) => (path === '/v1/artifacts?workspace=2' ? [other] : { workspace: 2, messages }),
    openArtifact: async (mate: string, a: { id: string }) => void opened.push([mate, a.id]),
  } as unknown as Shell
  const { el, done } = await mount(bridge, [{ id: 'c_eng', number: 4, name: 'eng', workspace: 2, status: 'idle' }])
  const words = el.querySelector('.router-line.mate .router-text')!
  expect(words.querySelector('.ref-link')).toBeNull()
  expect(words.querySelector('code')!.textContent).toBe('evidence.md')
  expect(opened).toEqual([])
  await done()
})

test('the work strip counts this workspace only, not another project’s mates and approvals', async () => {
  // Window hands every workspace's mates and helpers down, and the daemon's
  // approvals are app-wide; the strip must narrow both or workspace 2's
  // Captain reports workspace 3's work as its own.
  const bridge = { api: () => Promise.resolve({ workspace: 2, messages: [] }), onEvent: () => () => {} } as unknown as Shell
  const { RouterPanel } = await import('./RouterChat.tsx')
  const el = document.createElement('div')
  document.body.appendChild(el)
  const root = createRoot(el)
  const here = { id: 'c_here', number: 4, name: 'eng', status: 'waiting', slot: 1, unread: 0, workspace: 2 }
  const away = { id: 'c_away', number: 9, name: 'other', status: 'error', status_note: 'Hit a problem', slot: 2, unread: 0, workspace: 3 }
  const state = {
    mates: [here, away],
    helpers: [],
    approvals: [{ id: 'ap_away', mate_id: 'c_away', tool_name: 'Write', description: 'Edit a file', created_at: 1 }],
  }
  await act(async () => root.render(createElement(RouterPanel, { bridge, workspace: 2, mates: [here, away], state } as never)))
  await tick()
  // Nothing from workspace 3: no "needs you" count, and no row naming it.
  const strip = el.querySelector('.captain-work')
  expect(strip?.textContent ?? '').not.toContain('other')
  expect(strip?.textContent ?? '').not.toContain('needs you')
  expect(strip?.textContent ?? '').not.toContain('need you')
  await act(async () => (root.unmount(), el.remove()))
})
