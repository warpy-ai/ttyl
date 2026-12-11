// Mates on one shared agent process (src/pool.ts), driven end to end
// through their turn workers: each keeps its own folder and permissions,
// and a crash of the shared agent starts it again and resumes every session.

import { describe, expect, test } from 'bun:test'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createAcp } from '../src/acp.ts'
import { agentEnv } from '../src/agent-env.ts'
import { AGENTS } from '../src/agents.ts'
import { createCodex } from '../src/codex.ts'
import { AgentPool, type PoolOpenRequest } from '../src/pool.ts'
import type { ChannelFrame, EventMeta, PermissionMode, Request } from '../src/protocol.ts'
import { Rpc, type Transport } from '../src/rpc.ts'
import type { Hub } from '../src/tools.ts'
import { createTurnWorker } from '../src/turns.ts'

const tick = (ms = 10) => new Promise((r) => setTimeout(r, ms))

class FakeHub implements Hub {
  requests: Request[] = []
  sent: ChannelFrame[] = []
  async request(req: Request) {
    this.requests.push(req)
  }
  async publish(): Promise<never> {
    throw new Error('not used')
  }
  async preview(): Promise<never> {
    throw new Error('not used')
  }
  send(frame: ChannelFrame) {
    this.sent.push(frame)
  }
  replies() {
    return this.requests.flatMap((r) => (r.type === 'reply' ? [r.text] : []))
  }
}

const owner = (msg_id: string): EventMeta => ({ mate_id: 'c_1', msg_id, kind: 'chat', sender: 'owner' })

/**
 * One agent process as the pool sees it. `answer` gives each request's
 * result (or `undefined` to leave it waiting); `crash` ends the process.
 */
function fakeAgent(jsonrpc: boolean, answer: (m: any, send: (o: object) => void) => unknown) {
  const seen: any[] = []
  let line: (l: string) => void = () => {}
  let close: (why: string) => void = () => {}
  const send = (o: object) => queueMicrotask(() => line(JSON.stringify(jsonrpc ? { jsonrpc: '2.0', ...o } : o)))
  const transport: Transport = {
    write(l) {
      const m = JSON.parse(l)
      seen.push(m)
      if (!m.method || m.id === undefined) return
      const result = answer(m, send)
      if (result !== undefined) send({ id: m.id, result })
    },
    onLine: (cb) => (line = cb),
    onClose: (cb) => (close = cb),
    close: () => {},
  }
  return { transport, seen, send, crash: (why = 'the agent crashed') => close(why), of: (method: string) => seen.filter((m) => m.method === method) }
}

/** A worker's transport: a lease on the pool, as connectPool gives over the socket. */
function lease(pool: AgentPool, req: PoolOpenRequest): Transport {
  let lineCb: (l: string) => void = () => {}
  let closeCb: (why: string) => void = () => {}
  let closed = false
  const l = pool.open(
    req,
    (line) => lineCb(line),
    (why) => {
      if (closed) return
      closed = true
      queueMicrotask(() => closeCb(why ?? 'pooled agent closed'))
    },
  )
  return {
    write: (line) => l.send(line),
    onLine: (cb) => (lineCb = cb),
    onClose: (cb) => (closeCb = cb),
    close: () => {
      closed = true
      l.detach()
    },
  }
}

/** Codex's app server: threads, resumes and one-line turns, unless `hold` keeps turns running. */
function fakeCodex(o: { hold?: boolean } = {}) {
  let threads = 0
  return fakeAgent(false, (m, send) => {
    if (m.method === 'initialize') return { userAgent: 'ttyl/0.175.0 (Mac OS 26.6.2; arm64)' }
    if (m.method === 'thread/start') return { thread: { id: `thr_${++threads}` } }
    if (m.method === 'thread/resume') return { thread: { id: m.params.threadId } }
    if (m.method === 'turn/start') {
      const threadId = m.params.threadId
      const id = `turn_${threadId}`
      send({ id: m.id, result: { turn: { id } } })
      if (o.hold) return
      send({ method: 'item/completed', params: { threadId, turnId: id, item: { type: 'agentMessage', id: 'i1', text: `hi from ${threadId}` } } })
      send({ method: 'turn/completed', params: { threadId, turn: { id, status: 'completed', error: null } } })
    }
    return undefined
  })
}

