#!/usr/bin/env bun
// ttyl-sdk: started by ttyld for one mate. Runs Claude Code headless through
// the Agent SDK, on the owner's own login or the profile's Console key.
// TTYL_ENV_FILE holds the mate's id, secret and hub address;
// TTYL_PROFILE_DIR is its profile; TTYL_SDK_HOME is a private folder for
// the SDK's config and session id; TTYL_MCP_CONFIG lists the profile's
// connectors and integrations; TTYL_PLUGINS lists the plugins every mate
// loads; TTYL_ADD_DIRS lists the git folders behind
// its worktrees; TTYL_CLAUDE is the owner's installed `claude`. The working
// directory is the workspace.

import { mkdirSync } from 'node:fs'
import { createSdkMcpServer, query, tool } from '@anthropic-ai/claude-agent-sdk'
import { readEnvFile } from './env.ts'
import { HubClient } from './hub.ts'
import { loadMcpServers } from './mcp-config.ts'
import { createWorker, readPlugins, type Worker } from './sdk.ts'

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

/** The owner's `claude`, as an absolute path when it can be found. */
function claudePath(): string | undefined {
  const c = process.env.TTYL_CLAUDE || 'claude'
  return c.includes('/') ? c : (Bun.which(c) ?? undefined)
}

const log = (msg: string) => console.error(`ttyl-sdk: ${msg}`)

let worker: Worker
const hub = new HubClient(() => readEnvFile(envFile), {
  onEvent: (content, meta, attachments) => worker.deliver(content, meta, attachments),
  onVerdict: (id, behavior) => worker.verdict(id, behavior),
  onControl: (frame) => worker.control(frame),
  log,
})
worker = createWorker({
  hub,
  sdk: { query, createSdkMcpServer, tool },
  profileDir,
  workspace: process.cwd(),
  addDirs: (process.env.TTYL_ADD_DIRS ?? '').split(':').filter(Boolean),
  model: process.env.TTYL_MODEL || undefined,
  home,
  claudePath: claudePath(),
  mcpServers: () => loadMcpServers(process.env.TTYL_MCP_CONFIG, undefined, log),
  plugins: () => readPlugins(process.env.TTYL_PLUGINS),
  log,
})
hub.start()

const shutdown = () => {
  worker.close()
  hub.close()
  process.exit(0)
}
process.on('SIGTERM', shutdown)
// A worker never outlives the ttyld that started it: the next ttyld starts
// its own, and two workers for one mate would fight over the hub.
const parent = process.ppid
setInterval(() => {
  if (process.ppid !== parent) shutdown()
}, 2000).unref()
process.on('SIGINT', shutdown)
