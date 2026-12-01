import { describe, expect, test } from 'bun:test'
import { createFrameHost, ERROR, MAX_CALL_BYTES, METHOD_NAMES, PROTOCOL_VERSION, type FrameHost, type FramePort } from './frameHost.ts'
import type { ArtifactGrant } from './types.ts'

/** A frame's window: what the host posts to it. */
class Win {
  posted: unknown[] = []
  postMessage(m: unknown, origin: string) {
    expect(origin).toBe('*')
    this.posted.push(m)
  }
}

/** A port over a fake artifact: its grants, the owner's answer to a prompt, and what reached ttyld. */
function port(grants: ArtifactGrant[] = [], answer = false) {
  const p = {
    grants: new Set(grants),
    asks: [] as ArtifactGrant[],
    messages: [] as string[],
    stored: {} as Record<string, unknown>,
    failWith: null as Error | null,
    granted: (g: ArtifactGrant) => p.grants.has(g),
    ask: async (g: ArtifactGrant) => {
      p.asks.push(g)
      if (answer) p.grants.add(g)
      return answer
    },
    message: async (text: string) => {
      if (p.failWith) throw p.failWith
      p.messages.push(text)
    },
    state: async () => ({ ...p.stored }),
    setState: async (key: string, value: unknown) => {
      if (value === null) delete p.stored[key]
      else p.stored[key] = value
    },
  }
  return p satisfies FramePort
}

let next = 0
/** Posts one call from `win` and returns what the host posted back, if anything. */
async function call(host: FrameHost, win: Win, method: string, params?: unknown): Promise<any> {
  const before = win.posted.length
  await host.receive({ source: win, data: { jsonrpc: '2.0', id: ++next, method, params } })
  return win.posted.length > before ? win.posted.at(-1) : undefined
}

function attached(p = port()) {
  const host = createFrameHost()
  const win = new Win()
  host.attach(() => win, p)
  return { host, win, p }
}

const MSG = { role: 'user', content: [{ type: 'text', text: '3 eggs, no milk' }] }
const code = (reply: any) => reply?.error?.code

describe('the method table', () => {
  test('lists only what a page may call', () => {
    expect(METHOD_NAMES).toEqual(['ui/initialize', 'ui/message', 'ttyl/state/get', 'ttyl/state/set'])
  })

  test('anything else is "method not found", even an object property', async () => {
    const { host, win, p } = attached(port(['message', 'state']))
    await call(host, win, 'ui/initialize')
    for (const m of ['tools/call', 'resources/read', 'ui/open-link', 'ui/update-model-context', '__proto__', 'constructor', 'toString', 'hasOwnProperty', '']) {
      const r = await call(host, win, m, { name: 'secret', arguments: {} })
      expect(r.error).toEqual({ code: ERROR.notFound, message: 'method not found' })
    }
    expect(p.messages).toEqual([])
  })

  test('ui/initialize answers with the protocol and what a page may ask for', async () => {
    const { host, win } = attached()
    const r = await call(host, win, 'ui/initialize', { protocolVersion: PROTOCOL_VERSION, appInfo: { name: 'checklist', version: '1' }, appCapabilities: {} })
    expect(r.jsonrpc).toBe('2.0')
    expect(r.id).toBe(next)
    expect(r.result.protocolVersion).toBe(PROTOCOL_VERSION)
    expect(r.result.hostInfo.name).toBe('ttyl')
    expect(Object.keys(r.result.hostCapabilities).sort()).toEqual(['experimental', 'message'])
  })

  test('a granted page sends its message and keeps its state', async () => {
    const { host, win, p } = attached(port(['message', 'state']))
    await call(host, win, 'ui/initialize')
    expect((await call(host, win, 'ui/message', MSG)).result).toEqual({})
    expect(p.messages).toEqual(['3 eggs, no milk'])
    // A single block, or several joined.
    await call(host, win, 'ui/message', { role: 'user', content: { type: 'text', text: 'one' } })
    await call(host, win, 'ui/message', { content: [{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }] })
    expect(p.messages.slice(1)).toEqual(['one', 'a\n\nb'])

    expect((await call(host, win, 'ttyl/state/set', { key: 'ticks', value: [1, 3] })).result).toEqual({})
    expect((await call(host, win, 'ttyl/state/get')).result).toEqual({ state: { ticks: [1, 3] } })
    await call(host, win, 'ttyl/state/set', { key: 'ticks', value: null })
    expect((await call(host, win, 'ttyl/state/get')).result).toEqual({ state: {} })
  })

  test('bad params answer "invalid params" and reach nothing', async () => {
    const { host, win, p } = attached(port(['message', 'state']))
    await call(host, win, 'ui/initialize')
    for (const [m, params] of [
      ['ui/message', { content: [{ type: 'image', data: 'AAAA', mimeType: 'image/png' }] }],
      ['ui/message', { content: [{ type: 'text', text: '   ' }] }],
      ['ui/message', { role: 'assistant', content: [{ type: 'text', text: 'hi' }] }],
      ['ui/message', [MSG]],
      ['ttyl/state/set', { value: 1 }],
      ['ttyl/state/set', { key: '', value: 1 }],
      ['ttyl/state/set', { key: 'k' }],
    ] as const) {
      expect(code(await call(host, win, m, params))).toBe(ERROR.badParams)
    }
    expect(p.messages).toEqual([])
    expect(p.stored).toEqual({})
  })
})

