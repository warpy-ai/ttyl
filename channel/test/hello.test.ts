import { afterEach, expect, test } from 'bun:test'
import { HubClient } from '../src/hub.ts'

const before = process.env.TTYL_DAEMON_PID
afterEach(() => {
  if (before === undefined) delete process.env.TTYL_DAEMON_PID
  else process.env.TTYL_DAEMON_PID = before
})

/** The first frame a worker sends ttyld. */
async function hello(): Promise<Record<string, unknown>> {
  const { promise, resolve } = Promise.withResolvers<Record<string, unknown>>()
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: (req, s) => (s.upgrade(req) ? undefined : new Response(null, { status: 400 })),
    websocket: { message: (_, m) => resolve(JSON.parse(String(m))) },
  })
  const hub = new HubClient(() => ({ mateId: 'c_1', secret: 's', hubUrl: `ws://127.0.0.1:${server.port}` }), { onEvent() {}, onVerdict() {} })
  try {
    hub.start()
    return await promise
  } finally {
    hub.close()
    server.stop(true)
  }
}

// The next ttyld tells its own workers from the last one's by this.
test('a worker says which ttyld started it', async () => {
  process.env.TTYL_DAEMON_PID = '4242'
  expect((await hello()).daemon_pid).toBe(4242)
})

test('a session no ttyld started says nothing', async () => {
  delete process.env.TTYL_DAEMON_PID
  expect(await hello()).not.toHaveProperty('daemon_pid')
})
