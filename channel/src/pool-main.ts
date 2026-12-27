// ttyl-worker pool <socketPath>: long-lived warm process broker for Codex
// (`codex app-server`) and ACP agents (`agy acp`, `gemini`, `opencode`, etc.).
// Auto-started on demand by `pooledTransport` and exits automatically once all
// pooled servers have been idle.

import { dirname } from 'node:path'
import { DEFAULT_POOL_IDLE_MS, dropDeadPools, PoolAlreadyRunning, servePool } from './pool.ts'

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
  // Shared agents run in the data folder: each session names its own.
  cwd: dirname(socketPath),
  onEmpty: () => {
    log('all warm servers idle; exiting')
    broker.close()
    process.exit(0)
  },
  log,
}).catch((e) => {
  // Another broker won the cold-boot race and is serving: nothing to do.
  if (e instanceof PoolAlreadyRunning) {
    log('another broker is already serving; exiting')
    process.exit(0)
  }
  throw e
})

dropDeadPools(dirname(socketPath))
log(`listening on ${socketPath} (idle ttl ${Math.round(idleMs / 1000)}s)`)

// Pooled children must not outlive the ttyld that owns them: when it is gone,
// stop them (its restart starts a fresh broker on demand).
const owner = Number(process.env.TTYL_DAEMON_PID)
if (Number.isInteger(owner) && owner > 0) {
  const watch = setInterval(() => {
    try {
      process.kill(owner, 0)
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'EPERM') return
      log(`ttyld (${owner}) is gone; exiting`)
      broker.close()
      process.exit(0)
    }
  }, 5_000)
  watch.unref?.()
}

const shutdown = () => {
  broker.close()
  process.exit(0)
}
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
