import { describe, expect, test } from 'bun:test'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadMcpServers } from '../src/mcp-config.ts'

function config(servers: unknown): string {
  const dir = mkdtempSync(join(tmpdir(), 'clippy-mcp-'))
  const path = join(dir, 'mcp.json')
  writeFileSync(path, JSON.stringify({ mcpServers: servers }))
  return path
}

describe('loadMcpServers', () => {
  test('runs headers helpers, keeps stdio servers and drops the channel', () => {
    const path = config({
      clippy: { command: 'bun', args: ['channel.ts'] },
      notes: { command: 'notes-mcp', args: ['--x'], env: { A: '1' } },
      linear: { type: 'http', url: 'https://mcp.linear.app/mcp', headersHelper: 'clippyd header linear default' },
    })
    const ran: string[] = []
    const out = loadMcpServers(path, (cmd) => {
      ran.push(cmd)
      return '{"Authorization":"Bearer t1"}\n'
    })
    expect(ran).toEqual(['clippyd header linear default'])
    expect(out).toEqual({
      notes: { type: 'stdio', command: 'notes-mcp', args: ['--x'], env: { A: '1' } },
      linear: { type: 'http', url: 'https://mcp.linear.app/mcp', headers: { Authorization: 'Bearer t1' } },
    })
  })

  test('leaves out a server whose helper fails', () => {
    const path = config({ jira: { type: 'http', url: 'https://x/mcp', headersHelper: 'false' } })
    const logs: string[] = []
    const out = loadMcpServers(
      path,
      () => {
        throw new Error('jira needs signing in again')
      },
      (m) => logs.push(m),
    )
    expect(out).toEqual({})
    expect(logs[0]).toContain('jira needs signing in again')
  })

  test('no config means no servers', () => {
    expect(loadMcpServers(undefined)).toEqual({})
    expect(loadMcpServers('/nonexistent/mcp.json')).toEqual({})
  })
})
