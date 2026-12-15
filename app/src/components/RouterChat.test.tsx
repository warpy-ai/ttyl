import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import type { Shell } from '../lib/bridge.ts'

// The router panel (#663): the owner's line shows at once with the router
// thinking, the answer replaces it; a failed call says why and gives the
// words back. Typed lines draw as delegation rows that follow their run in
// place, one-line finish notes and answers that name their mate.

beforeAll(() => {
  GlobalRegistrator.register({ url: 'http://localhost:5173/' })
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})
afterAll(() => GlobalRegistrator.unregister())

const tick = () => act(async () => void (await new Promise((r) => setTimeout(r, 10))))

type Listener = (ev: unknown) => void
async function mount(bridge: Shell, mates: unknown[] = []) {
  const b = bridge as unknown as { onEvent?: (cb: Listener) => () => void }
  b.onEvent ??= () => () => {}
  const { RouterPanel } = await import('./RouterChat.tsx')
  const el = document.createElement('div')
  document.body.appendChild(el)
  const root = createRoot(el)
  await act(async () => root.render(createElement(RouterPanel, { bridge, workspace: 2, name: 'ttyl', mates } as never)))
  await tick()
  return { el, done: () => act(async () => (root.unmount(), el.remove())) }
}

/** happy-dom fires no React onChange for a textarea: call the prop directly. */
function type(el: HTMLElement, value: string) {
  const ta = el.querySelector('textarea')!
  const key = Object.keys(ta).find((k) => k.startsWith('__reactProps$'))!
  act(() => (ta as unknown as Record<string, { onChange: (e: unknown) => void }>)[key].onChange({ target: { value } }))
}

const texts = (el: HTMLElement) => [...el.querySelectorAll('.router-line .router-text')].map((p) => p.textContent)

test('says a line: shows it at once, then the router answer', async () => {
  let answer!: (v: unknown) => void
  const calls: [string, string, unknown][] = []
  const bridge = {
    api: (m: string, path: string, body?: unknown) => {
      calls.push([m, path, body])
      if (m === 'GET') return Promise.resolve({ workspace: 2, messages: [] })
      return new Promise((r) => (answer = r))
    },
  } as unknown as Shell
  const { el, done } = await mount(bridge)
  expect(el.textContent).toContain('Ask the router for work')
  type(el, '  where is the dock fix? ')
  await act(async () => el.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
  expect(calls.filter((c) => c[0] === 'POST')).toEqual([['POST', '/v1/workspaces/2/router/chat', { text: 'where is the dock fix?' }]])
  expect(texts(el)).toEqual(['where is the dock fix?'])
  expect(el.textContent).toContain('The router is thinking…')
  expect(el.querySelector('textarea')!.value).toBe('')
  await act(async () =>
    answer({
      workspace: 2,
      messages: [
        { id: 'a', role: 'owner', text: 'where is the dock fix?', tasks: [], created_at: 1 },
        { id: 'b', role: 'router', text: 'r_x is in review.', tasks: [], created_at: 2 },
      ],
    }),
  )
  await tick()
  expect(texts(el)).toEqual(['where is the dock fix?', 'r_x is in review.'])
  expect(el.textContent).not.toContain('thinking')
  await done()
})

test('a failed call shows the error and gives the words back', async () => {
  const bridge = {
    api: (m: string) => (m === 'GET' ? Promise.resolve({ workspace: 2, messages: [] }) : Promise.reject(new Error('workspace 2 has no crew'))),
  } as unknown as Shell
  const { el, done } = await mount(bridge)
  type(el, 'ship it')
  await act(async () => el.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
  await tick()
  expect(el.querySelector('.router-error')!.textContent).toBe('workspace 2 has no crew')
  expect(el.querySelector('textarea')!.value).toBe('ship it')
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
  await act(async () => el.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
  await tick()
  await act(async () => load({ workspace: 2, messages: [{ id: 'o', role: 'router', text: 'older', tasks: [], created_at: 1 }] }))
  await tick()
  expect(texts(el)).toEqual(['newer'])
  await done()
})

test('typed lines: a delegation row follows its run in place, then its finish note takes over', async () => {
  let emit!: Listener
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
    onEvent: (cb: Listener) => ((emit = cb), () => {}),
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
  expect(el.querySelector('.router-note')!.textContent).toContain('abc123 Rate limit the share endpoint: #640 merged')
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
  let emit!: Listener
  const bridge = {
    api: (m: string) => (m === 'GET' ? Promise.resolve({ workspace: 2, messages: [] }) : new Promise(() => {})),
    onEvent: (cb: Listener) => ((emit = cb), () => {}),
  } as unknown as Shell
  const { el, done } = await mount(bridge)
  type(el, 'ship it')
  await act(async () => el.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
  await act(async () => emit({ type: 'router_chat', workspace: 2, message: { id: 'o', role: 'owner', text: 'ship it', tasks: [], created_at: Date.now() } }))
  expect(texts(el)).toEqual(['ship it'])
  expect(el.textContent).toContain('The router is thinking…')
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
  expect(cards[1]!.querySelector('button')).toBeNull()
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

test('a blocked fanout is an amber card: the runs it waits on, three decisions, then the outcome', async () => {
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
  expect([...c.querySelectorAll('.router-wait')].map((w) => w.textContent)).toEqual(['def456Add the tableFailed', 'def457Add the routeDone'])
  expect([...c.querySelectorAll('.router-actions button')].map((b) => b.textContent)).toEqual(['Retry', 'Continue', 'Cancel'])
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

test('the input carries the router model picker: Auto until you pick, a pick saves to /v1/router', async () => {
  const calls: [string, string, unknown][] = []
  const bridge = {
    api: (m: string, p: string, body?: unknown) => {
      calls.push([m, p, body])
      if (p === '/v1/router') return Promise.resolve({ pick: { agent: 'claude', model: 'haiku' }, auto: null, answer_ms: {}, ask: false })
      if (p === '/v1/agents') return Promise.resolve([])
      return Promise.resolve({ workspace: 2, messages: [] })
    },
  } as unknown as Shell
  const { el, done } = await mount(bridge)
  expect(el.querySelector('.router-compose .router-model')).not.toBeNull()
  expect(el.querySelector('.router-compose .mp-chip')!.textContent).toContain('haiku')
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
})
