import { describe, expect, test } from 'bun:test'
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { agentEnv } from '../src/agent-env.ts'
import { AgentPool, connectPool, dropDeadPools, poolKey, PoolAlreadyRunning, poolSocketIn, servePool, type PoolOpenRequest } from '../src/pool.ts'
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
  test("mates on one agent and login share one child, Codex or ACP; nothing of one mate's goes in it", () => {
    // The env a worker gives its agent, from the env ttyld gave the worker.
    const mate = (n: string, extra: Record<string, string> = {}) =>
      agentEnv({
        PATH: '/usr/bin',
        HOME: '/h',
        TTYL_ENV_FILE: `/mates/${n}/env`,
        TTYL_TOOLS_SOCKET: `/tmp/${n}.sock`,
        TTYL_ARTIFACTS: `/mates/${n}/artifacts`,
        TTYL_PROJECT_MEMORY: `/projects/${n}`,
        TTYL_MATE_MEMORY: `/memory/mates/${n}`,
        ...extra,
      })
    const key = (protocol: 'codex' | 'acp', env: Record<string, string>) => poolKey({ protocol, command: 'x', args: [], env })
    for (const protocol of ['codex', 'acp'] as const) {
      expect(key(protocol, mate('a'))).toBe(key(protocol, mate('b')))
      // A workspace's own variables (an agent's API key can live there) only a process can carry.
      expect(key(protocol, mate('a', { OPENAI_API_KEY: '1' }))).not.toBe(key(protocol, mate('b', { OPENAI_API_KEY: '2' })))
    }
    expect(key('codex', mate('a'))).not.toBe(key('acp', mate('a')))
    // Set but empty: `ttyl` in the shared shell still refuses the owner's commands.
    expect(Object.entries(mate('a')).filter(([k]) => k.startsWith('TTYL_'))).toEqual([['TTYL_TOOLS_SOCKET', '']])
  })

  test("a shared child runs in the pool's folder, never in the first mate's", () => {
    const cwds: string[] = []
    const pool = new AgentPool({
      cwd: '/data',
      spawnTransport: (_command, _args, o) => {
        cwds.push(o.cwd)
        return fakeChild().transport
      },
    })
    const req: PoolOpenRequest = { type: 'open', protocol: 'acp', command: 'agy', args: ['acp'], cwd: '/repo/a', env: { PATH: '/usr/bin' } }
    attachRpc(pool, req, true)
    attachRpc(pool, { ...req, cwd: '/repo/b' }, true)
    expect(cwds).toEqual(['/data'])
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

  test("Codex lets go of a thread before the mate's next worker resumes it, so the new worker's sockets apply", async () => {
    const child = fakeChild()
    const pool = new AgentPool({ idleMs: 1000, spawnTransport: () => child.transport })
    const req: PoolOpenRequest = { type: 'open', protocol: 'codex', command: 'codex', args: ['app-server'], cwd: '/repo', env: {} }
    const methods = () => child.received.map((m) => m.method)
    const config = (sock: string) => ({ shell_environment_policy: { set: { TTYL_TOOLS_SOCKET: sock } } })

    const first = attachRpc(pool, req, false)
    const started = first.request('thread/start', { config: config('tools-1.sock') })
    child.emit({ id: child.received.at(-1).id, result: { thread: { id: 'thr_1' } } })
    await started
    // Its own worker resuming it changes nothing.
    const again = first.request('thread/resume', { threadId: 'thr_1' })
    child.emit({ id: child.received.at(-1).id, result: { thread: { id: 'thr_1' } } })
    await again
    first.close()

    for (const [i, answer] of [{ result: { status: 'unsubscribed' } }, { error: { code: -32601, message: 'unknown method' } }].entries()) {
      const next = attachRpc(pool, req, false)
      child.received.length = 0
      const sock = `tools-${i + 2}.sock`
      const resumed = next.request('thread/resume', { threadId: 'thr_1', config: config(sock) })
      // The resume waits until the thread is let go; a Codex that can't do it resumes anyway.
      expect(methods()).toEqual(['thread/unsubscribe'])
      expect(child.received[0].params).toEqual({ threadId: 'thr_1' })
      child.emit({ id: child.received[0].id, ...answer })
      expect(methods()).toEqual(['thread/unsubscribe', 'thread/resume'])
      expect(child.received[1].params.config).toEqual(config(sock))
      child.emit({ id: child.received[1].id, result: { thread: { id: 'thr_1' } } })
      expect(await resumed).toEqual({ thread: { id: 'thr_1' } })
      next.close()
    }

    // A worker that leaves meanwhile resumes nothing.
    const gone = attachRpc(pool, req, false)
    child.received.length = 0
    gone.request('thread/resume', { threadId: 'thr_1' }).catch(() => {})
    gone.close()
    child.emit({ id: child.received[0].id, result: { status: 'unsubscribed' } })
    expect(methods()).toEqual(['thread/unsubscribe'])
    pool.closeAll()
  })

  test('a thread whose turn is still ending is let go when it ends', async () => {
    const child = fakeChild()
    const pool = new AgentPool({ idleMs: 1000, spawnTransport: () => child.transport })
    const req: PoolOpenRequest = { type: 'open', protocol: 'codex', command: 'codex', args: ['app-server'], cwd: '/repo', env: {} }
    const first = attachRpc(pool, req, false)
    const started = first.request('thread/start', {})
    child.emit({ id: child.received.at(-1).id, result: { thread: { id: 'thr_1' } } })
    await started
    child.emit({ method: 'turn/started', params: { threadId: 'thr_1', turn: { id: 't1' } } })
    first.close()
    expect(child.received.at(-1).method).toBe('turn/interrupt')

    const next = attachRpc(pool, req, false)
    child.received.length = 0
    const resumed = next.request('thread/resume', { threadId: 'thr_1' })
    expect(child.received).toEqual([])
    child.emit({ method: 'turn/completed', params: { threadId: 'thr_1', turn: { id: 't1', status: 'interrupted' } } })
    expect(child.received.map((m) => m.method)).toEqual(['thread/unsubscribe'])
    child.emit({ id: child.received[0].id, result: { status: 'unsubscribed' } })
    child.emit({ id: child.received[1].id, result: { thread: { id: 'thr_1' } } })
    await resumed
    next.close()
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

  test('Codex gets `initialized` before any lease follow-up, even when two mates initialize together', async () => {
    const children: ReturnType<typeof fakeChild>[] = []
    const pool = new AgentPool({
      idleMs: 60_000,
      spawnTransport: () => {
        const c = fakeChild()
        children.push(c)
        return c.transport
      },
    })
    const req: PoolOpenRequest = { type: 'open', protocol: 'codex', command: 'codex', args: ['app-server'], cwd: '/r', env: {} }
    const rpc1 = attachRpc(pool, req, false)
    const rpc2 = attachRpc(pool, req, false)
    const child = children[0]!
    const i1 = rpc1.request('initialize', {})
    const i2 = rpc2.request('initialize', {})
    child.emit({ id: child.received[0].id, result: { userAgent: 'c' } })
    // Mate 2 follows up at once, before mate 1 sent its own `initialized`.
    await i2
    rpc2.request('thread/start', {}).catch(() => {})
    await i1
    const order = child.received.map((m) => m.method)
    expect(order).toEqual(['initialize', 'initialized', 'thread/start'])
    rpc1.close()
    rpc2.close()
    pool.closeAll()
  })

  test('a child that dies mid-initialize fails the waiting mates instead of hanging them', async () => {
    const children: ReturnType<typeof fakeChild>[] = []
    const pool = new AgentPool({
      idleMs: 60_000,
      spawnTransport: () => {
        const c = fakeChild()
        children.push(c)
        return c.transport
      },
    })
    const req: PoolOpenRequest = { type: 'open', protocol: 'codex', command: 'codex', args: ['app-server'], cwd: '/r', env: {} }
    const rpc = attachRpc(pool, req, false)
    const init = rpc.request('initialize', {}).then(
      () => 'resolved',
      () => 'rejected',
    )
    children[0]!.crash()
    expect(await init).toBe('rejected')
    pool.closeAll()
  })

  test('a late notice for a session that left is dropped, not handed to the mate that is left', async () => {
    const children: ReturnType<typeof fakeChild>[] = []
    const pool = new AgentPool({
      idleMs: 60_000,
      spawnTransport: () => {
        const c = fakeChild()
        children.push(c)
        return c.transport
      },
    })
    const req: PoolOpenRequest = { type: 'open', protocol: 'acp', command: 'agy', args: ['acp'], cwd: '/r', env: {} }
    const rpc1 = attachRpc(pool, req, true)
    const rpc2 = attachRpc(pool, req, true)
    const child = children[0]!
    const s1 = rpc1.request('session/new', {})
    child.emit({ jsonrpc: '2.0', id: child.received[0].id, result: { sessionId: 'gone' } })
    await s1
    rpc1.close()
    const seen: string[] = []
    rpc2.on('session/update', (p) => seen.push(p.update.text))
    child.emit({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'gone', update: { text: 'leak' } } })
    await Bun.sleep(1)
    expect(seen).toEqual([])
    // A request about the gone session is refused so the child doesn't stall.
    child.emit({ jsonrpc: '2.0', id: 'p1', method: 'session/request_permission', params: { sessionId: 'gone' } })
    expect(child.received.at(-1)).toMatchObject({ id: 'p1', error: { code: -32000 } })
    rpc2.close()
    pool.closeAll()
  })

  test('a second broker on a live socket backs off and leaves the first one serving', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ttyl-pool-'))
    const sock = join(dir, 'pool.sock')
    const child = fakeChild()
    const first = await servePool(sock, { idleMs: 60_000, spawnTransport: () => child.transport })
    try {
      await expect(servePool(sock, { idleMs: 60_000 })).rejects.toBeInstanceOf(PoolAlreadyRunning)
      const t = await connectPool(sock, { protocol: 'acp', command: 'agy', args: ['acp'], cwd: '/r', env: {} })
      t.close()
    } finally {
      first.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('after a quick restart the next ttyld has a pool of its own beside the last one', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ttyl-pool-'))
    const [was, is] = [fakeChild(), fakeChild()]
    const req = { protocol: 'acp' as const, command: 'agy', args: ['acp'], cwd: '/r', env: {} }
    const last = await servePool(poolSocketIn(dir, '101'), { idleMs: 60_000, spawnTransport: () => was.transport })
    const next = await servePool(poolSocketIn(dir, '102'), { idleMs: 60_000, spawnTransport: () => is.transport })
    try {
      const t = await connectPool(poolSocketIn(dir, '102'), req)
      let ended = false
      t.onClose(() => (ended = true))
      // The last ttyld's pool notices that it is gone.
      last.close()
      await Bun.sleep(30)
      expect(ended).toBe(false)
      t.close()
    } finally {
      next.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('what a dead ttyld left is cleared, and nothing else', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ttyl-pool-'))
    const [dead, live] = ['agent-pool-2147483646.sock', `agent-pool-${process.pid}.sock`]
    for (const f of [dead, `${dead}.lock`, live, 'agent-pool.sock', 'ttyl.db']) writeFileSync(join(dir, f), '')
    dropDeadPools(dir)
    expect(readdirSync(dir).sort()).toEqual(['agent-pool.sock', live, 'ttyl.db'].sort())
    rmSync(dir, { recursive: true, force: true })
  })

  test('a lock left by a dead broker does not block a new one', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ttyl-pool-'))
    const sock = join(dir, 'pool.sock')
    writeFileSync(`${sock}.lock`, '2147483646')
    const broker = await servePool(sock, { idleMs: 60_000 })
    broker.close()
    rmSync(dir, { recursive: true, force: true })
  })

  test('a pooled agent that closes right after the ack still reports its close', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ttyl-pool-'))
    const sock = join(dir, 'pool.sock')
    const child = fakeChild()
    const broker = await servePool(sock, { idleMs: 60_000, spawnTransport: () => child.transport })
    try {
      const t = await connectPool(sock, { protocol: 'acp', command: 'agy', args: ['acp'], cwd: '/r', env: {} })
      // The child dies before the caller has registered anything.
      child.crash('boom')
      await Bun.sleep(30)
      const why = await new Promise<string>((resolve) => t.onClose(resolve))
      expect(why.length).toBeGreaterThan(0)
    } finally {
      broker.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
