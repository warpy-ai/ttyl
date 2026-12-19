import { describe, expect, test } from 'bun:test'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { liveTurn } from '../src/activity.ts'
import { createCodex } from '../src/codex.ts'
import type { PermissionMode } from '../src/protocol.ts'
import { Rpc, type Transport } from '../src/rpc.ts'

const SOCKET = '/data/mates/7/tools-123.sock'

/** Codex's side of the pipe: answers the requests one turn needs and keeps what it was sent. */
function fakeCodex(userAgent: string, beforeComplete?: (send: (o: unknown) => void) => Promise<void>) {
  const seen: any[] = []
  let line: (l: string) => void = () => {}
  const send = (o: unknown) => queueMicrotask(() => line(JSON.stringify(o)))
  const t: Transport = {
    write(l) {
      const m = JSON.parse(l)
      seen.push(m)
      if (m.method === 'initialize') send({ id: m.id, result: { userAgent } })
      if (m.method === 'thread/start' || m.method === 'thread/resume') send({ id: m.id, result: { thread: { id: 'th1' } } })
      if (m.method === 'turn/start') {
        send({ id: m.id, result: { turn: { id: 't1' } } })
        void Promise.resolve(beforeComplete?.(send)).then(() => send({ method: 'turn/completed', params: { threadId: 'th1', turn: { id: 't1', status: 'completed', error: null } } }))
      }
    },
    onLine: (cb) => (line = cb),
    onClose: () => {},
    close: () => {},
  }
  return { t, seen }
}

/** Runs one turn and returns the thread request and the turn request Codex got. */
async function oneTurn(o: { userAgent?: string; mode?: PermissionMode; toolsSocket?: string; resume?: boolean }) {
  const home = mkdtempSync(join(tmpdir(), 'ttyl-codex-'))
  if (o.resume) writeFileSync(join(home, 'codex-thread'), 'th0')
  const a = fakeCodex(o.userAgent ?? 'ttyl/0.160.0 (Mac OS 26.6.2; arm64) unknown (ttyl; 0)')
  const codex = createCodex({ rpc: new Rpc(a.t), ask: async () => 'deny', cwd: '/w', writableRoots: ['/p'], instructions: '', home, version: '0', ...(o.toolsSocket ? { toolsSocket: o.toolsSocket } : {}) })
  codex.settings(null, o.mode ?? 'auto')
  await codex.turn({ text: 'hi', images: [] })
  const thread = a.seen.find((m) => m.method === (o.resume ? 'thread/resume' : 'thread/start')).params
  const turn = a.seen.find((m) => m.method === 'turn/start').params
  return { thread, turn }
}

test('Codex uses its auto reviewer only in Auto on thread start, resume and each turn', async () => {
  for (const resume of [false, true]) {
    for (const mode of ['auto', 'accept_edits', 'ask', 'plan'] as const) {
      const { thread, turn } = await oneTurn({ mode, resume })
      const reviewer = mode === 'auto' ? 'auto_review' : 'user'
      expect(thread.approvalsReviewer).toBe(reviewer)
      expect(turn.approvalsReviewer).toBe(reviewer)
    }
  }
})

