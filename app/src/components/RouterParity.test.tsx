import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, beforeAll, beforeEach, expect, test } from 'bun:test'
import { act, createElement } from 'react'
import { createRoot, isolate } from '../lib/testing.ts'
import type { Shell } from '../lib/bridge.ts'

// The router panel matches a mate's panel (#915): expand over the others,
// the slim merge card for a set, files on the line, and only the commands
// that work without a mate.

beforeAll(() => {
  GlobalRegistrator.register({ url: 'http://localhost:5173/' })
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})
afterAll(() => GlobalRegistrator.unregister())
isolate()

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

/** Enter in the panel's line sends, as in a mate's box. */
const enter = (el: HTMLElement) => {
  const ta = el.querySelector('textarea')!
  ta.focus()
  return ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }))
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
  ;(await import('../views/InlineComposer.tsx')).forgetDrafts()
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
  const chips = [...el.querySelectorAll('.inline-composer .inline-chip')]
  expect(chips.map((c) => c.className)).toEqual(['inline-chip image', 'inline-chip file'])
  expect(el.querySelector('.inline-composer .inline-plus')).not.toBeNull()
  const ta = el.querySelector('textarea')!
  await act(async () => void propsOf(ta).onChange!({ target: { value: 'what is wrong here?' } }))
  await act(async () => void enter(el))
  expect(calls.filter((c) => c[0] === 'POST' && c[1].endsWith('/router/chat'))).toEqual([['POST', '/v1/workspaces/2/router/chat', { text: 'what is wrong here?', client_turn: expect.any(String), attachments: [{ path: '/Users/me/shot.png' }, { path: '/Users/me/notes.md' }] }]])
  // Sent: the chips are gone from the line.
  expect(el.querySelectorAll('.inline-composer .inline-chip').length).toBe(0)
  await done()
})

test('an attachment alone sends, and a failed call gives the files back', async () => {
  const { bridge, calls } = make({ api: async (m: string, p: string, b?: unknown) => (m === 'POST' ? Promise.reject(new Error('no crew')) : p.endsWith('/router/chat') ? { workspace: 2, messages: [] } : { pick: null }) })
  const { el, done } = await mount(bridge)
  await focusLine(el)
  await act(async () => void drops.forEach((cb) => cb({ kind: 'drop', paths: ['/Users/me/shot.png'] })))
  await act(async () => void enter(el))
  await tick()
  expect(calls.length).toBe(0)
  expect(el.querySelectorAll('.inline-composer .inline-chip').length).toBe(1)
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
  expect(b.el.querySelectorAll('.inline-composer .inline-chip').length).toBe(1)
  await b.done()
})

test.each([false, true])('a delayed failed send merges with the newer draft (mounted at failure: %s)', async (mounted) => {
  let reject!: (error: Error) => void
  const pending = new Promise<never>((_, fail) => { reject = fail })
  let latest = 2
  const posts: unknown[] = []
  const { bridge } = make({ api: async (method: string, path: string, body?: unknown) => {
    if (path === '/v1/artifacts?workspace=2') return [{ id: 'a_spec', workspace_id: 2, title: 'Spec', name: 'spec.md', latest }]
    if (method === 'POST' && path.endsWith('/router/chat')) {
      posts.push(body)
      if (posts.length === 1) return pending
    }
    return path.endsWith('/router/chat') ? { workspace: 2, messages: [] } : { pick: null }
  } })
  const prepare = async (el: HTMLElement, text: string, file: string) => {
    await focusLine(el)
    await act(async () => void drops.forEach((cb) => cb({ kind: 'drop', paths: ['/up/shared.md', file] })))
    const query = `${text} #Spec`
    await act(async () => void propsOf(el.querySelector('textarea')!).onChange!({ target: { value: query, selectionStart: query.length } }))
    await tick()
    await act(async () => el.querySelector<HTMLElement>('.captain-reference-menu [role="option"]')!.click())
    await act(async () => void propsOf(el.querySelector('textarea')!).onChange!({ target: { value: text, selectionStart: text.length } }))
  }

  const first = await mount(bridge)
  await prepare(first.el, 'first draft', '/up/first.md')
  await act(async () => void enter(first.el))
  expect(posts).toHaveLength(1)
  expect(first.el.querySelector('textarea')!.value).toBe('')
  await first.done()

  latest = 3
  const newer = await mount(bridge)
  await prepare(newer.el, 'newer edit', '/up/newer.md')
  if (!mounted) await newer.done()
  await act(async () => reject(new Error('offline')))
  const restored = mounted ? newer : await mount(bridge)
  expect(restored.el.querySelector('textarea')!.value).toBe('first draft\nnewer edit')
  await act(async () => void enter(restored.el))
  expect(posts.at(-1)).toEqual({
    client_turn: expect.any(String),
    text: 'first draft\nnewer edit',
    attachments: ['/up/shared.md', '/up/first.md', '/up/newer.md'].map((path) => ({ path })),
    artifacts: [2, 3].map((version) => ({ id: 'a_spec', version })),
  })
  await restored.done()
})

