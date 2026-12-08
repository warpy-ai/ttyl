#!/usr/bin/env bun
// ttyl-worker: the channel and the Agent SDK worker in one program, so the
// release app ships a single executable (`bun run build`) and its owner
// needs no Bun. `ttyl-worker channel` runs src/index.ts and `ttyl-worker
// sdk` runs src/sdk-main.ts; in development ttyld runs those from source.

const roles = new Map<string | undefined, () => Promise<unknown>>([
  ['channel', () => import('./index.ts')],
  ['sdk', () => import('./sdk-main.ts')],
  ['pool', () => import('./pool-main.ts')],
])

const start = roles.get(process.argv[2])
if (!start) {
  console.error('usage: ttyl-worker channel|sdk|pool')
  process.exit(2)
}
// The entries see the argv they would see run on their own.
process.argv.splice(2, 1)
start()
