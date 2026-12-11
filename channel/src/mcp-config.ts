// The MCP servers ttyld prepared for this mate (TTYL_MCP_CONFIG):
// the profile's own connectors and its connected integrations. In API-key
// mode the SDK takes static headers only, so each `headersHelper` is run
// here (it asks ttyld for a fresh token) and its output becomes headers.
// Claude takes this shape as it is; codex.ts and acp.ts each turn it into
// their protocol's own.

import { execFileSync, execSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'

export type StdioServer = { type: 'stdio'; command: string; args?: string[]; env?: Record<string, string> }
/** One MCP server for a mate's agent, its headers helper already run. */
export type McpServer = StdioServer | { type: 'http' | 'sse'; url: string; headers?: Record<string, string> }

export type HelperRunner = (command: string) => string

const HELPER_OPTS = { encoding: 'utf8', timeout: 15_000 } as const

/**
 * Runs a headers helper's command line: through `/bin/sh -c`, or on Windows
 * (which has no /bin/sh) through the default shell, `cmd.exe /d /s /c`.
 * The runners are injectable for tests.
 */
export function helperRunner(
  platform: NodeJS.Platform = process.platform,
  sh: (command: string) => string = (c) => execFileSync('/bin/sh', ['-c', c], HELPER_OPTS),
  cmd: (command: string) => string = (c) => execSync(c, HELPER_OPTS),
): HelperRunner {
  return platform === 'win32' ? cmd : sh
}

export const runHelper: HelperRunner = (command) => helperRunner()(command)

type Raw = Record<string, unknown>

function readServers(path: string | undefined, log: (m: string) => void): Record<string, Raw> {
  if (!path || !existsSync(path)) return {}
  try {
    return (JSON.parse(readFileSync(path, 'utf8')).mcpServers ?? {}) as Record<string, Raw>
  } catch (e) {
    log(`ignoring ${path}: ${(e as Error).message}`)
    return {}
  }
}

/** The command that starts ttyl's own stdio server (src/index.ts), as ttyld wrote it. */
export function ttylCommand(path: string | undefined): { command: string; args: string[] } | null {
  const t = readServers(path, () => {}).ttyl
  if (!t || typeof t.command !== 'string') return null
  return { command: t.command, args: Array.isArray(t.args) ? (t.args as string[]) : [] }
}

export function loadMcpServers(
  path: string | undefined,
  run: HelperRunner = runHelper,
  log: (m: string) => void = () => {},
): Record<string, McpServer> {
  const servers = readServers(path, log)
  const out: Record<string, McpServer> = {}
  for (const [name, s] of Object.entries(servers)) {
    // The worker serves its own mate tools: in-process to Claude, through
    // src/relay.ts to other agents.
    if (name === 'ttyl' || !s || typeof s !== 'object') continue
    const type = s.type
    if (type === 'http' || type === 'sse') {
      if (typeof s.url !== 'string') continue
      const headers: Record<string, string> = { ...((s.headers as Record<string, string>) ?? {}) }
      if (typeof s.headersHelper === 'string') {
        try {
          Object.assign(headers, JSON.parse(run(s.headersHelper)) as Record<string, string>)
        } catch (e) {
          log(`leaving out ${name}: its headers helper failed: ${(e as Error).message.split('\n')[0]}`)
          continue
        }
      }
      out[name] = { type, url: s.url, ...(Object.keys(headers).length ? { headers } : {}) }
    } else if (typeof s.command === 'string') {
      out[name] = {
        type: 'stdio',
        command: s.command,
        ...(Array.isArray(s.args) ? { args: s.args as string[] } : {}),
        ...(s.env && typeof s.env === 'object' ? { env: s.env as Record<string, string> } : {}),
      }
    }
  }
  return out
}
