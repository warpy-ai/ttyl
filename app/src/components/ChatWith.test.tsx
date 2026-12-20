import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from 'bun:test'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { Bridge } from '../lib/bridge.ts'
import type { MateView, WorkspaceView } from '../lib/types.ts'
import { WorkspaceSettings } from '../views/WorkspaceSettings.tsx'
import { NewWorkspace } from '../views/NewWorkspace.tsx'
import { CrewRail, ago, mateState, talkingRows } from './CrewRail.tsx'
import { chatWithBody, otherChatWith } from '../lib/chatWith.ts'
import { mergeLive, talkingNow } from '../lib/talks.ts'
import type { LiveTalk } from '../lib/types.ts'
import type { RouterChatLine } from '../lib/routerChat.ts'

// Chat with (brief #644 R6/R6b) and the Router only rail (R2), #668.

beforeAll(() => {
  GlobalRegistrator.register()
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})
afterAll(() => GlobalRegistrator.unregister())

const ws = (over: Partial<WorkspaceView> = {}) => ({ n: 2, name: 'shop', dir: null, repos: [], context: '', env_keys: [], mates: [], crew: true, ...over }) as unknown as WorkspaceView
const mate = (id: string, number: number, over: Partial<MateView> = {}) =>
  ({ id, number, name: id, profile: 'default', slot: number, status: 'waiting', status_note: null, unread: 0, window: null, workspace: 2, created_at: 0, status_since: 0, suggested_name: null, ...over }) as MateView

const BOARD = {
  crew: true,
  stages: [
    { stage: 'implement', role: 'eng', queued: 1, mates: [{ mate_id: 'eng', label: '#2 eng', busy: true, run: 'r_lin74abc' }] },
    { stage: 'review', role: 'review', queued: 0, mates: [{ mate_id: 'review', label: '#3 review', busy: false, run: null }] },
  ],
  queue: [{ stage: 'implement', role: 'eng', kind: 'new', run: 'r_lin75', from: 'pm', task: 'replay', enqueued_at: 1 }],
  warnings: [],
}

function fakeTtyld(workspace: WorkspaceView, chat: RouterChatLine[] = []) {
  const sent: [string, string, unknown][] = []
  const bridge = {
    api: (method: string, path: string, body?: unknown) => {
      if (method === 'GET') {
        if (path === '/v1/workspaces') return Promise.resolve([workspace])
        if (path === '/v1/mates' || path === '/v1/routines') return Promise.resolve([])
        if (path.startsWith('/v1/crew/debug')) return Promise.resolve(BOARD)
        if (path.endsWith('/router/chat')) return Promise.resolve({ workspace: 2, messages: chat })
        return Promise.reject(new Error('not here'))
      }
      sent.push([method, path, body])
      return Promise.resolve({ workspace: { ...workspace, ...(body as object), n: 2 }, restarted: [], pending: [] })
    },
    onEvent: () => () => {},
    onConnection: () => () => {},
    showManage: async () => {},
    pickFolder: async () => null,
  } as unknown as Bridge
  return { bridge, sent }
}

let host: HTMLElement
let root: Root
beforeEach(() => {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
})
const settle = () => act(() => new Promise((r) => setTimeout(r, 20)))
const options = () => [...host.querySelectorAll<HTMLInputElement>('.chat-with input[type="radio"]')].map((i) => [i.value, i.checked])
const pick = (v: string) => act(() => host.querySelector<HTMLInputElement>(`.chat-with input[value="${v}"]`)!.click())
const button = (text: string) => [...host.querySelectorAll('button')].find((b) => b.textContent === text)!

test('Settings › General: Mates and Captain by default; Save sends Captain only and nothing else', async () => {
  const { bridge, sent } = fakeTtyld(ws())
  await act(async () => root.render(<WorkspaceSettings bridge={bridge} workspace={2} setWorkspace={() => {}} />))
  await settle()
  expect(options()).toEqual([
    ['mates', true],
    ['router', false],
  ])
  expect(host.textContent).toContain('Mates keep their runs either way.')
  await pick('router')
  expect(options()).toEqual([
    ['mates', false],
    ['router', true],
  ])
  await act(async () => button('Save').click())
  await settle()
  expect(sent).toEqual([['PUT', '/v1/workspaces/2', { chat_with: 'router' }]])
})

