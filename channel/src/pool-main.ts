#!/usr/bin/env bun
// ttyl-worker pool <socketPath>: long-lived warm process broker for Codex
// (`codex app-server`) and ACP agents (`agy acp`, `gemini`, `opencode`, etc.).
// Auto-started on demand by `pooledTransport` and exits automatically once all
// pooled servers have been idle.

import { DEFAULT_POOL_IDLE_MS, servePool } from './pool.ts'

const socketPath = process.argv[2]
if (!socketPath) {
  console.error('usage: ttyl-worker pool <socket-path>')
  process.exit(2)
}

const idleEnv = Number(process.env.TTYL_POOL_IDLE_MS)
const idleMs = Number.isFinite(idleEnv) && idleEnv > 0 ? idleEnv : DEFAULT_POOL_IDLE_MS
const log = (msg: string) => console.error(`ttyl-pool: ${msg}`)

const broker = await servePool(socketPath, {
  idleMs,
  onEmpty: () => {
    log('all warm servers idle; exiting')
    broker.close()
    process.exit(0)
  },
  log,
})

log(`listening on ${socketPath} (idle ttl ${Math.round(idleMs / 1000)}s)`)

const shutdown = () => {
  broker.close()
  process.exit(0)
}
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
