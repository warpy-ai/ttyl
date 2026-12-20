import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, beforeAll, beforeEach, expect, test } from 'bun:test'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import type { Shell } from '../lib/bridge.ts'

// The router panel matches a mate's panel (#915): expand over the others,
// the slim merge card for a set, files on the line, and only the commands
// that work without a mate.

beforeAll(() => {
  GlobalRegistrator.register({ url: 'http://localhost:5173/' })
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})
afterAll(() => GlobalRegistrator.unregister())

const tick = () => act(async () => void (await new Promise((r) => setTimeout(r, 10))))
const propsOf = (el: Element) => Object.entries(el).find(([k]) => k.startsWith('__reactProps$'))![1] as Record<string, (e: unknown) => unknown>

type Call = [string, string, unknown]
const drops: ((ev: { kind: 'over' | 'drop' | 'leave'; paths: string[]; x?: number; y?: number }) => void)[] = []
function make(extra: Record<string, unknown> = {}, messages: unknown[] = []) {
  const calls: Call[] = []
  const bridge = {
    api: async (m: string, path: string, body?: unknown) => {
      calls.push([m, path, body])
      if (m === 'GET' && path.endsWith('/router/chat')) return { workspace: 2, messages }
      if (m === 'GET' && path === '/v1/router') return { pick: null }
      if (m === 'POST' && path.endsWith('/router/chat')) return { workspace: 2, messages: [...messages, { id: 'o', role: 'owner', text: (body as { text: string }).text, tasks: [], created_at: Date.now() }] }
      return undefined
    },
    onEvent: () => () => {},
    onFileDrop: (cb: (typeof drops)[number]) => (drops.push(cb), () => void drops.splice(drops.indexOf(cb), 1)),
    onSnapshot: () => () => {},
    toggleRouterExpand: () => void calls.push(['expand', '', undefined]),
    hideRouter: () => void calls.push(['hide', '', undefined]),
    openUrl: () => {},
    ...extra,
  } as unknown as Shell
  return { bridge, calls }
}

/** A drop with no known place goes to the focused panel: the caret is in the Captain's line. */
const focusLine = (el: HTMLElement) => act(async () => void el.querySelector('textarea')!.focus())

async function mount(bridge: Shell, props: Record<string, unknown> = {}) {
  const { RouterPanel } = await import('./RouterChat.tsx')
  const el = document.createElement('div')
  document.body.appendChild(el)
  const root = createRoot(el)
  await act(async () => root.render(createElement(RouterPanel, { bridge, workspace: 2, name: 'ttyl', ...props } as never)))
  await tick()
  return { el, rerender: (p: Record<string, unknown>) => act(async () => root.render(createElement(RouterPanel, { bridge, workspace: 2, name: 'ttyl', ...p } as never))), done: () => act(async () => (root.unmount(), el.remove())) }
}

beforeEach(async () => {
  ;(await import('./RouterComposer.tsx')).forgetRouterDrafts()
})

test('expand: the header button, the menu item, a double-click on the header and Mod+Shift+E toggle it', async () => {
  const { bridge, calls } = make()
  const { el, rerender, done } = await mount(bridge)
  const expands = () => calls.filter((c) => c[0] === 'expand').length
  const btn = el.querySelector<HTMLButtonElement>('.router-expand')!
  expect(btn.getAttribute('aria-label')).toBe('Expand over the others')
  expect(btn.getAttribute('aria-pressed')).toBe('false')
  await act(async () => btn.click())
  expect(expands()).toBe(1)
  // The ⋯ menu says the same, and hides the panel.
  await act(async () => el.querySelector<HTMLButtonElement>('.header-menu > button')!.click())
  const items = [...el.querySelectorAll('[role="menuitem"]')]
  expect(items.map((i) => i.textContent)).toEqual(expect.arrayContaining([expect.stringContaining('Expand over the others'), expect.stringContaining('Hide the Captain')]))
  await act(async () => (items[0] as HTMLElement).click())
  expect(expands()).toBe(2)
  // Double-click on the header (not on a button).
  const head = el.querySelector('.router-head')!
  await act(async () => void propsOf(head).onMouseDown!({ detail: 2, target: head }))
  expect(expands()).toBe(3)
  await act(async () => void propsOf(head).onMouseDown!({ detail: 1, target: head }))
  expect(expands()).toBe(3)
  // The key, from inside the panel (Mod is ⌘ on a Mac, Ctrl elsewhere).
  const mod = /Mac|iPhone|iPad/.test(navigator.platform) ? { metaKey: true } : { ctrlKey: true }
  await act(async () => void el.querySelector('.router-panel')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'E', code: 'KeyE', shiftKey: true, ...mod, bubbles: true, cancelable: true })))
  expect(expands()).toBe(4)
  // Expanded: the button says how to go back.
  await rerender({ expanded: true })
  expect(el.querySelector('.router-panel')!.classList.contains('expanded')).toBe(true)
  expect(el.querySelector('.router-expand')!.getAttribute('aria-label')).toBe('Back to its place')
  expect(el.querySelector('.router-expand')!.getAttribute('aria-pressed')).toBe('true')
  await done()
})