/** An ACP agent that loads sessions and answers each prompt in one line, unless `hold`. */
function fakeAcp(o: { hold?: boolean } = {}) {
  let sessions = 0
  const modes = { currentModeId: 'default', availableModes: [{ id: 'default' }, { id: 'plan' }, { id: 'autoEdit' }] }
  return fakeAgent(true, (m, send) => {
    if (m.method === 'initialize') return { protocolVersion: 1, agentCapabilities: { loadSession: true } }
    if (m.method === 'session/new') return { sessionId: `ses_${++sessions}`, modes }
    if (m.method === 'session/load') return { modes }
    if (m.method === 'session/set_mode') return {}
    if (m.method === 'session/prompt') {
      if (o.hold) return
      const sessionId = m.params.sessionId
      send({ method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `hi from ${sessionId}` } } } })
      return { stopReason: 'end_turn' }
    }
    return undefined
  })
}

type Fake = ReturnType<typeof fakeAgent>

/** A pool whose processes are fakes made by `make`, kept in start order. */
function poolOf(make: () => Fake) {
  const started: Fake[] = []
  const pool = new AgentPool({
    idleMs: 60_000,
    spawnTransport: () => {
      const f = make()
      started.push(f)
      return f.transport
    },
  })
  return { pool, started }
}

const CODEX: PoolOpenRequest = { type: 'open', protocol: 'codex', command: 'codex', args: ['app-server'], cwd: '/', env: { PATH: '/usr/bin' } }
const AGY: PoolOpenRequest = { type: 'open', protocol: 'acp', command: 'agy', args: ['acp'], cwd: '/', env: { PATH: '/usr/bin' } }
const antigravity = AGENTS.find((a) => a.id === 'antigravity')!

/** A Codex mate in folder `cwd`, on the shared pool. */
function codexMate(pool: AgentPool, cwd: string, mode: PermissionMode = 'auto') {
  const hub = new FakeHub()
  const home = mkdtempSync(join(tmpdir(), 'ttyl-shared-'))
  const worker = createTurnWorker({
    hub,
    backend: (ask, live, background, gone) =>
      createCodex({ rpc: new Rpc(lease(pool, CODEX)), ask, live, cwd, writableRoots: [], instructions: '', home, version: '0', background, gone }),
  })
  worker.control({ type: 'settings', permission_mode: mode })
  return { hub, worker, home }
}

/** An Antigravity mate in folder `cwd`, on the shared pool. */
function acpMate(pool: AgentPool, cwd: string, mode: PermissionMode = 'auto') {
  const hub = new FakeHub()
  const home = mkdtempSync(join(tmpdir(), 'ttyl-shared-'))
  const worker = createTurnWorker({
    hub,
    backend: (ask, live, _background, gone) =>
      createAcp({ rpc: new Rpc(lease(pool, AGY), { jsonrpc: true }), agent: antigravity, ask, live, cwd, instructions: '', home, version: '0', gone }),
  })
  worker.control({ type: 'settings', permission_mode: mode })
  return { hub, worker, home }
}

