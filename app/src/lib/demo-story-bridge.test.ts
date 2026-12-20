import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, beforeAll, expect, test } from 'bun:test'
import type { Shell } from './bridge.ts'
import type { RouterChatLine } from './routerChat.ts'
import type { MergeView, StreamEvent } from './types.ts'

// The story through the demo bridge and the events a window consumes, on a clock the test moves.
let clock = Date.now()
let timers: { at: number; fn: () => void; id: number }[] = []
let next = 1
const real = { setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout, now: Date.now }
let shell: Shell
const cards = new Map<string, MergeView>()
const chat = new Map<string, RouterChatLine>()

const flush = () => new Promise<void>((r) => real.setTimeout(r, 0))
async function advance(ms: number) {
  const end = clock + ms
  for (;;) {
    const t = timers.filter((x) => x.at <= end).sort((a, b) => a.at - b.at || a.id - b.id)[0]
    if (!t) break
    timers = timers.filter((x) => x !== t)
    clock = t.at
    t.fn()
    await flush()
  }
  clock = end
  await flush()
}
// The demo api waits 30 ms before it answers: let the clock reach it.
async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  const p = shell.api<T>(method, path, body)
  p.catch(() => {})
  await advance(30)
  return p
}
const goal = (text: string) => api('POST', '/v1/workspaces/1/router/chat', { text })
const ask = () => [...chat.values()].filter((l) => l.kind === 'ask').at(-1)!

beforeAll(() => {
  GlobalRegistrator.register({ url: 'http://localhost:5173/?crew&team&story' })
  Date.now = () => clock
})
afterAll(() => {
  globalThis.setTimeout = real.setTimeout
  globalThis.clearTimeout = real.clearTimeout
  Date.now = real.now
  GlobalRegistrator.unregister()
})

beforeAll(async () => {
  globalThis.setTimeout = ((fn: () => void, ms = 0) => {
    const id = next++
    timers.push({ at: clock + ms, fn, id })
    return id
  }) as never
  globalThis.clearTimeout = ((id: number) => {
    timers = timers.filter((x) => x.id !== id)
  }) as never
  const { createDemoBridge } = await import('./demo.ts')
  shell = createDemoBridge()
  shell.onEvent((ev: StreamEvent) => {
    if (ev.type === 'merge') cards.set(ev.merge.id, ev.merge)
    if (ev.type === 'merge_removed') cards.delete(ev.id)
    if (ev.type === 'router_chat') chat.set(ev.message.id, ev.message)
  })
  await advance(5_000)
  cards.clear()
})

test('a replay leaves no card, no late facts and no stale merge behind', async () => {
  await goal('one')
  await advance(14_000)
  await api('POST', `/v1/workspaces/1/router/asks/${ask().id}`, { text: 'Per user' })
  // Run until the merge card is filed, then start over before its facts land.
  for (let i = 0; i < 40 && ![...cards.values()].some((m) => m.run === 'r_81'); i++) await advance(500)
  const first = [...cards.values()].find((m) => m.run === 'r_81')!
  expect(first.state).toBe('open')
  await goal('two')
  expect(cards.has(first.id)).toBe(false)
  await advance(3_000)
  expect(cards.has(first.id)).toBe(false)
  expect(await api<MergeView[]>('GET', '/v1/merges')).not.toContainEqual(expect.objectContaining({ id: first.id }))

  // An answer addressed to the first goal's ask does not release the second.
  const oldAsk = ask().id
  await advance(14_000)
  expect(ask().id).not.toBe(oldAsk)
  await api('POST', `/v1/workspaces/1/router/asks/${oldAsk}`, { text: 'Per IP' })
  expect(ask().state).toBe('open')
  await advance(30_000)
  expect([...cards.values()].some((m) => m.run === 'r_81')).toBe(false)

  // A merge in flight when a new goal starts does not mark the new run merged.
  await api('POST', `/v1/workspaces/1/router/asks/${ask().id}`, { text: 'Per IP' })
  for (let i = 0; i < 40 && ![...cards.values()].some((m) => m.run === 'r_81'); i++) await advance(500)
  await advance(1_500)
  const second = [...cards.values()].find((m) => m.run === 'r_81')!
  const inflight = shell.api('POST', `/v1/merges/${second.id}`, { action: 'merge' }).catch(() => null)
  await advance(30)
  await goal('three')
  await advance(2_000)
  await inflight
  expect([...chat.values()].some((l) => l.text.startsWith('Merged'))).toBe(false)
  expect(cards.has(second.id)).toBe(false)
}, 60_000)