describe('refusals', () => {
  test('a call before ui/initialize', async () => {
    const { host, win, p } = attached(port(['message', 'state']))
    expect((await call(host, win, 'ui/message', MSG)).error).toEqual({ code: ERROR.notInitialized, message: 'not initialized' })
    expect(code(await call(host, win, 'ttyl/state/get'))).toBe(ERROR.notInitialized)
    expect(p.messages).toEqual([])
    await call(host, win, 'ui/initialize')
    expect((await call(host, win, 'ui/message', MSG)).result).toEqual({})
  })

  test('a window the host never attached gets nothing, whatever it claims', async () => {
    const { host, win, p } = attached(port(['message'], true))
    await call(host, win, 'ui/initialize')
    const stranger = new Win()
    for (const m of ['ui/initialize', 'ui/message']) {
      await host.receive({ source: stranger, data: { jsonrpc: '2.0', id: 1, method: m, params: { ...MSG, artifact: 'a_1', frame: 'a_1' } } })
    }
    await host.receive({ source: null, data: { jsonrpc: '2.0', id: 1, method: 'ui/message', params: MSG } })
    expect(stranger.posted).toEqual([])
    expect(win.posted).toHaveLength(1)
    expect(p.messages).toEqual([])
    expect(p.asks).toEqual([])
  })

  test('two frames at once each get only their own grants', async () => {
    const host = createFrameHost()
    const [a, b] = [new Win(), new Win()]
    const [pa, pb] = [port(['message']), port()]
    host.attach(() => a, pa)
    host.attach(() => b, pb)
    await call(host, a, 'ui/initialize')
    await call(host, b, 'ui/initialize')
    expect((await call(host, a, 'ui/message', MSG)).result).toEqual({})
    expect((await call(host, b, 'ui/message', MSG)).error).toEqual({ code: ERROR.notGranted, message: 'not granted: message' })
    expect(pa.messages).toEqual(['3 eggs, no milk'])
    expect(pb.messages).toEqual([])
  })

  test('a call over 64 KB is too large; one at 64 KB goes through', async () => {
    const { host, win, p } = attached(port(['message']))
    await call(host, win, 'ui/initialize')
    const data = (text: string) => ({ jsonrpc: '2.0', id: ++next, method: 'ui/message', params: { content: [{ type: 'text', text }] } })
    const room = MAX_CALL_BYTES - new TextEncoder().encode(JSON.stringify(data(''))).length
    await host.receive({ source: win, data: data('x'.repeat(room)) })
    expect((win.posted.at(-1) as any).result).toEqual({})
    await host.receive({ source: win, data: data('x'.repeat(room + 1)) })
    expect((win.posted.at(-1) as any).error).toEqual({ code: ERROR.tooLarge, message: 'too large' })
    expect(p.messages).toHaveLength(1)
  })

  test('a call that is not JSON counts as too large', async () => {
    const { host, win } = attached()
    await host.receive({ source: win, data: { jsonrpc: '2.0', id: 1, method: 'ui/initialize', params: { n: 1n } } })
    expect(code(win.posted.at(-1))).toBe(ERROR.tooLarge)
  })

  test('notifications and anything not JSON-RPC get no answer', async () => {
    const { host, win } = attached()
    for (const data of [
      { jsonrpc: '2.0', method: 'ui/notifications/initialized' },
      { jsonrpc: '2.0', method: 'ui/message', params: MSG },
      { kind: 'height', height: 300 },
      { jsonrpc: '1.0', id: 1, method: 'ui/initialize' },
      { jsonrpc: '2.0', id: { x: 1 }, method: 'ui/initialize' },
      'ui/initialize',
      null,
    ]) {
      await host.receive({ source: win, data })
    }
    expect(win.posted).toEqual([])
  })

  test('no grant: the first call that needs one asks the owner once', async () => {
    const { host, win, p } = attached(port([], false))
    await call(host, win, 'ui/initialize')
    const [first, second] = await Promise.all([call(host, win, 'ui/message', MSG), call(host, win, 'ui/message', MSG)])
    expect(code(first)).toBe(ERROR.notGranted)
    expect(code(second)).toBe(ERROR.notGranted)
    expect(code(await call(host, win, 'ui/message', MSG))).toBe(ERROR.notGranted)
    expect(p.asks).toEqual(['message'])
    expect(p.messages).toEqual([])
    // The other grant is its own question.
    expect(code(await call(host, win, 'ttyl/state/get'))).toBe(ERROR.notGranted)
    expect(p.asks).toEqual(['message', 'state'])
  })

  test('allowed on the prompt, the call goes through and the next ones need no prompt', async () => {
    const { host, win, p } = attached(port([], true))
    await call(host, win, 'ui/initialize')
    const both = await Promise.all([call(host, win, 'ui/message', MSG), call(host, win, 'ui/message', MSG)])
    expect(both.map((r) => r.result)).toEqual([{}, {}])
    expect((await call(host, win, 'ui/message', MSG)).result).toEqual({})
    expect(p.asks).toEqual(['message'])
    expect(p.messages).toHaveLength(3)
  })

  test('revoked: the next call is refused, without asking again', async () => {
    const { host, win, p } = attached(port(['message'], true))
    await call(host, win, 'ui/initialize')
    expect((await call(host, win, 'ui/message', MSG)).result).toEqual({})
    p.grants.delete('message')
    expect(code(await call(host, win, 'ui/message', MSG))).toBe(ERROR.notGranted)
    expect(p.asks).toEqual([])
    expect(p.messages).toHaveLength(1)
  })

  test("why ttyld said no never reaches the page", async () => {
    const { host, win, p } = attached(port(['message']))
    await call(host, win, 'ui/initialize')
    p.failWith = new Error('no open mate `c_secret`')
    const r = await call(host, win, 'ui/message', MSG)
    expect(r.error).toEqual({ code: ERROR.failed, message: 'the call failed' })
    expect(JSON.stringify(win.posted)).not.toContain('c_secret')
  })

  test('a frame loaded again, or gone, gets no answer to a call it made before', async () => {
    const host = createFrameHost()
    const win = new Win()
    let release = () => {}
    const p = port(['state'])
    const asked = new Promise<void>((called) => {
      p.state = () =>
        new Promise((resolve) => {
          release = () => resolve({ ticks: [1] })
          called()
        })
    })
    const detach = host.attach(() => win, p)
    await call(host, win, 'ui/initialize')
    const pending = host.receive({ source: win, data: { jsonrpc: '2.0', id: 99, method: 'ttyl/state/get' } })
    await asked
    // A new URL for the same frame is a new load: the tab detaches the old one.
    detach()
    host.attach(() => win, port(['state']))
    release()
    await pending
    expect(win.posted.some((m: any) => m.id === 99)).toBe(false)
    // And the new load starts over: it must call ui/initialize itself.
    expect(code(await call(host, win, 'ttyl/state/get'))).toBe(ERROR.notInitialized)
  })
})