test('Settings › General: with Crew off, the choice says the Captain needs it', async () => {
  const { bridge } = fakeTtyld(ws({ crew: false, chat_with: 'router' }))
  await act(async () => root.render(<WorkspaceSettings bridge={bridge} workspace={2} setWorkspace={() => {}} />))
  await settle()
  expect(options()).toEqual([
    ['mates', false],
    ['router', true],
  ])
  expect(host.textContent).toContain('The Captain needs Crew')
})

test('New workspace: Mates and Captain by default; Captain only also turns Crew on', async () => {
  for (const [choice, extra] of [
    [null, {}],
    ['router', { crew: true }],
  ] as const) {
    const { bridge, sent } = fakeTtyld(ws())
    await act(async () => root.render(<NewWorkspace key={String(choice)} bridge={bridge} name="kit" onDone={() => {}} />))
    await settle()
    expect(host.querySelectorAll('.chat-with.compact .chat-with-opt').length).toBe(2)
    if (choice) await pick(choice)
    await act(async () => host.querySelector<HTMLFormElement>('form.new-ws')!.requestSubmit())
    await settle()
    expect(sent.length).toBe(1)
    expect(sent[0]![2]).toMatchObject({ name: 'kit', chat_with: choice ?? 'mates', ...extra })
    if (!choice) expect(sent[0]![2]).not.toHaveProperty('crew')
  }
})

test('Talking now: the talks ttyld has open, newest first; ended and other workspaces drop out', () => {
  const talk = (id: string, over: Partial<LiveTalk>): LiveTalk => ({ id, kind: 'consult', workspace: 2, from_id: 'router', from_label: 'router', to_id: 'review', to_label: '#3 review', summary: '', started_at: 1_000, ...over })
  const talks = [
    talk('a', { run_tag: '#588', started_at: 5_000 }),
    talk('b', { kind: 'handoff', to_id: 'eng', to_label: '#2 eng', run_tag: 'LIN-74', started_at: 6_000 }),
    talk('c', { kind: 'read_box', started_at: 4_000 }),
    talk('d', { ended_at: 7_000, ok: true }),
    talk('e', { workspace: 1 }),
    talk('f', { from_id: 'eng', from_label: '#2 eng', started_at: 3_000 }),
  ]
  expect(talkingRows(talks, 2).map((x) => [x.id, x.kind, x.router, x.words])).toEqual([
    ['b', 'delegate', true, 'Handing over LIN-74'],
    ['a', 'consult', true, 'Asking about #588'],
    ['c', 'read_box', true, "Reading review's box"],
    ['f', 'consult', false, 'eng · Asking review'],
  ])
  expect([ago(3_000), ago(12_000), ago(130_000)]).toEqual(['now', '12s', '2m'])
})

test('a talking event adds and ends a talk in place, by id', () => {
  const t0: LiveTalk = { id: 'lt_1', kind: 'consult', workspace: 2, from_id: 'router', from_label: 'router', to_id: 'r', to_label: 'review', summary: '', started_at: 10 }
  const open = mergeLive([], t0)
  expect(talkingNow(open, 2).length).toBe(1)
  const closed = mergeLive(open, { ...t0, ended_at: 20, ok: true, talk_id: 'tk_1' }, 30)
  expect(closed.length).toBe(1)
  expect(talkingNow(closed, 2)).toEqual([])
  // The ended one stays to date a consult's "asked" chip.
  expect(closed[0]!.talk_id).toBe('tk_1')
})

test("a mate's state: asks first, then its run on the board, then its own note", () => {
  const held = { stage: 'implement', run: 'r_lin74abc' }
  expect(mateState(mate('a', 1, { status: 'ask' }), held)).toEqual({ words: 'Needs you', signal: 'ask' })
  expect(mateState(mate('a', 1, { status: 'running' }), held)).toEqual({ words: 'implement · lin74abc', signal: 'working' })
  expect(mateState(mate('a', 1, { status: 'running', status_note: 'writing tests' }), held).words).toBe('writing tests')
  expect(mateState(mate('a', 1), null)).toEqual({ words: 'Idle', signal: 'idle' })
  expect(mateState(mate('a', 1, { status: 'error' }), null).signal).toBe('error')
})

