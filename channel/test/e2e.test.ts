// End to end: real clippyd, real channel process, an MCP client standing in
// for Claude Code. This is the M1 gate: sender gating and permission relay.
// Needs a built clippyd (cargo build -p clippyd); skipped without one.

import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { Subprocess } from 'bun'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { z } from 'zod'
import { parseEnv } from '../src/env.ts'

const repo = resolve(import.meta.dir, '../..')
const bin = process.env.CLIPPYD_BIN ?? join(repo, 'target/debug/clippyd')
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
let clippyId: string
let envFile: string
const events: z.infer<typeof ChannelNote>['params'][] = []
const verdicts: z.infer<typeof VerdictNote>['params'][] = []

async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`http://clippyd${path}`, {
    method,
    unix: socket,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  } as RequestInit)
  const text = await res.text()
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${text}`)
  return (text ? JSON.parse(text) : null) as T
}

async function until<T>(f: () => T | undefined | Promise<T | undefined>, ms = 5000): Promise<T> {
  const end = Date.now() + ms
  while (Date.now() < end) {
    const v = await f()
    if (v !== undefined && v !== false) return v
    await new Promise((r) => setTimeout(r, 25))
  }
  throw new Error('timed out')
}

interface ClippyView {
  id: string
  number: number
  status: string
  name: string | null
}

run('clippyd + clippy-channel', () => {
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'clippy-e2e-'))
    socket = join(dir, 'clippyd.sock')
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
      { stdout: 'inherit', stderr: 'inherit' },
    )
    await until(async () => {
      try {
        const res = await fetch('http://clippyd/v1/health', { unix: socket } as RequestInit)
        return res.ok || undefined
      } catch {
        return undefined
      }
    })

    const c = await api<ClippyView>('POST', '/v1/clippys', { name: 'scout' })
    clippyId = c.id
    envFile = join(dir, 'data/clippys', clippyId, 'env')

    // Start the channel the way Claude Code would, from the generated config.
    const mcp = JSON.parse(readFileSync(join(dir, 'data/clippys', clippyId, 'mcp.json'), 'utf8'))
    const server = mcp.mcpServers.clippy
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
        cwd: join(dir, 'profiles/default/workspaces', clippyId),
      }),
    )
  }, 20_000)

  afterAll(async () => {
    await client?.close()
    daemon?.kill()
  })

  test('the channel connects and the clippy goes idle', async () => {
    await until(async () => {
      const c = await api<ClippyView>('GET', `/v1/clippys/${clippyId}`)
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
    expect((await api<ClippyView>('GET', `/v1/clippys/${clippyId}`)).status).toBe('running')

    const r = await client.callTool({
      name: 'reply',
      arguments: { text: 'Half past tea.', msg_id: msgId },
    })
    expect(r.isError).toBeFalsy()
    const log = await api<{ role: string; text: string }[]>('GET', `/v1/clippys/${clippyId}/messages`)
    expect(log.map((m) => [m.role, m.text])).toEqual([
      ['user', 'what time is it?'],
      ['clippy', 'Half past tea.'],
    ])
    expect((await api<ClippyView>('GET', `/v1/clippys/${clippyId}`)).status).toBe('waiting')
  })

  test('an approval answered in the app unblocks the session', async () => {
    await client.notification({
      method: 'notifications/claude/channel/permission_request',
      params: {
        request_id: 'kqzmx',
        tool_name: 'Bash',
        description: 'Run a command',
        input_preview: 'git push origin main',
      },
    })
    const pending = await until(async () => {
      const list = await api<{ id: string; tool_name: string }[]>('GET', '/v1/approvals')
      return list.length ? list : undefined
    })
    expect(pending[0]!.tool_name).toBe('Bash')
    expect((await api<ClippyView>('GET', `/v1/clippys/${clippyId}`)).status).toBe('ask')

    await api('POST', `/v1/approvals/${pending[0]!.id}`, { behavior: 'allow' })
    const v = await until(() => verdicts.find((x) => x.request_id === 'kqzmx'))
    expect(v.behavior).toBe('allow')
  })

  test('a client with the wrong secret is refused', async () => {
    const env = parseEnv(readFileSync(envFile, 'utf8'))
    const ws = new WebSocket(env.CLIPPY_HUB_URL!)
    const frames: string[] = []
    ws.onmessage = (e) => frames.push(String(e.data))
    await new Promise<void>((r) => (ws.onopen = () => r()))
    ws.send(JSON.stringify({ type: 'hello', clippy_id: clippyId, secret: 'wrong', version: 1 }))
    await new Promise<void>((r) => (ws.onclose = () => r()))
    expect(frames).toEqual([])
  })

  test('the real channel is still the connected one', async () => {
    const r = await client.callTool({ name: 'set_status', arguments: { state: 'done' } })
    expect(r.isError).toBeFalsy()
  })
})
