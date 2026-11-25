#!/usr/bin/env bun
// clippy-sdk: started by clippyd for one clippy in an API-key profile.
// CLIPPY_ENV_FILE holds the clippy's id, secret and hub address;
// CLIPPY_PROFILE_DIR is its profile; CLIPPY_SDK_HOME is a private folder for
// the SDK's config and session id; CLIPPY_MCP_CONFIG lists the profile's
// connectors and integrations; CLIPPY_ADD_DIRS lists the git folders behind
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
    console.error(`clippy-sdk: ${name} is not set`)
    process.exit(1)
  }
  return v
}
const envFile = need('CLIPPY_ENV_FILE')
const profileDir = need('CLIPPY_PROFILE_DIR')
const home = need('CLIPPY_SDK_HOME')
mkdirSync(home, { recursive: true, mode: 0o700 })

const log = (msg: string) => console.error(`clippy-sdk: ${msg}`)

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
  addDirs: (process.env.CLIPPY_ADD_DIRS ?? '').split(':').filter(Boolean),
  home,
  mcpServers: () => loadMcpServers(process.env.CLIPPY_MCP_CONFIG, undefined, log),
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
