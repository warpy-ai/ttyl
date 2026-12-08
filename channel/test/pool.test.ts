import { describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AgentPool, connectPool, poolKey, servePool, type PoolOpenRequest } from '../src/pool.ts'
import { Rpc, type Transport } from '../src/rpc.ts'

/** Fake child process transport for deterministic pool tests. */
function fakeChild() {
  let onLine: (l: string) => void = () => {}
  let onClose: (why: string) => void = () => {}
  const received: any[] = []
  let closed = false
  const transport: Transport = {
    write: (line) => received.push(JSON.parse(line)),
    onLine: (cb) => (onLine = cb),
    onClose: (cb) => (onClose = cb),
    close: () => {
      closed = true
    },
  }
  return {
    transport,
    received,
    get closed() {
      return closed
    },
    emit(msg: Record<string, unknown>) {
      onLine(JSON.stringify(msg))
    },
    crash(why = 'child crashed') {
      closed = true
      onClose(why)
    },
  }
}

function attachRpc(pool: AgentPool, req: PoolOpenRequest, jsonrpc: boolean) {
  let lineCb: (l: string) => void = () => {}
  let closeCb: (why: string) => void = () => {}
  let closed = false
  const lease = pool.open(
    req,
    (line) => lineCb(line),
    (why) => {
      if (closed) return
      closed = true
      closeCb(why ?? 'closed')
    },
  )
  const transport: Transport = {
    write: (line) => lease.send(line),
    onLine: (cb) => (lineCb = cb),
    onClose: (cb) => (closeCb = cb),
    close: () => {
      closed = true
      lease.detach()
    },
  }
  return new Rpc(transport, { jsonrpc })
}