test('the rail lists the mates and stage counts; Space on a row peeks, again stops', async () => {
  const { bridge } = fakeTtyld(ws())
  let full = 0
  ;(bridge as { showCrew: () => Promise<void> }).showCrew = async () => void full++
  const peeks: (string | null)[] = []
  const mates = [mate('review', 3), mate('eng', 2, { status: 'running', model: 'opus' }), mate('helper', 9, { parent: 'eng' }), mate('other', 4, { workspace: 1 })]
  const draw = (peek: string | null) => root.render(<CrewRail bridge={bridge} workspace={2} mates={mates} peek={peek} onPeek={(id) => peeks.push(id)} />)
  await act(async () => draw(null))
  await settle()
  const rows = [...host.querySelectorAll('.crew-rail-mate')]
  expect(rows.map((r) => r.querySelector('b')?.textContent)).toEqual(['eng', 'review'])
  expect(rows[0]!.querySelector('.crew-rail-state')?.textContent).toBe('implement · lin74abc')
  expect([...host.querySelectorAll('.crew-rail-stages li')].map((li) => li.textContent)).toEqual(['implement1 busy · 1 queued', 'review—'])
  expect(host.querySelector('.crew-rail-head')?.textContent).toBe('Crew2 mates · 2 runs')
  // The arrow opens Crew's full view.
  await act(async () => (host.querySelector('.crew-rail-full') as HTMLButtonElement).click())
  expect(full).toBe(1)
  await act(async () => rows[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true })))
  expect(peeks).toEqual(['eng'])
  await act(async () => draw('eng'))
  await act(async () => (host.querySelector('.crew-rail-mate.on') as HTMLButtonElement).click())
  expect(peeks).toEqual(['eng', null])
})

test('Settings › General (R6): the radio sits beside the title, the hint names the key, and the Router row opens its settings', async () => {
  const { bridge } = fakeTtyld(ws())
  const asked: unknown[][] = []
  ;(bridge as { showManage: (...a: unknown[]) => Promise<void> }).showManage = async (...a) => void asked.push(a)
  await act(async () => root.render(<WorkspaceSettings bridge={bridge} workspace={2} setWorkspace={() => {}} />))
  await settle()
  for (const opt of host.querySelectorAll('.chat-with-opt')) {
    const head = opt.querySelector('.chat-with-title')!
    expect([...head.children].map((c) => c.tagName)).toEqual(['B', 'I'])
  }
  expect(host.querySelector('.set-kbd')!.textContent).toMatch(/⇧0$|Shift\+0$/)
  const row = host.querySelector('.set-router-row')!
  // ttyld isn't answering /v1/router here: Auto's fast model.
  expect(row.textContent).toContain('Fast model · Auto')
  await act(async () => (row.querySelector('.set-link') as HTMLButtonElement).click())
  expect(asked).toEqual([['router']])
})

test('New workspace (R6b): the subtitle says what the form is, and the key moves to the button', async () => {
  const { bridge } = fakeTtyld(ws())
  await act(async () => root.render(<NewWorkspace bridge={bridge} name="kit" onDone={() => {}} />))
  await settle()
  expect(host.querySelector('.new-ws-title')!.textContent).toContain('A folder, the mates that work in it, and how you talk to them.')
  expect(host.querySelector('.crew-line')).toBeNull()
  expect(host.querySelector<HTMLButtonElement>('button[type=submit]')!.title).toContain('to create')
})

test('Mod+Shift+0 switches Chat with the other way, and Captain only turns Crew on', () => {
  expect(chatWithBody({ chat_with: 'mates', crew: true })).toEqual({ chat_with: 'router' })
  expect(chatWithBody({ chat_with: undefined, crew: false })).toEqual({ chat_with: 'router', crew: true })
  expect(chatWithBody({ chat_with: 'router', crew: true })).toEqual({ chat_with: 'mates' })
  expect(otherChatWith(undefined)).toBe('router')
})
