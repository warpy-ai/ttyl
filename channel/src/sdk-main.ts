#!/usr/bin/env bun
// ttyl-sdk: started by ttyld for one mate in an API-key profile.
// TTYL_ENV_FILE holds the mate's id, secret and hub address;
// TTYL_PROFILE_DIR is its profile; TTYL_SDK_HOME is a private folder for
// the SDK's config and session id; TTYL_MCP_CONFIG lists the profile's
// connectors and integrations; TTYL_ADD_DIRS lists the git folders behind
// its worktrees. The working directory is the workspace.

import { mkdirSync } from 'node:fs'
import { createSdkMcpServer, query, tool } from '@anthropic-ai/claude-agent-sdk'
import { readEnvFile } from './env.ts'
import { HubClient } from './hub.ts'
import { loadMcpServers } from './mcp-config.ts'
import { createWorker, type Worker } from './sdk.ts'

const need = (name: string): string => {
  const v = process.env[name]
  if (!v) {
    console.error(`ttyl-sdk: ${name} is not set`)
    process.exit(1)
  }
  return v
}
const envFile = need('TTYL_ENV_FILE')
const profileDir = need('TTYL_PROFILE_DIR')
const home = need('TTYL_SDK_HOME')
mkdirSync(home, { recursive: true, mode: 0o700 })

const log = (msg: string) => console.error(`ttyl-sdk: ${msg}`)

let worker: Worker
const hub = new HubClient(() => readEnvFile(envFile), {
  onEvent: (content, meta) => worker.deliver(content, meta),
  onVerdict: (id, behavior) => worker.verdict(id, behavior),
  log,
})
worker = createWorker({
  hub,
  sdk: { query, createSdkMcpServer, tool },
  profileDir,
  workspace: process.cwd(),
  addDirs: (process.env.TTYL_ADD_DIRS ?? '').split(':').filter(Boolean),
  home,
  mcpServers: () => loadMcpServers(process.env.TTYL_MCP_CONFIG, undefined, log),
  log,
})
hub.start()

const shutdown = () => {
  worker.close()
  hub.close()
  process.exit(0)
}
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