test('owner HTTPS links open the exact target with prose punctuation outside', async () => {
  const opened: string[] = []
  const targets = ['https://example.com/doc?x=1#ready', 'https://example.com/Guide_(draft)']
  const text = `See (${targets[0]}). Also [${targets[1]}].`
  const { bridge } = make({ openUrl: async (url: string) => void opened.push(url) }, [{ id: 'a', role: 'owner', text, tasks: [], created_at: 1 }])
  const { el, done } = await mount(bridge)
  const message = el.querySelector('.router-line.owner .router-text')!
  const links = [...message.querySelectorAll('a')]
  expect(message.textContent).toBe(text)
  expect(links.map((link) => link.textContent)).toEqual(targets)
  expect(links.map((link) => link.getAttribute('href'))).toEqual(targets)
  for (const link of links) await act(async () => link.click())
  expect(opened).toEqual(targets)
  await done()
})

test('Captain previews distinct draft URLs and sends the original text', async () => {
  const posts: unknown[] = []
  const { bridge } = make({ api: async (method: string, path: string, body?: unknown) => {
    if (method === 'POST' && path.endsWith('/router/chat')) posts.push(body)
    return path.endsWith('/router/chat') ? { workspace: 2, messages: [] } : { pick: null }
  } })
  const { el, done } = await mount(bridge)
  const url = 'https://example.com/Guide_(draft)?q=risks%20only#ready'
  const text = `Read (${url}). Then ${url} and http://localhost:3000/docs.`
  const textarea = el.querySelector('textarea')!
  await act(async () => void propsOf(textarea).onChange!({ target: { value: text, selectionStart: text.length } }))
  const previews = [...el.querySelectorAll('.captain-url')]
  expect(previews.map((preview) => preview.getAttribute('title'))).toEqual([url, 'http://localhost:3000/docs'])
  await act(async () => void enter(el))
  expect(posts).toEqual([{ text, client_turn: expect.any(String) }])
  expect(el.querySelector('.captain-url')).toBeNull()
  await done()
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
  await act(async () => void enter(el))
  expect(el.querySelector('.inline-composer .inline-error')!.textContent).toContain('acts on a mate')
  off()
  await done()
})

/** A line's markup as its tags and classes, text left out. */
const shape = (el: Element): string => `${el.tagName.toLowerCase()}.${[...el.classList].sort().join('.')}(${[...el.children].map(shape).join(',')})`