describe('codex and the tools socket', () => {
  test("a new thread and a resumed one let commands reach the socket's folder and nothing else", async () => {
    for (const resume of [false, true]) {
      const { thread, turn } = await oneTurn({ toolsSocket: SOCKET, resume })
      expect(thread.config['features.network_proxy']).toEqual({ enabled: true, unix_sockets: { '/data/mates/7': 'allow' } })
      expect(JSON.stringify(thread)).not.toContain('dangerously')
      // Codex starts the proxy with the thread only when the thread's network is on.
      expect(thread.sandbox).toBe('workspace-write')
      expect(thread.config['sandbox_workspace_write.network_access']).toBe(true)
      expect(turn.sandboxPolicy).toEqual({ type: 'workspaceWrite', writableRoots: ['/p'], networkAccess: true })
    }
  })

  test('a mate in plan mode reads only, and its thread still starts the proxy', async () => {
    const { thread, turn } = await oneTurn({ toolsSocket: SOCKET, mode: 'plan' })
    expect(thread.sandbox).toBe('workspace-write')
    expect(thread.config['features.network_proxy'].unix_sockets).toEqual({ '/data/mates/7': 'allow' })
    expect(turn.sandboxPolicy).toEqual({ type: 'readOnly', networkAccess: true })
  })

  test('without a tools socket the network stays off', async () => {
    for (const mode of ['auto', 'plan'] as const) {
      const { thread, turn } = await oneTurn({ mode })
      expect(thread.config).toEqual({ 'features.code_mode': true, mcp_servers: {} })
      expect(thread.sandbox).toBe(mode === 'plan' ? 'read-only' : 'workspace-write')
      expect(turn.sandboxPolicy.networkAccess).toBe(false)
    }
  })

  test('a Codex older than 0.160.0, or one that hides its version, gets no socket and no network', async () => {
    for (const userAgent of ['ttyl/0.159.9 (Mac OS 26.6.2; arm64)', 'codex']) {
      const { thread, turn } = await oneTurn({ toolsSocket: SOCKET, userAgent })
      expect(thread.config).toEqual({ 'features.code_mode': true, mcp_servers: {} })
      expect(turn.sandboxPolicy.networkAccess).toBe(false)
    }
  })

  test('a newer Codex gets the socket', async () => {
    for (const userAgent of ['ttyl/0.161.0 (Mac OS)', 'ttyl/1.0.0 (Mac OS)']) {
      const { turn } = await oneTurn({ toolsSocket: SOCKET, userAgent })
      expect(turn.sandboxPolicy.networkAccess).toBe(true)
    }
  })
})

describe('codex thread ids for ttyld', () => {
  test('a backend reports the thread it starts and the one it resumes', async () => {
    const home = mkdtempSync(join(tmpdir(), 'ttyl-codex-'))
    const run = async () => {
      const ids: string[] = []
      const a = fakeCodex('codex')
      const codex = createCodex({ rpc: new Rpc(a.t), ask: async () => 'deny', cwd: '/w', writableRoots: [], instructions: '', home, version: '0', nativeId: (id) => ids.push(id) })
      await codex.turn({ text: 'hi', images: [] })
      await codex.turn({ text: 'again', images: [] })
      codex.close()
      return { ids, threads: a.seen.map((m) => m.method).filter((m) => m?.startsWith('thread/')) }
    }
    expect(await run()).toEqual({ ids: ['th1'], threads: ['thread/start'] })
    // A restart resumes the same thread: still ttyl's own.
    expect(await run()).toEqual({ ids: ['th1'], threads: ['thread/resume'] })
  })
})

describe('codex deltas', () => {
  test('deltas from one read go out as one draft, and a question waits for the text before it', async () => {
    const home = mkdtempSync(join(tmpdir(), 'ttyl-codex-'))
    let line: (l: string) => void = () => {}
    // One read of stdout: every line handled in the same tick.
    const read = (...os: unknown[]) => queueMicrotask(() => os.forEach((o) => line(JSON.stringify(o))))
    const delta = (d: string) => ({ method: 'item/agentMessage/delta', params: { turnId: 't1', delta: d } })
    const t: Transport = {
      write(l) {
        const m = JSON.parse(l)
        if (m.method === 'initialize') read({ id: m.id, result: { userAgent: 'codex' } })
        if (m.method === 'thread/start') read({ id: m.id, result: { thread: { id: 'th1' } } })
        if (m.method === 'turn/start') {
          read({ id: m.id, result: { turn: { id: 't1' } } })
          read(delta('Chec'), delta('king the '), delta('build'), { id: 99, method: 'item/commandExecution/requestApproval', params: { turnId: 't1', command: 'make', reason: 'build' } })
        }
        if (m.id === 99 && 'result' in m) read({ method: 'turn/completed', params: { threadId: 't1', turn: { id: 't1', status: 'completed', error: null } } })
      },
      onLine: (cb) => (line = cb),
      onClose: () => {},
      close: () => {},
    }
    const drafts: (string | null)[] = []
    let atAsk: (string | null)[] = []
    const live = { step() {}, draft: (d: any) => drafts.push(d ? d.text : null) }
    const codex = createCodex({
      rpc: new Rpc(t),
      ask: async () => ((atAsk = [...drafts]), 'deny'),
      cwd: '/w',
      writableRoots: [],
      instructions: '',
      home,
      version: '0',
      live,
    })
    await codex.turn({ text: 'hi', images: [] })
    // Three deltas, one draft, out before the approval card.
    expect(atAsk).toEqual(['Checking the build'])
    expect(drafts.filter((d) => d !== null)).toEqual(['Checking the build'])
  })
})

