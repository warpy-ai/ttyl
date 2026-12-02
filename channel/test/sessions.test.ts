// The import's ACP helper (src/sessions.ts): it lists an agent's sessions
// or loads one, never starts or prompts a session, and refuses whatever
// the agent asks of it.

import { describe, expect, test } from 'bun:test'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { agentById } from '../src/agents.ts'
import { Rpc, type Transport } from '../src/rpc.ts'
import { listSessions, loadSession, parseRequest } from '../src/sessions.ts'

type Out = { send(o: unknown): void; ask(method: string, params: unknown): Promise<any> }

/** An ACP agent in the same process: `server` answers each request ttyl sends. */
function fakeAgent(server: (msg: any, out: Out) => void) {
  const seen: any[] = []
  let line: (l: string) => void = () => {}
  let nextId = 1000
  const waiting = new Map<number, (r: any) => void>()
  const out: Out = {
    send: (o) => queueMicrotask(() => line(JSON.stringify({ jsonrpc: '2.0', ...(o as object) }))),
    ask: (method, params) =>
      new Promise((resolve) => {
        const id = nextId++
        waiting.set(id, resolve)
        out.send({ id, method, params })
      }),
  }
  const t: Transport = {
    write(l) {
      const m = JSON.parse(l)
      seen.push(m)
      if (m.method === undefined && waiting.has(m.id)) {
        waiting.get(m.id)!(m)
        waiting.delete(m.id)
        return
      }
      server(m, out)
    },
    onLine: (cb) => (line = cb),
    onClose: () => {},
    close: () => {},
  }
  return { rpc: new Rpc(t, { jsonrpc: true }), methods: () => seen.flatMap((m) => (m.method ? [m.method] : [])), seen }
}

const PAGES: Record<string, { sessions: unknown[]; nextCursor?: string }> = {
  first: {
    sessions: [
      { sessionId: 'a1', cwd: '/Users/o/shop', title: 'Fix the login redirect', updatedAt: '2026-11-30T10:00:00Z' },
      { sessionId: 'a2', cwd: '/Users/o/shop', title: null, updatedAt: 1764496800 },
    ],
    nextCursor: 'p2',
  },
  p2: { sessions: [{ sessionId: 'a3', cwd: '/Users/o/site', updatedAt: 1764496800123 }, { cwd: '/no/id' }] },
}

