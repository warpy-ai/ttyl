import { describe, expect, test } from 'bun:test'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { helperRunner, loadMcpServers, runHelper } from '../src/mcp-config.ts'

function config(servers: unknown): string {
  const dir = mkdtempSync(join(tmpdir(), 'ttyl-mcp-'))
  const path = join(dir, 'mcp.json')
  writeFileSync(path, JSON.stringify({ mcpServers: servers }))
  return path
}

describe('helperRunner', () => {
  test('runs a headers helper through cmd.exe on Windows and /bin/sh elsewhere', () => {
    const sh = (c: string) => `sh:${c}`
    const cmd = (c: string) => `cmd:${c}`
    expect(helperRunner('win32', sh, cmd)('ttyld header linear')).toBe('cmd:ttyld header linear')
    expect(helperRunner('darwin', sh, cmd)('ttyld header linear')).toBe('sh:ttyld header linear')
  })

  test('the default runner runs a real command', () => {
    expect(runHelper('echo hi').trim()).toBe('hi')
  })
})

describe('loadMcpServers', () => {
  test('runs headers helpers, keeps stdio servers and drops the channel', () => {
    const path = config({
      ttyl: { command: 'bun', args: ['channel.ts'] },
      notes: { command: 'notes-mcp', args: ['--x'], env: { A: '1' } },
      linear: { type: 'http', url: 'https://mcp.linear.app/mcp', headersHelper: 'ttyld header linear default' },
    })
    const ran: string[] = []
    const out = loadMcpServers(path, (cmd) => {
      ran.push(cmd)
      return '{"Authorization":"Bearer t1"}\n'
    })
    expect(ran).toEqual(['ttyld header linear default'])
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