describe('AgentPool', () => {
  test('poolKey ignores per-mate TTYL_TOOLS_SOCKET', () => {
    const a = poolKey({ protocol: 'acp', command: 'agy', args: ['acp'], env: { PATH: '/usr/bin', TTYL_TOOLS_SOCKET: '/tmp/a.sock' } })
    const b = poolKey({ protocol: 'acp', command: 'agy', args: ['acp'], env: { PATH: '/usr/bin', TTYL_TOOLS_SOCKET: '/tmp/b.sock' } })
    expect(a).toBe(b)
  })

  test('multiplexes two ACP mates on one warm child, caches initialize, and isolates sessions & permissions', async () => {
    const children: ReturnType<typeof fakeChild>[] = []
    const pool = new AgentPool({
      idleMs: 60_000,
      spawnTransport: () => {
        const c = fakeChild()
        children.push(c)
        return c.transport
      },
    })
    const req: PoolOpenRequest = { type: 'open', protocol: 'acp', command: 'agy', args: ['acp'], cwd: '/repo', env: { PATH: '/usr/bin' } }

    const rpc1 = attachRpc(pool, req, true)
    const rpc2 = attachRpc(pool, req, true)
    expect(children).toHaveLength(1)
    const child = children[0]!

    // Both mates send initialize; child only receives one initialize request.
    const init1 = rpc1.request('initialize', { protocolVersion: 1 })
    const init2 = rpc2.request('initialize', { protocolVersion: 1 })
    expect(child.received).toHaveLength(1)
    expect(child.received[0].method).toBe('initialize')

    child.emit({ jsonrpc: '2.0', id: child.received[0].id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } })
    expect(await init1).toEqual({ protocolVersion: 1, agentCapabilities: { loadSession: true } })
    expect(await init2).toEqual({ protocolVersion: 1, agentCapabilities: { loadSession: true } })

    // Each mate opens its own session.
    const s1P = rpc1.request('session/new', { cwd: '/repo/a' })
    const s2P = rpc2.request('session/new', { cwd: '/repo/b' })
    const new1 = child.received[1]
    const new2 = child.received[2]
    child.emit({ jsonrpc: '2.0', id: new1.id, result: { sessionId: 'sess_1' } })
    child.emit({ jsonrpc: '2.0', id: new2.id, result: { sessionId: 'sess_2' } })
    expect((await s1P).sessionId).toBe('sess_1')
    expect((await s2P).sessionId).toBe('sess_2')

    // Notifications route strictly by sessionId.
    const seen1: string[] = []
    const seen2: string[] = []
    rpc1.on('session/update', (p) => seen1.push(p.update.text))
    rpc2.on('session/update', (p) => seen2.push(p.update.text))
    child.emit({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'sess_1', update: { text: 'hello 1' } } })
    child.emit({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'sess_2', update: { text: 'hello 2' } } })
    await Bun.sleep(1)
    expect(seen1).toEqual(['hello 1'])
    expect(seen2).toEqual(['hello 2'])

    // Server-initiated permission request routes to mate 2 and returns its answer with the original server id.
    rpc1.handle('session/request_permission', () => ({ outcome: { outcome: 'selected', optionId: 'wrong' } }))
    rpc2.handle('session/request_permission', () => ({ outcome: { outcome: 'selected', optionId: 'allow_once' } }))
    child.emit({ jsonrpc: '2.0', id: 'srv-perm-9', method: 'session/request_permission', params: { sessionId: 'sess_2' } })
    await Bun.sleep(5)
    const reply = child.received.at(-1)
    expect(reply).toEqual({ jsonrpc: '2.0', id: 'srv-perm-9', result: { outcome: { outcome: 'selected', optionId: 'allow_once' } } })

    rpc1.close()
    rpc2.close()
    pool.closeAll()
  })

  test('multiplexes Codex threads, deduplicates initialized, and keeps child warm across mate hibernate/wake', async () => {
    const children: ReturnType<typeof fakeChild>[] = []
    const pool = new AgentPool({
      idleMs: 60_000,
      spawnTransport: () => {
        const c = fakeChild()
        children.push(c)
        return c.transport
      },
    })
    const req: PoolOpenRequest = { type: 'open', protocol: 'codex', command: 'codex', args: ['app-server'], cwd: '/repo', env: { PATH: '/usr/bin' } }

    // Mate 1 initializes and starts a thread, then hibernates (closes lease).
    const rpc1 = attachRpc(pool, req, false)
    const init1 = rpc1.request('initialize', { clientInfo: { name: 'ttyl' } })
    const child = children[0]!
    child.emit({ id: child.received[0].id, result: { userAgent: 'ttyl/0.160.0' } })
    await init1
    rpc1.notify('initialized')
    expect(child.received.filter((m) => m.method === 'initialized')).toHaveLength(1)
    rpc1.close()
    expect(child.closed).toBe(false)

    // Mate 2 wakes up: reuses the warm child and gets cached initialize instantly without a second child spawn.
    const rpc2 = attachRpc(pool, req, false)
    expect(children).toHaveLength(1)
    const init2 = await rpc2.request('initialize', { clientInfo: { name: 'ttyl' } })
    expect(init2).toEqual({ userAgent: 'ttyl/0.160.0' })
    rpc2.notify('initialized')
    expect(child.received.filter((m) => m.method === 'initialized')).toHaveLength(1)

    // Pre-bound thread/resume receives early deltas before thread/resume replies.
    const deltas: string[] = []
    rpc2.on('item/agentMessage/delta', (p) => deltas.push(p.delta))
    const resumeP = rpc2.request('thread/resume', { threadId: 'thr_99' })
    child.emit({ method: 'item/agentMessage/delta', params: { threadId: 'thr_99', delta: 'early' } })
    const resumeReq = child.received.at(-1)
    child.emit({ id: resumeReq.id, result: { thread: { id: 'thr_99' } } })
    await resumeP
    await Bun.sleep(1)
    expect(deltas).toEqual(['early'])

    rpc2.close()
    pool.closeAll()
  })

  test('evicts idle servers after idleMs and respawns after child crash', async () => {
    const children: ReturnType<typeof fakeChild>[] = []
    const pool = new AgentPool({
      idleMs: 25,
      spawnTransport: () => {
        const c = fakeChild()
        children.push(c)
        return c.transport
      },
    })
    const req: PoolOpenRequest = { type: 'open', protocol: 'acp', command: 'gemini', args: ['--experimental-acp'], cwd: '/repo', env: {} }

    const rpc1 = attachRpc(pool, req, true)
    expect(pool.size).toBe(1)
    rpc1.close()
    await Bun.sleep(50)
    expect(children[0]!.closed).toBe(true)
    expect(pool.size).toBe(0)

    // Next mate spawns a fresh server; if it crashes, lease sees onClose and server is evicted.
    const rpc2 = attachRpc(pool, req, true)
    expect(children).toHaveLength(2)
    let closedWhy = ''
    rpc2.onClose = (w) => (closedWhy = w)
    children[1]!.crash('boom')
    expect(closedWhy).toBe('boom')
    expect(pool.size).toBe(0)
  })

  test('servePool + connectPool work end-to-end over a Unix socket', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ttyl-pool-'))
    const sock = join(dir, 'pool.sock')
    const child = fakeChild()
    const broker = await servePool(sock, { idleMs: 60_000, spawnTransport: () => child.transport })
    try {
      const t = await connectPool(sock, { protocol: 'acp', command: 'agy', args: ['acp'], cwd: '/repo', env: {} })
      const rpc = new Rpc(t, { jsonrpc: true })
      const p = rpc.request('initialize', { protocolVersion: 1 })
      await Bun.sleep(10)
      expect(child.received).toHaveLength(1)
      child.emit({ jsonrpc: '2.0', id: child.received[0].id, result: { ok: true } })
      expect(await p).toEqual({ ok: true })
      rpc.close()
    } finally {
      broker.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