test("one panel input: the Captain's line is a mate's line, with its picker in the panel's corner", async () => {
  const { bridge } = make({ onQuote: () => () => {}, setWorkspace: () => {}, showManage: async () => {} })
  const { el, done } = await mount(bridge)
  const captain = el.querySelector('.inline-composer[data-composer="router"]')!
  expect(el.querySelector('.router-compose, .router-foot')).toBeNull()
  expect(captain.querySelector('textarea')!.placeholder).toBe('Ask the Captain')
  // The same markup as a mate's box line, empty and typed in (the key hints included).
  const { InlineComposer } = await import('../views/InlineComposer.tsx')
  const box = document.createElement('div')
  document.body.appendChild(box)
  const root = createRoot(box)
  const mate = { id: 'c_eng', number: 1, name: 'eng', status: 'waiting', slot: 1, unread: 0 }
  await act(async () => root.render(createElement(InlineComposer, { bridge, mate, working: false } as never)))
  const line = box.querySelector('.inline-composer')!
  expect(shape(captain)).toBe(shape(line))
  for (const l of [captain, line]) await act(async () => void propsOf(l.querySelector('textarea')!).onChange!({ target: { value: 'hi' } }))
  expect(shape(captain)).toBe(shape(line))
  expect(captain.querySelector('.inline-keys')!.textContent).toBe(line.querySelector('.inline-keys')!.textContent)
  // The picker sits in the corner a box keeps for its mate's model, outside the line.
  expect(captain.querySelector('.model-corner')).toBeNull()
  expect(el.querySelector('.router-main > .box-meta > .panel-corner > .model-corner .mp-chip')!.textContent).toContain('Fast model · Auto')
  // The mic sits just left of the picker, in both corners.
  expect([...el.querySelector('.panel-corner')!.children].map((c) => c.className)).toEqual(['panel-mic off', 'model-corner'])
  await act(async () => root.unmount())
  box.remove()
  await done()
})

test('focus: the panel wears the ring while it has the keyboard and tells the window, as a box does', async () => {
  const { bridge } = make()
  const keys: boolean[] = []
  const { el, done } = await mount(bridge, { onKeys: (k: boolean) => keys.push(k) })
  const panel = el.querySelector('.router-panel')!
  expect(panel.classList.contains('focused')).toBe(false)
  await focusLine(el)
  expect(panel.classList.contains('focused')).toBe(true)
  await act(async () => void el.querySelector('textarea')!.blur())
  expect(panel.classList.contains('focused')).toBe(false)
  expect(keys).toEqual([false, true, false])
  // A stray key typed in the panel lands in its line, as a box's does (lib/typing.ts).
  const { TYPE_EVENT } = await import('../lib/typing.ts')
  await act(async () => void window.dispatchEvent(new CustomEvent(TYPE_EVENT, { detail: { id: 'router', text: 'w' } })))
  expect(el.querySelector('textarea')!.value).toBe('w')
  await done()
})

test('a click anywhere on the panel focuses it, as a click on a box does; a control keeps its click', async () => {
  const { bridge } = make({}, [{ id: 'b', role: 'router', text: 'r_x is in review.', tasks: [], created_at: 2 }])
  const keys: boolean[] = []
  const { el, done } = await mount(bridge, { onKeys: (k: boolean) => keys.push(k) })
  const panel = el.querySelector<HTMLElement>('.router-panel')!
  const down = (at: Element) => act(async () => void at.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 })))
  // A control: the panel doesn't take the keyboard from it.
  await down(el.querySelector('.router-expand')!)
  expect(document.activeElement).not.toBe(panel)
  // The transcript: the panel has the keyboard and wears the ring.
  await down(el.querySelector('.router-lines .router-text')!)
  expect(document.activeElement).toBe(panel)
  expect(panel.classList.contains('focused')).toBe(true)
  expect(keys.at(-1)).toBe(true)
  // What you type then lands in its line (lib/typing.ts, views/Window.tsx).
  const { TYPE_EVENT } = await import('../lib/typing.ts')
  await act(async () => void window.dispatchEvent(new CustomEvent(TYPE_EVENT, { detail: { id: 'router', text: 'o' } })))
  expect(el.querySelector('textarea')!.value).toBe('o')
  expect(document.activeElement).toBe(el.querySelector('textarea'))
  expect(panel.classList.contains('focused')).toBe(true)
  await done()
})

/** A bridge whose voice the test drives: its mode, the push-to-talk calls, and the events. */
function voiced(mode: 'off' | 'push_to_talk', extra: Record<string, unknown> = {}) {
  const ptt: boolean[] = []
  let emit: (ev: unknown) => void = () => {}
  const made = make({
    voiceState: async () => ({ mode, live: false }),
    onVoice: (cb: (ev: unknown) => void) => ((emit = cb), () => {}),
    voicePtt: async (down: boolean) => void ptt.push(down),
    ...extra,
  })
  return { ...made, ptt, emit: (ev: unknown) => act(async () => emit(ev)) }
}
const mic = (el: Element) => el.querySelector<HTMLButtonElement>('.panel-mic')!
const press = (b: HTMLButtonElement) => act(async () => void propsOf(b).onPointerDown!({ button: 0, pointerId: 1, currentTarget: b }))
const lift = (b: HTMLButtonElement) => act(async () => void propsOf(b).onPointerUp!({}))