test('Captain only has no other panels to expand over: no button, no menu', async () => {
  const { bridge } = make()
  const { el, done } = await mount(bridge, { routerOnly: true })
  expect(el.querySelector('.router-expand')).toBeNull()
  expect(el.querySelector('.header-menu')).toBeNull()
  await done()
})

const SET = {
  id: 'm1',
  mate_id: 'c_rev',
  repo: 'acme/web',
  number: 57,
  url: 'https://x/57',
  summary: 'CSV export',
  state: 'open',
  created_at: 3,
  title: 'Export CSV on reports',
  set: [
    { repo: 'acme/api', number: 31, url: 'https://x/31', title: 'CSV endpoint', state: 'open', green: false },
    { repo: 'acme/web', number: 57, url: 'https://x/57', title: 'Export CSV', state: 'open', green: true },
  ],
}

test('a merge set draws the slim card: the PR list, one method line, one row of actions', async () => {
  const posts: unknown[] = []
  const { bridge } = make({ api: async (m: string, p: string, b?: unknown) => (m === 'POST' && p.startsWith('/v1/merges') ? void posts.push([p, b]) : p.endsWith('/router/chat') ? { workspace: 2, messages: [] } : { pick: null }) })
  const { el, done } = await mount(bridge, { merges: [SET], mates: [{ id: 'c_rev', number: 3, name: 'review', status: 'running', slot: 2, unread: 0 }] })
  const card = el.querySelector('.router-merge .merge-card.slim')!
  expect(card).not.toBeNull()
  expect(card.querySelector('.merge-card .actions')).toBeNull()
  expect(card.querySelectorAll('.merge-set li').length).toBe(2)
  expect(card.querySelectorAll('.slim-line select').length).toBe(1)
  // One row of three: the set's own primary, Not yet, the diff. The other choices sit on a quiet line.
  expect([...card.querySelectorAll('.slim-actions .btn')].map((b) => b.textContent)).toEqual(['Wait until all are green', 'Not yet', 'Open the diff'])
  expect([...card.querySelectorAll('.slim-more .btn')].map((b) => b.textContent)).toEqual(['Merge the green ones now', 'Merge all anyway'])
  await act(async () => ([...card.querySelectorAll('.slim-more .btn')][0] as HTMLElement).click())
  expect(posts).toEqual([['/v1/merges/m1', { action: 'merge', method: 'merge', scope: 'green' }]])
  await done()
})

test('a set that is all green merges all of it from the primary; a single PR keeps its slim card', async () => {
  const green = { ...SET, set: SET.set.map((p) => ({ ...p, green: true })) }
  const { bridge } = make()
  const mates = [{ id: 'c_rev', number: 3, name: 'review', status: 'running', slot: 2, unread: 0 }]
  const a = await mount(bridge, { merges: [green], mates })
  expect([...a.el.querySelectorAll('.slim-actions .btn')].map((b) => b.textContent)).toEqual(['Merge all 2', 'Not yet', 'Open the diff'])
  expect(a.el.querySelector('.slim-more')).toBeNull()
  await a.done()
  const { set: _s, ...single } = SET
  const b = await mount(bridge, { merges: [single], mates })
  expect([...b.el.querySelectorAll('.slim-actions .btn')].map((x) => x.textContent)).toEqual(['Merge', 'Not yet', 'Open the diff'])
  expect(b.el.querySelector('.merge-set')).toBeNull()
  await b.done()
})

