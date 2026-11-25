#!/usr/bin/env bun
// clippy-channel: started by Claude Code over stdio for one clippy.
// Reads its id, secret and hub address from the file in CLIPPY_ENV_FILE.

import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { readEnvFile } from './env.ts'
import { HubClient } from './hub.ts'
import { createChannelServer } from './server.ts'

const envFile = process.env.CLIPPY_ENV_FILE
if (!envFile) {
  console.error('clippy-channel: CLIPPY_ENV_FILE is not set')
  process.exit(1)
}

// stdout belongs to MCP; logs go to stderr.
const log = (msg: string) => console.error(`clippy-channel: ${msg}`)

let channel: ReturnType<typeof createChannelServer>
const hub = new HubClient(() => readEnvFile(envFile), {
  onEvent: (content, meta) => {
    channel.deliver(content, meta).catch((e) => log(`could not deliver: ${e}`))
  },
  onVerdict: (id, behavior) => {
    channel.verdict(id, behavior).catch((e) => log(`could not relay verdict: ${e}`))
  },
  log,
})
channel = createChannelServer(hub)

// Connect to clippyd only once Claude Code has finished the MCP handshake,
// so no event arrives before the session can take it.
channel.server.oninitialized = () => hub.start()
await channel.server.connect(new StdioServerTransport())

const shutdown = () => {
  hub.close()
  process.exit(0)
}
process.stdin.on('close', shutdown)
process.on('SIGTERM', shutdown)
