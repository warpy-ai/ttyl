import { expect, mock, test } from 'bun:test'

// The shell's browser attachment against a stand-in Tauri: commands are
// recorded, and events go to whoever listens.

type Payload = { ws: number; id: number; data: string; closed: boolean }
const calls: { cmd: string; args: Record<string, unknown> }[] = []
const listeners = new Set<(e: { payload: Payload }) => void>()

// Keep the rest of the real module: other Tauri modules the bridge imports need its exports.
const core = await import('@tauri-apps/api/core')
mock.module('@tauri-apps/api/core', () => ({
  ...core,
  invoke: (cmd: string, args: Record<string, unknown>) => {
    calls.push({ cmd, args })
    return new Promise(() => {}) // the socket is still opening
  },
}))
mock.module('@tauri-apps/api/event', () => ({
  emit: async () => {},
  listen: async (event: string, cb: (e: { payload: Payload }) => void) => {
    if (event !== 'ttyl://browser') return () => {}
    listeners.add(cb)
    return () => listeners.delete(cb)
  },
}))
mock.module('@tauri-apps/api/window', () => ({ getCurrentWindow: () => ({ listen: async () => () => {} }) }))
mock.module('@tauri-apps/api/webview', () => ({ getCurrentWebview: () => ({}) }))

const { createTauriBridge } = await import('./bridge-tauri.ts')

const flush = () => new Promise((r) => setTimeout(r, 0))
const emit = (p: Payload) => listeners.forEach((cb) => cb({ payload: p }))

test('a panel that detaches while its socket opens and attaches again ignores the first socket closing', async () => {
  const bridge = createTauriBridge()
  const seen: unknown[] = []
  const detach = bridge.browserAttach(1, (m) => seen.push(m))
  await flush()
  const first = calls.find((c) => c.cmd === 'browser_attach')!.args.id
  detach()
  bridge.browserAttach(1, (m) => seen.push(m))
  await flush()
  const attaches = calls.filter((c) => c.cmd === 'browser_attach')
  expect(attaches.length).toBe(2)
  const second = attaches[1]!.args.id
  expect(second).not.toBe(first)
  expect(calls.find((c) => c.cmd === 'browser_detach')!.args).toEqual({ ws: 1, id: first })

  emit({ ws: 1, id: first as number, data: '{"kind":"page","tab":"t1","tabs":[]}', closed: false })
  emit({ ws: 1, id: first as number, data: '', closed: true })
  expect(seen).toEqual([])

  emit({ ws: 1, id: second as number, data: '{"kind":"page","tab":null,"tabs":[]}', closed: false })
  expect(seen).toEqual([{ kind: 'page', tab: null, tabs: [] }])
})