test('files on the line: a drop attaches a chip, and the send carries {text, attachments:[{path}]}', async () => {
  const { bridge, calls } = make()
  const { el, done } = await mount(bridge)
  await focusLine(el)
  await act(async () => void drops.forEach((cb) => cb({ kind: 'drop', paths: ['/Users/me/shot.png', '/Users/me/notes.md'] })))
  const chips = [...el.querySelectorAll('.router-compose .inline-chip')]
  expect(chips.map((c) => c.className)).toEqual(['inline-chip image', 'inline-chip file'])
  expect(el.querySelector('.router-compose .inline-plus')).not.toBeNull()
  const ta = el.querySelector('textarea')!
  await act(async () => void propsOf(ta).onChange!({ target: { value: 'what is wrong here?' } }))
  await act(async () => el.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
  expect(calls.filter((c) => c[0] === 'POST' && c[1].endsWith('/router/chat'))).toEqual([['POST', '/v1/workspaces/2/router/chat', { text: 'what is wrong here?', attachments: [{ path: '/Users/me/shot.png' }, { path: '/Users/me/notes.md' }] }]])
  // Sent: the chips are gone from the line.
  expect(el.querySelectorAll('.router-compose .inline-chip').length).toBe(0)
  await done()
})

test('an attachment alone sends, and a failed call gives the files back', async () => {
  const { bridge, calls } = make({ api: async (m: string, p: string, b?: unknown) => (m === 'POST' ? Promise.reject(new Error('no crew')) : p.endsWith('/router/chat') ? { workspace: 2, messages: [] } : { pick: null }) })
  const { el, done } = await mount(bridge)
  await focusLine(el)
  await act(async () => void drops.forEach((cb) => cb({ kind: 'drop', paths: ['/Users/me/shot.png'] })))
  await act(async () => el.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
  await tick()
  expect(calls.length).toBe(0)
  expect(el.querySelectorAll('.router-compose .inline-chip').length).toBe(1)
  await done()
})

test('a draft with files survives a remount, and an owner line shows its attachments as chips', async () => {
  const { bridge } = make({}, [{ id: 'a', role: 'owner', text: 'see this', tasks: [], created_at: 1, attachments: [{ path: '/up/shot.png' }, { path: '/up/spec.pdf', name: 'spec.pdf', kind: 'file', size: 2048 }] }])
  const a = await mount(bridge)
  const chips = [...a.el.querySelectorAll('.router-line.owner .inline-chip')]
  expect(chips.map((c) => c.className)).toEqual(['inline-chip image', 'inline-chip file'])
  expect(chips[1]!.textContent).toContain('spec.pdf')
  await focusLine(a.el)
  await act(async () => void drops.forEach((cb) => cb({ kind: 'drop', paths: ['/Users/me/keep.png'] })))
  await act(async () => void propsOf(a.el.querySelector('textarea')!).onChange!({ target: { value: 'half typed' } }))
  await a.done()
  const b = await mount(bridge)
  expect(b.el.querySelector('textarea')!.value).toBe('half typed')
  expect(b.el.querySelectorAll('.router-compose .inline-chip').length).toBe(1)
  await b.done()
})

test('slash: commands that need a mate are left out of the router menu and refused if typed', async () => {
  const { registerSource } = await import('../lib/commands.ts')
  const off = registerSource('router-test', () => [{ name: 'ping', description: 'Says pong', source: 'router-test', run: () => ({ note: 'pong' }) }])
  const { bridge } = make()
  const { el, done } = await mount(bridge)
  const ta = el.querySelector('textarea')!
  await act(async () => void propsOf(ta).onChange!({ target: { value: '/' } }))
  const rows = () => [...el.querySelectorAll('.slash-menu .row .mono:first-child')].map((r) => r.textContent)
  expect(rows()).toEqual(expect.arrayContaining(['/ping', '/model']))
  for (const gone of ['/stop', '/clear', '/rename', '/branch', '/helper', '/view']) expect(rows()).not.toContain(gone)
  await act(async () => void propsOf(ta).onChange!({ target: { value: '/stop' } }))
  await act(async () => el.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
  expect(el.querySelector('.router-compose .inline-error')!.textContent).toContain('acts on a mate')
  off()
  await done()
})
