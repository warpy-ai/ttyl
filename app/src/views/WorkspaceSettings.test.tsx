import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { act } from 'react'
import { createRoot, isolate } from '../lib/testing.ts'
import type { Bridge } from '../lib/bridge.ts'
import type { WorkspaceView } from '../lib/types.ts'
import { ChatWithChoice } from '../components/ChatWith.tsx'
import { WorkspaceSettings } from './WorkspaceSettings.tsx'

// Settings › Workspaces as QSetWorkspaces and R6 draw it: the tabs head the
// card they switch, the General card ends the page, and the Chat with
// drawings keep the artboards' sizes.

beforeAll(() => {
  GlobalRegistrator.register()
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})
afterAll(() => GlobalRegistrator.unregister())
isolate()

const ws = { n: 2, name: 'shop', dir: '~/code/shop', repos: [], context: '', env_keys: [], mates: [], crew: true } as unknown as WorkspaceView
const bridge = {
  api: (method: string, path: string) => {
    if (method !== 'GET') return Promise.reject(new Error('read only'))
    if (path === '/v1/workspaces') return Promise.resolve([ws])
    if (path === '/v1/mates' || path === '/v1/routines') return Promise.resolve([])
    if (path === '/v1/cleanup') return Promise.resolve({ removed: [], deleted_branches: [], kept: [] })
    return Promise.reject(new Error('not here'))
  },
  onEvent: () => () => {},
  onConnection: () => () => {},
} as unknown as Bridge

const settle = () => act(() => new Promise((r) => setTimeout(r, 20)))

