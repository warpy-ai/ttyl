// The mate tools for an agent that ttyl doesn't run in-process (Codex and
// the Agent Client Protocol agents). The agent starts ttyl's stdio server
// (src/index.ts) with TTYL_TOOLS set, and that process only pipes MCP to
// this worker over a private socket. Every call then goes out on the
// worker's own hub connection, as this mate: ttyld keeps one channel per
// mate, so a second connection from the agent's MCP server would take the
// mate's messages away from the worker.

import { mkdtempSync, rmSync } from 'node:fs'
import { createConnection, createServer, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { addTools, type CallTool } from './server.ts'

/**
 * A socket path in a folder only the owner can open, short enough for the
 * 104-byte limit wherever ttyld keeps its data.
 */
export function toolsSocket(): string {
  return join(mkdtempSync(join(tmpdir(), 'ttyl-tools-')), 'tools.sock')
}

/** Serves the mate tools on `socket`, one MCP session per connection. */
export function serveTools(socket: string, call: CallTool, log: (m: string) => void = () => {}): { close(): void } {
  const sessions = new Set<Server>()
  const listener = createServer((conn: Socket) => {
    const server = new Server({ name: 'ttyl', version: '0.1.0' }, { capabilities: { tools: {} } })
    addTools(server, call)
    sessions.add(server)
    conn.on('close', () => {
      sessions.delete(server)
      server.close().catch(() => {})
    })
    conn.on('error', (e) => log(`tools connection: ${e.message}`))
    server.connect(new StdioServerTransport(conn, conn)).catch((e) => log(`tools session: ${(e as Error).message}`))
  })
  listener.on('error', (e) => log(`couldn't serve the mate tools: ${e.message}`))
  listener.listen(socket)
  return {
    close() {
      for (const s of sessions) s.close().catch(() => {})
      listener.close()
      rmSync(join(socket, '..'), { recursive: true, force: true })
    },
  }
}

/** The agent's side: stdin and stdout of this process, piped to the worker. */
export function pipeTools(socket: string): void {
  const conn = createConnection(socket)
  process.stdin.pipe(conn)
  conn.pipe(process.stdout)
  const end = () => process.exit(0)
  conn.on('close', end)
  conn.on('error', (e) => {
    console.error(`ttyl-channel: can't reach the mate's tools: ${e.message}`)
    process.exit(1)
  })
  process.stdin.on('end', end)
}