describe('a crashed shared agent', () => {
  test('Codex is started once again and each mate resumes its own thread in its own folder', async () => {
    const { pool, started } = poolOf(() => fakeCodex())
    const a = codexMate(pool, '/work/a')
    const b = codexMate(pool, '/work/b')
    a.worker.warm()
    b.worker.warm()
    await tick()
    expect(started).toHaveLength(1)
    // The fake numbers threads in the order it starts them.
    const first = started[0]!.of('thread/start').map((m, i) => [`thr_${i + 1}`, m.params.cwd])
    expect(first.map(([, cwd]) => cwd).sort()).toEqual(['/work/a', '/work/b'])

    started[0]!.crash()
    await tick()

    // One new process for both mates, and each thread resumed in its own folder.
    expect(started).toHaveLength(2)
    const resumed = started[1]!.of('thread/resume').map((m) => [m.params.threadId, m.params.cwd])
    expect(resumed.sort()).toEqual(first.sort())
    expect(started[1]!.of('thread/start')).toHaveLength(0)

    // The next message just works, on the mate's own resumed thread.
    const aThread = first.find(([, cwd]) => cwd === '/work/a')![0]
    a.worker.deliver('hello', owner('m1'))
    await a.worker.idle()
    expect(a.hub.replies()).toEqual([`hi from ${aThread}`])
    a.worker.close()
    b.worker.close()
    pool.closeAll()
  })

  test('an ACP agent is started once again and each mate loads its own session in its own folder', async () => {
    const { pool, started } = poolOf(() => fakeAcp())
    const a = acpMate(pool, '/work/a')
    const b = acpMate(pool, '/work/b')
    a.worker.warm()
    b.worker.warm()
    await tick()
    const first = started[0]!.of('session/new').map((m, i) => [`ses_${i + 1}`, m.params.cwd])
    expect(first.map(([, cwd]) => cwd).sort()).toEqual(['/work/a', '/work/b'])

    started[0]!.crash()
    await tick()

    expect(started).toHaveLength(2)
    const loaded = started[1]!.of('session/load').map((m) => [m.params.sessionId, m.params.cwd])
    expect(loaded.sort()).toEqual(first.sort())
    expect(started[1]!.of('session/new')).toHaveLength(0)

    const bSession = first.find(([, cwd]) => cwd === '/work/b')![0]
    b.worker.deliver('hello', owner('m1'))
    await b.worker.idle()
    expect(b.hub.replies()).toEqual([`hi from ${bSession}`])
    a.worker.close()
    b.worker.close()
    pool.closeAll()
  })

  test('a turn it was running fails and says so; the next one runs on the resumed thread', async () => {
    let n = 0
    const { pool, started } = poolOf(() => fakeCodex({ hold: n++ === 0 }))
    const a = codexMate(pool, '/work/a')
    a.worker.deliver('long job', owner('m1'))
    await tick()
    expect(started[0]!.of('turn/start')).toHaveLength(1)

    started[0]!.crash('codex exited (SIGKILL)')
    await a.worker.idle()
    expect(a.hub.replies()).toEqual(['Something went wrong: codex exited (SIGKILL)'])

    a.worker.deliver('again', owner('m2'))
    await a.worker.idle()
    expect(started).toHaveLength(2)
    expect(started[1]!.of('thread/resume').map((m) => m.params.threadId)).toEqual(['thr_1'])
    expect(a.hub.replies().at(-1)).toBe('hi from thr_1')
    a.worker.close()
    pool.closeAll()
  })

  test('one that goes away again right after is left for the next message to start', async () => {
    const { pool, started } = poolOf(() => fakeCodex())
    const a = codexMate(pool, '/work/a')
    a.worker.warm()
    await tick()
    started[0]!.crash()
    await tick()
    expect(started).toHaveLength(2)
    // A crash loop doesn't spin: the second crash starts nothing.
    started[1]!.crash()
    await tick(50)
    expect(started).toHaveLength(2)

    a.worker.deliver('hello', owner('m1'))
    await a.worker.idle()
    expect(started).toHaveLength(3)
    expect(a.hub.replies()).toEqual(['hi from thr_1'])
    a.worker.close()
    pool.closeAll()
  })
})