test('on every tab the tabs sit at the top of the card they switch', async () => {
  const host = document.body.appendChild(document.createElement('div'))
  await act(async () => createRoot(host).render(<WorkspaceSettings bridge={bridge} workspace={2} setWorkspace={() => {}} />))
  await settle()
  const card = () => host.querySelector('[role="tablist"]')!.closest('.set-card')!
  expect(card().querySelector('input[aria-label="Name"]')).not.toBeNull()
  for (const [tab, inside] of [
    ['Crew map', 'Open the crew map'],
    ['Routines', 'New routine'],
  ]) {
    await act(async () => [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((b) => b.textContent === tab)!.click())
    await settle()
    expect(card().firstElementChild!.contains(host.querySelector('[role="tablist"]'))).toBe(true)
    expect(card().textContent).toContain(inside)
  }
})

test('Coding team, Project memory and Cleanup live in the Crew map tab, not under the General form', async () => {
  const host = document.body.appendChild(document.createElement('div'))
  await act(async () => createRoot(host).render(<WorkspaceSettings bridge={bridge} workspace={2} setWorkspace={() => {}} />))
  await settle()
  const sections = () => ['Coding team', 'Project memory', 'Cleanup'].filter((s) => host.textContent!.includes(s))
  expect(sections()).toEqual([])
  const form = host.querySelector('.set-ws-form')!
  expect(form.nextElementSibling).toBeNull()
  await act(async () => [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((b) => b.textContent === 'Crew map')!.click())
  await settle()
  expect(sections()).toEqual(['Coding team', 'Project memory', 'Cleanup'])
  const card = host.querySelector('[role="tablist"]')!.closest('.set-card')!
  expect(card.textContent).toContain('Project memory')
})

test('Tasks per mate shows while Crew is on, saves the one number as you pick it, and goes back when ttyld says no', async () => {
  let now: WorkspaceView = ws
  let refuse = false
  const sent: unknown[] = []
  const saving = {
    ...bridge,
    api: (method: string, path: string, body?: object) => {
      if (method !== 'PUT') return path === '/v1/workspaces' ? Promise.resolve([now]) : bridge.api(method, path)
      sent.push([path, body])
      if (refuse) return Promise.reject(new Error('no room'))
      now = { ...now, ...body }
      return Promise.resolve({ workspace: now, restarted: [], pending: [] })
    },
  } as unknown as Bridge
  const host = document.body.appendChild(document.createElement('div'))
  await act(async () => createRoot(host).render(<WorkspaceSettings bridge={saving} workspace={2} setWorkspace={() => {}} section={{ name: 'crew', at: 1 }} />))
  await settle()
  const seg = () => host.querySelector('[role="radiogroup"][aria-label="Tasks per mate"]')
  const picked = () => seg()!.querySelector('[aria-checked="true"]')!.textContent
  const pick = async (n: string) => {
    await act(async () => [...seg()!.querySelectorAll('button')].find((b) => b.textContent === n)!.click())
    await settle()
  }
  // A ttyld that doesn't send the number runs one task per mate.
  expect(picked()).toBe('1')
  expect(host.textContent).toContain('Worktrees are off here')
  await pick('2')
  expect(sent).toEqual([['/v1/workspaces/2', { mate_tasks: 2 }]])
  expect(picked()).toBe('2')
  refuse = true
  await pick('3')
  expect(picked()).toBe('2')
  expect(host.querySelector('.set-error')!.textContent).toBe('no room')
  refuse = false
  await act(async () => host.querySelector<HTMLButtonElement>('[role="switch"][aria-label="Crew on"]')!.click())
  await settle()
  expect(seg()).toBeNull()
})

test('the Chat with drawing is 168 × 92 on the cards (R6) and 96 × 56 on the rows (R6b)', async () => {
  const host = document.body.appendChild(document.createElement('div'))
  await act(async () =>
    createRoot(host).render(
      <>
        <ChatWithChoice value="mates" onChange={() => {}} />
        <ChatWithChoice compact value="mates" onChange={() => {}} />
      </>,
    ),
  )
  const sizes = [...host.querySelectorAll('svg.chat-with-drawing')].map((s) => s.getAttribute('viewBox'))
  expect(sizes).toEqual(['0 0 168 92', '0 0 168 92', '0 0 96 56', '0 0 96 56'])
})

test('the crew’s bounds show read-only, with the way to the Captain chat where they are set', async () => {
  const { S3_BOUNDS } = await import('../lib/demo-bounds.ts')
  const opened: string[] = []
  const withBounds = {
    ...bridge,
    api: (method: string, path: string) => (path === '/v1/workspaces/2/crew/bounds' ? Promise.resolve({ workspace: 2, bounds: S3_BOUNDS, can_undo: false }) : bridge.api(method, path)),
    setWorkspace: async (n: number) => void opened.push(`workspace ${n}`),
    showRouter: () => void opened.push('captain'),
    hideManage: async () => void opened.push('closed settings'),
  } as unknown as Bridge
  const host = document.body.appendChild(document.createElement('div'))
  await act(async () => createRoot(host).render(<WorkspaceSettings bridge={withBounds} workspace={2} setWorkspace={() => {}} />))
  await settle()
  const row = host.querySelector('.bounds-summary')!
  expect(row.textContent).toContain('≤ accept edits')
  expect(row.textContent).toContain('low → xhigh')
  expect(row.querySelectorAll('input, [role="slider"], select')).toHaveLength(0)
  await act(async () => [...row.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === 'In the Captain chat')!.click())
  await settle()
  expect(opened).toEqual(['workspace 2', 'captain', 'closed settings'])
})

// #1051: ttyld can answer a minute after the window opens, so settings often
// load against a daemon that isn't there yet. The page has to say so and come
// back by itself once it answers.

/** A bridge whose calls fail while `down`, with the connection callbacks it handed out. */
function flaky(down: () => boolean) {
  const conns: Array<(up: boolean) => void> = []
  const bridge = {
    api: (method: string, path: string) => {
      if (down()) return Promise.reject(new Error('ttyld is not answering'))
      if (method !== 'GET') return Promise.reject(new Error('read only'))
      if (path === '/v1/workspaces') return Promise.resolve([ws])
      if (path === '/v1/mates' || path === '/v1/routines') return Promise.resolve([])
      if (path === '/v1/cleanup') return Promise.resolve({ removed: [], deleted_branches: [], kept: [] })
      return Promise.reject(new Error('not here'))
    },
    onEvent: () => () => {},
    onConnection: (cb: (up: boolean) => void) => (conns.push(cb), () => conns.splice(conns.indexOf(cb), 1)),
  } as unknown as Bridge
  return { bridge, up: () => conns.forEach((cb) => cb(true)) }
}

test('a load against a daemon that is not answering says so, with Retry, instead of a blank page', async () => {
  const { bridge } = flaky(() => true)
  const host = document.body.appendChild(document.createElement('div'))
  await act(async () => createRoot(host).render(<WorkspaceSettings bridge={bridge} workspace={2} setWorkspace={() => {}} />))
  await settle()
  expect(host.querySelector('.set-error')!.textContent).toBe("Can't reach ttyld.")
  expect(host.textContent).toContain('ttyld is not answering')
  expect([...host.querySelectorAll('button')].some((b) => b.textContent === 'Retry')).toBe(true)
})

test('the page loads again once ttyld answers, so a failed first load does not stick', async () => {
  let down = true
  const { bridge, up } = flaky(() => down)
  const host = document.body.appendChild(document.createElement('div'))
  await act(async () => createRoot(host).render(<WorkspaceSettings bridge={bridge} workspace={2} setWorkspace={() => {}} />))
  await settle()
  expect(host.querySelector('input[aria-label="Name"]')).toBeNull()
  down = false
  await act(async () => up())
  await settle()
  expect(host.querySelector('.set-error')).toBeNull()
  expect(host.querySelector<HTMLInputElement>('input[aria-label="Name"]')!.value).toBe('shop')
  expect(host.querySelector('.set-ws-list')!.textContent).toContain('shop')
})

test('a workspace the list has not got starts an empty form, not the last one’s name', async () => {
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  await act(async () => root.render(<WorkspaceSettings bridge={bridge} workspace={2} setWorkspace={() => {}} />))
  await settle()
  expect(host.querySelector<HTMLInputElement>('input[aria-label="Name"]')!.value).toBe('shop')
  await act(async () => root.render(<WorkspaceSettings bridge={bridge} workspace={3} setWorkspace={() => {}} />))
  await settle()
  expect(host.querySelector<HTMLInputElement>('input[aria-label="Name"]')!.value).toBe('')
  expect(host.querySelector('.set-error')).toBeNull()
})
