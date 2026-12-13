import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from 'bun:test'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { Bridge } from '../lib/bridge.ts'
import type { RouterChatLine } from '../lib/routerChat.ts'
import type { MateView, WorkspaceView } from '../lib/types.ts'
import { WorkspaceSettings } from '../views/WorkspaceSettings.tsx'
import { NewWorkspace } from '../views/NewWorkspace.tsx'
import { CrewRail, ago, mateState, talkingNow } from './CrewRail.tsx'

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

test('Settings › General: Mates and router by default; Save sends Router only and nothing else', async () => {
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

test('Settings › General: with Crew off, the choice says the router needs it', async () => {
  const { bridge } = fakeTtyld(ws({ crew: false, chat_with: 'router' }))
  await act(async () => root.render(<WorkspaceSettings bridge={bridge} workspace={2} setWorkspace={() => {}} />))
  await settle()
  expect(options()).toEqual([
    ['mates', false],
    ['router', true],
  ])
  expect(host.textContent).toContain('The router needs Crew')
})

test('New workspace: Mates and router by default; Router only also turns Crew on', async () => {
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

test('Talking now: live handovers and answers, newest first; old or ended ones drop out', () => {
  const now = 1_000_000
  const line = (id: string, over: Partial<RouterChatLine>): RouterChatLine => ({ id, role: 'router', text: '', tasks: [], created_at: now - 5_000, ...over })
  const lines = [
    line('a', { kind: 'task', run: 'r_lin74abc', state: 'running', mate_id: 'eng', since: now - 2_000 }),
    line('b', { kind: 'answer', from_label: 'review', created_at: now - 12_000 }),
    line('c', { kind: 'task', run: 'r_old', state: 'running', mate_id: 'eng', since: now - 200_000 }),
    line('d', { kind: 'task', run: 'r_done', state: 'done', mate_id: 'eng', since: now - 1_000 }),
    line('e', { kind: 'text', text: 'hello' }),
  ]
  expect(talkingNow(lines, [mate('eng', 2)], now).map((x) => [x.id, x.kind, x.what])).toEqual([
    ['a', 'delegate', 'Handing over lin74abc'],
    ['b', 'answer', 'review answered'],
  ])
  expect([ago(3_000), ago(12_000), ago(130_000)]).toEqual(['now', '12s', '2m'])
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