/** The env mate `n`'s worker gives its agent, from the one ttyld gives the worker (sdk-main). */
const workerEnv = (n: string) =>
  agentEnv({
    PATH: '/usr/bin',
    HOME: '/h',
    TTYL_ENV_FILE: `/data/mates/${n}/env`,
    TTYL_TOOLS_SOCKET: `/data/mates/${n}/tools-1.sock`,
    TTYL_ARTIFACTS: `/data/mates/${n}/artifacts`,
    TTYL_PROJECT_MEMORY: '/data/projects/p_1/memory',
    TTYL_MATE_MEMORY: `/data/memory/mates/${n}`,
  })

/** Antigravity mate `n` as sdk-main starts it: its folder, env, ttyl MCP server and tools socket. */
function antigravityMate(pool: AgentPool, n: string, mode: PermissionMode) {
  const hub = new FakeHub()
  const home = mkdtempSync(join(tmpdir(), 'ttyl-shared-'))
  const cwd = `/work/${n}`
  const worker = createTurnWorker({
    hub,
    shellSocket: `/data/mates/${n}/tools.sock`,
    backend: (ask, live, _background, gone) =>
      createAcp({
        rpc: new Rpc(lease(pool, { ...AGY, cwd, env: workerEnv(n) }), { jsonrpc: true }),
        agent: antigravity,
        ask,
        live,
        cwd,
        instructions: '',
        home,
        version: '0',
        gone,
        mcpServers: { ttyl: { type: 'stdio', command: 'ttyl-channel', args: [], env: { TTYL_TOOLS: `/data/mates/${n}/mcp.sock` } } },
      }),
  })
  worker.control({ type: 'settings', permission_mode: mode })
  return { hub, worker, cwd }
}

describe('mates on one shared agent', () => {
  test('five Antigravity mates run on one agy, each session in its own folder with its own tools and mode', async () => {
    const { pool, started } = poolOf(() => fakeAcp())
    const names = ['a', 'b', 'c', 'd', 'e']
    const mates = names.map((n, i) => antigravityMate(pool, n, i % 2 ? 'plan' : 'auto'))
    for (const m of mates) m.worker.deliver('hello', owner('m1'))
    for (const m of mates) await m.worker.idle()
    expect(started).toHaveLength(1)

    const agy = started[0]!
    // The fake numbers sessions in the order it opens them.
    const sessions = new Map(agy.of('session/new').map((m, i) => [m.params.cwd, { id: `ses_${i + 1}`, mcp: m.params.mcpServers }]))
    const modes = new Map(agy.of('session/set_mode').map((m) => [m.params.sessionId, m.params.modeId]))
    names.forEach((n, i) => {
      const s = sessions.get(`/work/${n}`)!
      expect(s.mcp).toEqual([{ name: 'ttyl', command: 'ttyl-channel', args: [], env: [{ name: 'TTYL_TOOLS', value: `/data/mates/${n}/mcp.sock` }] }])
      expect(modes.get(s.id)).toBe(i % 2 ? 'plan' : 'autoEdit')
      expect(mates[i]!.hub.replies()).toEqual([`hi from ${s.id}`])
    })
    for (const m of mates) m.worker.close()
    pool.closeAll()
  })

  test('a permission request reaches only the mate whose session asked; its own ttyl command needs no card', async () => {
    const { pool, started } = poolOf(() => fakeAcp({ hold: true }))
    const a = antigravityMate(pool, 'a', 'ask')
    const b = antigravityMate(pool, 'b', 'ask')
    a.worker.deliver('clean up', owner('m1'))
    b.worker.deliver('look around', owner('m2'))
    await tick()
    expect(started).toHaveLength(1)
    const agy = started[0]!
    const aSession = `ses_${agy.of('session/new').findIndex((m) => m.params.cwd === '/work/a') + 1}`
    const options = [
      { optionId: 'yes', kind: 'allow_once' },
      { optionId: 'no', kind: 'reject_once' },
    ]
    const shell = (id: string, command: string) =>
      agy.send({ id, method: 'session/request_permission', params: { sessionId: aSession, toolCall: { kind: 'execute', title: command, rawInput: { command } }, options } })
    const answer = (id: string) => agy.seen.find((m) => m.id === id && !m.method)?.result?.outcome
    const cards = (h: FakeHub) => h.sent.filter((f) => f.type === 'permission_request') as { request_id: string }[]

    shell('p1', `TTYL_TOOLS_SOCKET='/data/mates/a/tools.sock' ttyl handoff eng "fix the login"`)
    await tick()
    expect(answer('p1')).toEqual({ outcome: 'selected', optionId: 'yes' })
    expect(cards(a.hub)).toEqual([])

    // Another mate's socket is a card like any other command, on a's box alone.
    shell('p2', `TTYL_TOOLS_SOCKET='/data/mates/b/tools.sock' ttyl handoff eng "fix the login"`)
    await tick()
    expect(cards(a.hub)).toHaveLength(1)
    expect(cards(b.hub)).toEqual([])
    expect(answer('p2')).toBeUndefined()
    a.worker.verdict(cards(a.hub)[0]!.request_id, 'deny')
    await tick()
    expect(answer('p2')).toEqual({ outcome: 'selected', optionId: 'no' })
    a.worker.close()
    b.worker.close()
    pool.closeAll()
  })
})