test("the mic: a click listens, the next stops, and the words land in the Captain's own line and send", async () => {
  ;(await import('../lib/panelVoice.ts')).forgetPanelVoice()
  const v = voiced('push_to_talk')
  const { el, done } = await mount(v.bridge)
  await tick()
  const b = mic(el)
  expect(b.className).toBe('panel-mic')
  await press(b)
  await lift(b)
  // A click: still listening, the orb and what it hears in the line.
  expect(v.ptt).toEqual([true])
  expect(b.getAttribute('aria-pressed')).toBe('true')
  expect(el.querySelector('.inline-line.hearing .listening .partial')!.textContent).toBe('Listening…')
  await v.emit({ kind: 'partial', text: 'what is' })
  expect(el.querySelector('.inline-line .listening .partial')!.textContent).toBe('what is')
  await press(b)
  expect(v.ptt).toEqual([true, false])
  expect(el.querySelector('.inline-line .listening .partial')!.textContent).toBe('Transcribing on this Mac…')
  await v.emit({ kind: 'final', text: 'what is blocked?', mode: 'push_to_talk' })
  expect(el.querySelector('textarea')!.value).toBe('what is blocked?')
  expect(el.querySelector('.inline-line .sendbar')).not.toBeNull()
  // After the bar's send window it says it to the Captain.
  await act(async () => void (await new Promise((r) => setTimeout(r, 700))))
  expect(v.calls.filter((c) => c[0] === 'POST')).toEqual([['POST', '/v1/workspaces/2/router/chat', { text: 'what is blocked?', client_turn: expect.any(String) }]])
  await done()
})

test('the mic: Esc while it listens lands nothing; Esc in the send window takes the words back out', async () => {
  ;(await import('../lib/panelVoice.ts')).forgetPanelVoice()
  const v = voiced('push_to_talk')
  const { el, done } = await mount(v.bridge)
  await tick()
  const ta = () => el.querySelector('textarea')!
  const esc = () => act(async () => void ta().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true })))
  await press(mic(el))
  await esc()
  expect(v.ptt).toEqual([true, false])
  expect(el.querySelector('.listening')).toBeNull()
  await v.emit({ kind: 'final', text: 'never mind', mode: 'push_to_talk' })
  expect(ta().value).toBe('')
  // Typed first, then spoken: Esc in the send window leaves what you typed.
  await act(async () => void propsOf(ta()).onChange!({ target: { value: 'and' } }))
  await act(async () => void (await new Promise((r) => setTimeout(r, 600))))
  await press(mic(el))
  await press(mic(el))
  await v.emit({ kind: 'final', text: 'the dock fix', mode: 'push_to_talk' })
  expect(ta().value).toBe('and the dock fix')
  await esc()
  expect(ta().value).toBe('and')
  await act(async () => void (await new Promise((r) => setTimeout(r, 700))))
  expect(v.calls.filter((c) => c[0] === 'POST')).toEqual([])
  await done()
})

test('the mic with voice off: dimmed, says where to turn it on, and records nothing', async () => {
  ;(await import('../lib/panelVoice.ts')).forgetPanelVoice()
  const v = voiced('off')
  const { el, done } = await mount(v.bridge)
  await tick()
  const b = mic(el)
  expect(b.className).toBe('panel-mic off')
  expect(b.getAttribute('aria-disabled')).toBe('true')
  expect(b.title).toBe('Voice is off. Turn it on in Settings › Voice & alerts')
  await press(b)
  expect([v.ptt, el.querySelector('.listening')]).toEqual([[], null])
  await done()
})

