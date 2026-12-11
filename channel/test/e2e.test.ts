// End to end: real ttyld, real channel process, an MCP client standing in
// for Claude Code. This is the M1 gate: sender gating and permission relay.
// Needs a built ttyld (cargo build -p ttyld); skipped without one.

import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { Subprocess } from 'bun'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { z } from 'zod'
import { parseEnv } from '../src/env.ts'

const repo = resolve(import.meta.dir, '../..')
const bin = process.env.TTYLD_BIN ?? join(repo, 'target/debug/ttyld')
const run = existsSync(bin) ? describe : describe.skip

const ChannelNote = z.object({
  method: z.literal('notifications/claude/channel'),
  params: z.object({ content: z.string(), meta: z.record(z.string(), z.string()) }),
})
const VerdictNote = z.object({
  method: z.literal('notifications/claude/channel/permission'),
  params: z.object({ request_id: z.string(), behavior: z.string() }),
})

let dir: string
let socket: string
let daemon: Subprocess
let client: Client
let mateId: string
let envFile: string
const events: z.infer<typeof ChannelNote>['params'][] = []
const verdicts: z.infer<typeof VerdictNote>['params'][] = []

async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`http://ttyld${path}`, {
    method,
    unix: socket,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  } as RequestInit)
  const text = await res.text()
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${text}`)
  return (text ? JSON.parse(text) : null) as T
}

async function until<T>(
  f: () => T | undefined | Promise<T | undefined>,
  ms = 5000,
  why: () => string = () => '',
): Promise<T> {
  const end = Date.now() + ms
  while (Date.now() < end) {
    const v = await f()
    if (v !== undefined && v !== false) return v
    await new Promise((r) => setTimeout(r, 25))
  }
  const more = why()
  throw new Error(more ? `timed out after ${ms}ms: ${more}` : `timed out after ${ms}ms`)
}

/** How long ttyld may take to answer its first health check. A cold CI
 * runner has taken more than 5s; `beforeAll` allows 20s in all. */
const STARTUP_MS = 15_000

class DaemonExited extends Error {}

interface MateView {
  id: string
  number: number
  status: string
  name: string | null
}

run('ttyld + ttyl-channel', () => {
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'ttyl-e2e-'))
    socket = join(dir, 'ttyld.sock')
    daemon = Bun.spawn(
      [
        bin,
        '--socket',
        socket,
        '--data-dir',
        join(dir, 'data'),
        '--profiles-dir',
        join(dir, 'profiles'),
        '--engine',
        'manual',
        '--channel-command',
        `bun ${join(repo, 'channel/src/index.ts')}`,
      ],
      {
        stdout: 'inherit',
        stderr: 'inherit',
        // A throwaway ttyld: secrets in files, not the Keychain, and no agent
        // asked for its models (each would register this temp folder in its
        // own home, ~/.gemini or ~/.cursor). The import's scan never starts
        // OpenCode, which deletes its older logs whenever it starts.
        env: {
          ...process.env,
          TTYL_SECRETS: 'file',
          TTYL_AGENT_MODELS: 'off',
          TTYL_SCAN_SKIP: 'opencode',
          // Startup steps log at debug, so a stalled start shows where.
          RUST_LOG: process.env.RUST_LOG ?? 'ttyld=debug',
        },
      },
    )
    let lastError = 'no answer yet'
    try {
      await until(
        async () => {
          if (daemon.exitCode !== null || daemon.signalCode !== null) throw new DaemonExited()
          try {
            const res = await fetch('http://ttyld/v1/health', {
              unix: socket,
              signal: AbortSignal.timeout(1000),
            } as RequestInit)
            if (res.ok) return true
            lastError = `health answered ${res.status}`
          } catch (e) {
            lastError = String(e)
          }
          return undefined
        },
        STARTUP_MS,
        () => lastError,
      )
    } catch (e) {
      const state = `ttyld pid ${daemon.pid}, exit code ${daemon.exitCode}, signal ${daemon.signalCode}, socket ${existsSync(socket) ? 'present' : 'missing'}`
      if (e instanceof DaemonExited) throw new Error(`ttyld exited before it answered (${state}); last health check: ${lastError}`)
      throw new Error(`ttyld didn't answer /v1/health (${state}): ${(e as Error).message}`)
    }

    const c = await api<MateView>('POST', '/v1/mates', { name: 'scout' })
    mateId = c.id
    envFile = join(dir, 'data/mates', mateId, 'env')

    // Start the channel the way Claude Code would, from the generated config.
    const mcp = JSON.parse(readFileSync(join(dir, 'data/mates', mateId, 'mcp.json'), 'utf8'))
    const server = mcp.mcpServers.ttyl
    client = new Client({ name: 'fake-claude-code', version: '0' })
    client.setNotificationHandler(ChannelNote, (n) => {
      events.push(n.params)
    })
    client.setNotificationHandler(VerdictNote, (n) => {
      verdicts.push(n.params)
    })
    await client.connect(
      new StdioClientTransport({
        command: server.command,
        args: server.args,
        env: { ...(process.env as Record<string, string>), ...server.env },
        cwd: join(dir, 'profiles/default/workspaces', mateId),
      }),
    )
  }, 20_000)

  afterAll(async () => {
    await client?.close()
    daemon?.kill()
  })

  test('the channel connects and the mate goes idle', async () => {
    await until(async () => {
      const c = await api<MateView>('GET', `/v1/mates/${mateId}`)
      return c.status === 'waiting' ? c : undefined
    })
  })

  test('a message reaches the session and the reply reaches the app', async () => {
    const sent = await api<{ deliveries: { msg_id: string }[] }>('POST', '/v1/messages', {
      targets: { names: ['scout'] },
      text: 'what time is it?',
    })
    const msgId = sent.deliveries[0]!.msg_id
    const ev = await until(() => events.find((e) => e.meta.msg_id === msgId))
    expect(ev.content).toBe('what time is it?')
    expect(ev.meta.kind).toBe('chat')
    expect(ev.meta.sender).toBe('owner')
    expect((await api<MateView>('GET', `/v1/mates/${mateId}`)).status).toBe('running')

    const r = await client.callTool({
      name: 'reply',
      arguments: { text: 'Half past tea.', msg_id: msgId },
    })
    expect(r.isError).toBeFalsy()
    const log = await api<{ role: string; text: string }[]>('GET', `/v1/mates/${mateId}/messages`)
    expect(log.map((m) => [m.role, m.text])).toEqual([
      ['user', 'what time is it?'],
      ['mate', 'Half past tea.'],
    ])
    expect((await api<MateView>('GET', `/v1/mates/${mateId}`)).status).toBe('waiting')
  })

  test('an approval answered in the app unblocks the session', async () => {
    // ttyld keeps and serves the whole command the card shows.
    const command = `${'git status; '.repeat(1_600)}git push origin main`
    await client.notification({
      method: 'notifications/claude/channel/permission_request',
      params: {
        request_id: 'kqzmx',
        tool_name: 'Bash',
        description: 'Run a command',
        input_preview: command,
      },
    })
    const pending = await until(async () => {
      const list = await api<{ id: string; tool_name: string; input_preview: string }[]>('GET', '/v1/approvals')
      return list.length ? list : undefined
    })
    expect(pending[0]!.tool_name).toBe('Bash')
    expect(pending[0]!.input_preview).toBe(command)
    expect((await api<MateView>('GET', `/v1/mates/${mateId}`)).status).toBe('ask')

    await api('POST', `/v1/approvals/${pending[0]!.id}`, { behavior: 'allow' })
    const v = await until(() => verdicts.find((x) => x.request_id === 'kqzmx'))
    expect(v.behavior).toBe('allow')
  })

  test('publishing a file again makes the next version of its artifact', async () => {
    const plan = join(dir, 'profiles/default/workspaces', mateId, 'meal-plan.md')
    writeFileSync(plan, '# Monday')
    const v1 = await client.callTool({ name: 'artifact', arguments: { path: 'meal-plan.md' } })
    expect(JSON.stringify(v1.content)).toContain('Meal plan (v1')
    writeFileSync(plan, '# Monday\n# Tuesday')
    const v2 = await client.callTool({ name: 'artifact', arguments: { path: 'meal-plan.md' } })
    expect(JSON.stringify(v2.content)).toContain('Meal plan (v2')
    const list = await api<{ id: string; latest: number }[]>('GET', `/v1/artifacts?mate=${mateId}`)
    expect(list.map((a) => a.latest)).toEqual([2])
    expect(JSON.stringify(v2.content)).toContain(list[0]!.id)
  })

  test('a client with the wrong secret is refused', async () => {
    const env = parseEnv(readFileSync(envFile, 'utf8'))
    const ws = new WebSocket(env.TTYL_HUB_URL!)
    const frames: string[] = []
    ws.onmessage = (e) => frames.push(String(e.data))
    await new Promise<void>((r) => (ws.onopen = () => r()))
    ws.send(JSON.stringify({ type: 'hello', mate_id: mateId, secret: 'wrong', version: 1 }))
    await new Promise<void>((r) => (ws.onclose = () => r()))
    expect(frames).toEqual([])
  })

  test('the real channel is still the connected one', async () => {
    const r = await client.callTool({ name: 'set_status', arguments: { state: 'done' } })
    expect(r.isError).toBeFalsy()
  })
})
