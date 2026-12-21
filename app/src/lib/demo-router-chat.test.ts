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