/** Two mate boxes mounted at once, as the window has them. */
async function twoBoxes(bridge: unknown) {
  const { InlineComposer, PanelCorner } = await import('../views/InlineComposer.tsx')
  const mate = (n: number, id: string, name: string) => ({ id, number: n, name, status: 'waiting', slot: n, unread: 0 })
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  const box = (m: ReturnType<typeof mate>) =>
    createElement(
      'div',
      { className: 'box', key: m.id },
      createElement(InlineComposer, { bridge, mate: m, working: false } as never),
      createElement(PanelCorner, { bridge, mate: m, returnFocus: () => {} } as never),
    )
  await act(async () => root.render(createElement('div', null, box(mate(1, 'c_eng', 'eng')), box(mate(2, 'c_pm', 'pm')))))
  await tick()
  const boxes = [...host.querySelectorAll('.box')] as HTMLElement[]
  return { boxes, done: async () => (await act(async () => root.unmount()), host.remove()) }
}

// #1047: every panel's mic has to work, not just the first one mounted. The
// mode is one store for the window (one microphone), so a per-panel regression
// is easy to reintroduce: the transcript must land in the panel that started it.
test('the mic works in more than one panel, and each transcript lands in the panel that started it', async () => {
  ;(await import('../lib/panelVoice.ts')).forgetPanelVoice()
  const v = voiced('push_to_talk', { onQuote: () => () => {}, setWorkspace: () => {} })
  const { boxes, done } = await twoBoxes(v.bridge)
  const line = (b: HTMLElement) => b.querySelector('textarea')!
  expect(boxes.map((b) => mic(b).className)).toEqual(['panel-mic', 'panel-mic'])

  // The second panel's mic: it listens there, not in the first.
  await press(mic(boxes[1]!))
  expect(v.ptt).toEqual([true])
  expect([!!boxes[1]!.querySelector('.listening'), !!boxes[0]!.querySelector('.listening')]).toEqual([true, false])
  await press(mic(boxes[1]!))
  await v.emit({ kind: 'final', text: 'research whisper.cpp', mode: 'push_to_talk' })
  expect([line(boxes[1]!).value, line(boxes[0]!).value]).toEqual(['research whisper.cpp', ''])
  await act(async () => void (await new Promise((r) => setTimeout(r, 700))))

  // Then the first panel's, which is the one the bug left dead.
  await press(mic(boxes[0]!))
  await press(mic(boxes[0]!))
  await v.emit({ kind: 'final', text: 'run the linter too', mode: 'push_to_talk' })
  expect([line(boxes[0]!).value, line(boxes[1]!).value]).toEqual(['run the linter too', ''])
  await act(async () => void (await new Promise((r) => setTimeout(r, 700))))

  // Each went to its own mate.
  expect(v.calls.filter((c) => c[0] === 'POST')).toEqual([
    ['POST', '/v1/messages', { targets: { ids: ['c_pm'] }, text: 'research whisper.cpp', via: 'box' }],
    ['POST', '/v1/messages', { targets: { ids: ['c_eng'] }, text: 'run the linter too', via: 'box' }],
  ])
  await done()
})

test("a mate box's mic speaks to its own mate, the same way", async () => {
  ;(await import('../lib/panelVoice.ts')).forgetPanelVoice()
  const v = voiced('push_to_talk', { onQuote: () => () => {}, setWorkspace: () => {} })
  const { InlineComposer, PanelCorner } = await import('../views/InlineComposer.tsx')
  const box = document.createElement('div')
  document.body.appendChild(box)
  const root = createRoot(box)
  const mate = { id: 'c_eng', number: 1, name: 'eng', status: 'waiting', slot: 1, unread: 0 }
  await act(async () => root.render(createElement('div', { className: 'box' }, createElement(InlineComposer, { bridge: v.bridge, mate, working: false } as never), createElement(PanelCorner, { bridge: v.bridge, mate, returnFocus: () => {} } as never))))
  await tick()
  const b = mic(box)
  await press(b)
  // Held past a click: letting go ends it.
  await act(async () => void (await new Promise((r) => setTimeout(r, 320))))
  await lift(b)
  expect(v.ptt).toEqual([true, false])
  await v.emit({ kind: 'final', text: 'run the linter', mode: 'push_to_talk' })
  await act(async () => void (await new Promise((r) => setTimeout(r, 700))))
  expect(v.calls.filter((c) => c[0] === 'POST')).toEqual([['POST', '/v1/messages', { targets: { ids: ['c_eng'] }, text: 'run the linter', via: 'box' }]])
  await act(async () => root.unmount())
  box.remove()
})