/** Antigravity as measured: it lists in pages and loads a session by replaying it. */
function antigravity(opts: { list?: boolean; load?: boolean } = {}) {
  const asked: any[] = []
  const a = fakeAgent((m, out) => {
    const reply = (result: unknown) => out.send({ id: m.id, result })
    if (m.method === 'initialize')
      return reply({
        protocolVersion: 1,
        agentCapabilities: { loadSession: opts.load !== false, sessionCapabilities: opts.list === false ? {} : { list: {}, close: {} } },
      })
    if (m.method === 'session/list') return reply(PAGES[m.params?.cursor ?? 'first'])
    if (m.method === 'session/load') {
      void (async () => {
        const up = (update: unknown) => out.send({ method: 'session/update', params: { sessionId: m.params.sessionId, update } })
        up({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'Fix the login ' } })
        up({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'redirect' } })
        up({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Reading the router' } })
        up({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Let me look.' } })
        up({ sessionUpdate: 'tool_call', toolCallId: 't1', title: 'Read src/router.ts', kind: 'read' })
        up({ sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'completed', content: [{ type: 'content', content: { type: 'text', text: 'export const routes' } }] })
        // Asks while replaying, as an agent may: each is refused.
        asked.push(await out.ask('session/request_permission', { sessionId: 's', toolCall: { toolCallId: 't1' }, options: [{ optionId: 'yes', kind: 'allow_once' }] }))
        asked.push(await out.ask('fs/read_text_file', { sessionId: 's', path: '/etc/hosts' }))
        up({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Fixed: the redirect ' } })
        up({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'keeps the query.' } })
        up({ sessionUpdate: 'agent_message_chunk', content: { type: 'image', data: 'AA==', mimeType: 'image/png' } })
        up({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'Thanks' } })
        up({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '  \n' } })
        reply({})
      })()
    }
  })
  return { ...a, asked }
}

describe('list', () => {
  test('reads every page with no folder and returns each session', async () => {
    const a = antigravity()
    expect(await listSessions(a.rpc)).toEqual({
      lists: true,
      sessions: [
        { id: 'a1', cwd: '/Users/o/shop', title: 'Fix the login redirect', updated_at: Date.parse('2026-11-30T10:00:00Z') },
        { id: 'a2', cwd: '/Users/o/shop', title: null, updated_at: 1764496800000 },
        { id: 'a3', cwd: '/Users/o/site', title: null, updated_at: 1764496800123 },
      ],
    })
    const lists = a.seen.filter((m) => m.method === 'session/list').map((m) => m.params)
    expect(lists).toEqual([{}, { cursor: 'p2' }])
  })

  test('an agent that offers no list is asked nothing more', async () => {
    const a = antigravity({ list: false })
    expect(await listSessions(a.rpc)).toEqual({ lists: false, sessions: [] })
    expect(a.methods()).toEqual(['initialize'])
  })

  test('a cursor handed back again ends the list', async () => {
    const a = fakeAgent((m, out) => {
      if (m.method === 'initialize') return out.send({ id: m.id, result: { agentCapabilities: { sessionCapabilities: { list: {} } } } })
      out.send({ id: m.id, result: { sessions: [{ sessionId: `s${m.id}` }], nextCursor: 'same' } })
    })
    expect((await listSessions(a.rpc)).sessions.map((s) => s.id)).toEqual(['s2', 's3'])
  })
})

describe('load', () => {
  test("collects the owner's and the agent's text in order, without thoughts or tool calls", async () => {
    const a = antigravity()
    const messages = await loadSession(a.rpc, agentById('antigravity')!, 'a1', '/Users/o/shop')
    expect(messages).toEqual([
      { role: 'user', text: 'Fix the login redirect' },
      { role: 'agent', text: 'Let me look.' },
      { role: 'agent', text: 'Fixed: the redirect keeps the query.' },
      { role: 'user', text: 'Thanks' },
    ])
    expect(a.seen.find((m) => m.method === 'session/load').params).toEqual({ sessionId: 'a1', cwd: '/Users/o/shop', mcpServers: [] })
  })

  test('every request from the agent is refused', async () => {
    const a = antigravity()
    await loadSession(a.rpc, agentById('antigravity')!, 'a1', '/Users/o/shop')
    expect(a.asked).toHaveLength(2)
    for (const r of a.asked) {
      expect(r.result).toBeUndefined()
      expect(r.error.code).toBe(-32601)
    }
  })

  test("an agent that can't load says so and is asked nothing more", async () => {
    const a = antigravity({ load: false })
    await expect(loadSession(a.rpc, agentById('antigravity')!, 'a1', '/Users/o/shop')).rejects.toThrow("Antigravity can't load a session")
    expect(a.methods()).toEqual(['initialize'])
  })

  test('neither a list nor a load starts or prompts a session', async () => {
    const a = antigravity()
    await listSessions(a.rpc)
    await loadSession(a.rpc, agentById('antigravity')!, 'a1', '/Users/o/shop')
    expect(new Set(a.methods())).toEqual(new Set(['initialize', 'session/list', 'session/load']))
  })
})

describe('request', () => {
  test('names an ACP agent, and a load its session and folder', () => {
    expect(parseRequest('{"agent": "opencode", "op": "list"}')).toEqual({ agent: agentById('opencode')!, op: 'list' })
    expect(parseRequest('{"agent": "cursor", "op": "load", "session": "c1", "cwd": "/Users/o/shop"}')).toMatchObject({ op: 'load', session: 'c1', cwd: '/Users/o/shop' })
    for (const [bad, why] of [
      ['{"agent": "claude", "op": "list"}', "isn't an ACP agent"],
      ['{"agent": "codex", "op": "list"}', "isn't an ACP agent"],
      ['{"agent": "cursor", "op": "new"}', 'unknown op'],
      ['{"agent": "cursor", "op": "load", "cwd": "/x"}', 'needs the session'],
      ['{"agent": "cursor", "op": "load", "session": "c1", "cwd": "x"}', "needs the session's folder"],
    ] as const) {
      expect(() => parseRequest(bad)).toThrow(why)
    }
  })
})

/** An `agy` on PATH that speaks ACP, records what it gets, and runs until it is stopped. */
function fakeAgy(dir: string) {
  const got = join(dir, 'got')
  const pid = join(dir, 'pid')
  const agent = join(dir, 'agent.js')
  const listed = { sessionId: 'g1', cwd: '/Users/o/shop', title: 'login', updatedAt: '2026-11-30T10:00:00Z' }
  writeFileSync(
    agent,
    `const fs = require('node:fs')
fs.writeFileSync(${JSON.stringify(pid)}, String(process.pid))
setInterval(() => {}, 1000)
const send = (o) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...o }) + '\\n')
let buf = ''
let list = null
process.stdin.on('data', (d) => {
  buf += d
  let i
  while ((i = buf.indexOf('\\n')) >= 0) {
    const m = JSON.parse(buf.slice(0, i))
    buf = buf.slice(i + 1)
    fs.appendFileSync(${JSON.stringify(got)}, (m.method ?? 'error ' + m.error?.code) + '\\n')
    if (m.method === 'initialize') send({ id: m.id, result: { protocolVersion: 1, agentCapabilities: { sessionCapabilities: { list: {} } } } })
    // It asks first, and lists once it has the answer.
    if (m.method === 'session/list') {
      list = m.id
      send({ id: 99, method: 'session/request_permission', params: {} })
    }
    if (m.id === 99 && !m.method) send({ id: list, result: { sessions: [${JSON.stringify(listed)}] } })
  }
})
`,
  )
  const bin = join(dir, 'bin')
  mkdirSync(bin)
  writeFileSync(join(bin, 'agy'), `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(agent)}\n`)
  chmodSync(join(bin, 'agy'), 0o755)
  return {
    bin,
    got: () => readFileSync(got, 'utf8').trim().split('\n'),
    alive: () => {
      try {
        process.kill(Number(readFileSync(pid, 'utf8')), 0)
        return true
      } catch {
        return false
      }
    },
  }
}

test('ttyl-sdk with TTYL_SESSIONS=1 prints the list, refuses the agent, and stops it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ttyl-sessions-'))
  const agy = fakeAgy(dir)
  const p = Bun.spawn([process.execPath, resolve(import.meta.dir, '../src/sdk-main.ts')], {
    cwd: dir,
    env: { PATH: `${agy.bin}:/usr/bin:/bin`, HOME: dir, TTYL_SESSIONS: '1' },
    stdin: new TextEncoder().encode('{"agent": "antigravity", "op": "list"}'),
    stdout: 'pipe',
    stderr: 'pipe',
  })
  const [code, out] = await Promise.all([p.exited, new Response(p.stdout).text()])
  expect(code).toBe(0)
  expect(JSON.parse(out)).toEqual({
    lists: true,
    sessions: [{ id: 'g1', cwd: '/Users/o/shop', title: 'login', updated_at: Date.parse('2026-11-30T10:00:00Z') }],
  })
  expect(agy.got()).toEqual(['initialize', 'session/list', 'error -32601'])
  for (let i = 0; i < 50 && agy.alive(); i++) await Bun.sleep(20)
  expect(agy.alive()).toBe(false)
})
