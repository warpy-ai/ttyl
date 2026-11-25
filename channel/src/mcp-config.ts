// The MCP servers clippyd prepared for this clippy (CLIPPY_MCP_CONFIG):
// the profile's own connectors and its connected integrations. In API-key
// mode the SDK takes static headers only, so each `headersHelper` is run
// here (it asks clippyd for a fresh token) and its output becomes headers.

import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import type { McpServerConfig } from '@anthropic-ai/claude-agent-sdk'

export type HelperRunner = (command: string) => string

export const runHelper: HelperRunner = (command) =>
  execFileSync('/bin/sh', ['-c', command], { encoding: 'utf8', timeout: 15_000 })

type Raw = Record<string, unknown>

export function loadMcpServers(
  path: string | undefined,
  run: HelperRunner = runHelper,
  log: (m: string) => void = () => {},
): Record<string, McpServerConfig> {
  if (!path || !existsSync(path)) return {}
  let servers: Record<string, Raw>
  try {
    servers = (JSON.parse(readFileSync(path, 'utf8')).mcpServers ?? {}) as Record<string, Raw>
  } catch (e) {
    log(`ignoring ${path}: ${(e as Error).message}`)
    return {}
  }
  const out: Record<string, McpServerConfig> = {}
  for (const [name, s] of Object.entries(servers)) {
    // The worker serves its own clippy tools in-process.
    if (name === 'clippy' || !s || typeof s !== 'object') continue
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
      out[name] = { type, url: s.url, ...(Object.keys(headers).length ? { headers } : {}) } as McpServerConfig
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
