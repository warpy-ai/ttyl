import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, beforeAll, expect, test } from 'bun:test'
import type { Shell } from './bridge.ts'
import type { RouterChatLine } from './routerChat.ts'
import type { StreamEvent } from './types.ts'

// The demo's router chat POST streams both lines as `router_chat`, as ttyld does,
// so a Captain transcript that is already mounted shows them without a refetch.
let shell: Shell

beforeAll(async () => {
  GlobalRegistrator.register({ url: 'http://localhost:5173/?crew' })
  const { createDemoBridge } = await import('./demo.ts')
  shell = createDemoBridge()
})
afterAll(() => GlobalRegistrator.unregister())

test('POST router/chat emits the owner and router lines', async () => {
  const seen: RouterChatLine[] = []
  shell.onEvent?.((ev: StreamEvent | null) => {
    if (ev?.type === 'router_chat' && ev.workspace === 1) seen.push(ev.message as RouterChatLine)
  })
  const res = await shell.api<{ messages: RouterChatLine[] }>('POST', '/v1/workspaces/1/router/chat', { text: 'panel probe' })
  expect(seen.map((l) => l.role)).toEqual(['owner', 'router'])
  expect(seen[0]!.text).toBe('panel probe')
  const ids = new Set(res.messages.map((l) => l.id))
  for (const l of seen) expect(ids.has(l.id)).toBe(true)
})

test('router chat history stays in the workspace it was sent from, after a refetch', async () => {
  const sent = `ws2 only ${Math.random()}`
  await shell.api('POST', '/v1/workspaces/2/router/chat', { text: sent })
  const ws2 = await shell.api<{ messages: RouterChatLine[] }>('GET', '/v1/workspaces/2/router/chat')
  const ws1 = await shell.api<{ messages: RouterChatLine[] }>('GET', '/v1/workspaces/1/router/chat')
  expect(ws2.messages.some((l) => l.text === sent)).toBe(true)
  expect(ws1.messages.some((l) => l.text === sent)).toBe(false)
  const own = `ws1 only ${Math.random()}`
  await shell.api('POST', '/v1/workspaces/1/router/chat', { text: own })
  const again = await shell.api<{ messages: RouterChatLine[] }>('GET', '/v1/workspaces/2/router/chat')
  expect(again.messages.some((l) => l.text === own)).toBe(false)
})