describe('codex going away', () => {
  test('a draft waiting for the end of the tick never goes out after Codex closes', async () => {
    const home = mkdtempSync(join(tmpdir(), 'ttyl-codex-'))
    let line: (l: string) => void = () => {}
    let close: (why: string) => void = () => {}
    const read = (...os: unknown[]) => queueMicrotask(() => os.forEach((o) => line(JSON.stringify(o))))
    const t: Transport = {
      write(l) {
        const m = JSON.parse(l)
        if (m.method === 'initialize') read({ id: m.id, result: { userAgent: 'codex' } })
        if (m.method === 'thread/start') read({ id: m.id, result: { thread: { id: 'th1' } } })
        if (m.method === 'turn/start') {
          read({ id: m.id, result: { turn: { id: 't1' } } })
          queueMicrotask(() =>
            queueMicrotask(() => {
              line(JSON.stringify({ method: 'item/agentMessage/delta', params: { turnId: 't1', delta: 'half' } }))
              close('codex exited')
            }),
          )
        }
      },
      onLine: (cb) => (line = cb),
      onClose: (cb) => (close = cb),
      close: () => {},
    }
    const drafts: (string | null)[] = []
    const live = { step() {}, draft: (d: any) => drafts.push(d ? d.text : null) }
    const codex = createCodex({ rpc: new Rpc(t), ask: async () => 'deny', cwd: '/w', writableRoots: [], instructions: '', home, version: '0', live })
    await codex.turn({ text: 'hi', images: [] })
    await Bun.sleep(1)
    expect(drafts.filter((d) => d !== null)).toEqual([])
  })
})

test('Codex streams command output and opens and closes an artifact on the same live turn', async () => {
  const frames: any[] = []
  const live = liveTurn((f) => frames.push(f), Date.now, 1)
  live.begin('owner-message')
  const call = { type: 'mcpToolCall', id: 'art', server: 'ttyl', tool: 'artifact', arguments: { path: 'report.md', content: '# Findings' } }
  const cmd = { type: 'commandExecution', id: 'cmd', command: 'build' }
  const rpc = fakeCodex('codex', async (send) => {
    const event = (method: string, params: object) => send({ method, params: { turnId: 't1', ...params } })
    event('item/started', { item: cmd })
    event('item/commandExecution/outputDelta', { itemId: 'cmd', delta: 'building' })
    event('item/started', { item: call })
    await Bun.sleep(10)
    event('item/completed', { item: { ...cmd, status: 'completed', aggregatedOutput: 'built' } })
    event('item/completed', { item: { ...call, status: 'completed' } })
  })
  const codex = createCodex({ rpc: new Rpc(rpc.t), ask: async () => 'deny', cwd: '/w', writableRoots: [], instructions: '', home: mkdtempSync(join(tmpdir(), 'ttyl-codex-')), version: '0', live })
  await codex.turn({ text: 'build', images: [] })
  live.end()
  codex.close()
  expect(frames.flatMap((f) => f.updates ?? []).filter((u) => u.id === 'cmd').map((u) => u.output)).toEqual(['building', 'built'])
  expect(frames.filter((f) => f.type === 'step_input').map((f) => f.end ?? f.append)).toEqual(['report.md', '# Findings', 'done'])
})