describe('a mate that leaves a shared agent', () => {
  test('ACP: its prompt is cancelled and its permission request answered cancelled; the other mate keeps running', async () => {
    const { pool, started } = poolOf(() => fakeAcp({ hold: true }))
    const a = antigravityMate(pool, 'a', 'ask')
    const b = antigravityMate(pool, 'b', 'ask')
    a.worker.deliver('long job', owner('m1'))
    b.worker.deliver('other job', owner('m2'))
    await tick()
    const agy = started[0]!
    const id = (cwd: string) => `ses_${agy.of('session/new').findIndex((m) => m.params.cwd === cwd) + 1}`
    const options = [{ optionId: 'yes', kind: 'allow_once' }]
    agy.send({ id: 'p1', method: 'session/request_permission', params: { sessionId: id('/work/a'), toolCall: { kind: 'execute', title: 'rm x', rawInput: { command: 'rm x' } }, options } })
    await tick()

    a.worker.close()
    await tick()

    expect(agy.of('session/cancel').map((m) => m.params.sessionId)).toEqual([id('/work/a')])
    expect(agy.seen.find((m) => m.id === 'p1' && !m.method)?.result?.outcome).toEqual({ outcome: 'cancelled' })
    // b's prompt is still running, and its session keeps getting its updates.
    agy.send({ method: 'session/update', params: { sessionId: id('/work/b'), update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'still here' } } } })
    agy.send({ id: 'x', method: 'session/request_permission', params: { sessionId: id('/work/b'), toolCall: { kind: 'execute', title: 'ls', rawInput: { command: 'ls' } }, options } })
    await tick()
    expect(agy.of('session/cancel')).toHaveLength(1)
    expect(b.hub.sent.some((f) => f.type === 'permission_request')).toBe(true)
    b.worker.close()
    pool.closeAll()
  })

  test('Codex: its running turn is interrupted on its thread; the other mate keeps running', async () => {
    const { pool, started } = poolOf(() => fakeCodex({ hold: true }))
    const a = codexMate(pool, '/work/a')
    const b = codexMate(pool, '/work/b')
    a.worker.deliver('long job', owner('m1'))
    b.worker.deliver('other job', owner('m2'))
    await tick()
    const codex = started[0]!
    expect(codex.of('turn/start')).toHaveLength(2)
    const threadOf = (cwd: string) => codex.of('thread/start').findIndex((m) => m.params.cwd === cwd) + 1

    a.worker.close()
    await tick()

    const aThread = `thr_${threadOf('/work/a')}`
    expect(codex.of('turn/interrupt').map((m) => m.params)).toEqual([{ threadId: aThread, turnId: `turn_${aThread}` }])
    b.worker.close()
    await tick()
    expect(codex.of('turn/interrupt')).toHaveLength(2)
    pool.closeAll()
  })
})
