#!/usr/bin/env bun
// ttyl-channel: started over stdio for one mate. Started by Claude Code,
// it is the mate's channel and reads its id, secret and hub address from
// the file in TTYL_ENV_FILE. Started by Codex or an ACP agent, it gets
// TTYL_TOOLS instead and only pipes to the tools its worker serves.

import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { readEnvFile } from './env.ts'
import { HubClient } from './hub.ts'
import { pipeTools } from './relay.ts'
import { createChannelServer } from './server.ts'

// src/relay.ts says why the tools live in the worker.
const relay = process.env.TTYL_TOOLS
if (relay) pipeTools(relay)
else await channel()

async function channel() {
  const envFile = process.env.TTYL_ENV_FILE
  if (!envFile) {
    console.error('ttyl-channel: TTYL_ENV_FILE is not set')
    process.exit(1)
  }

  // stdout belongs to MCP; logs go to stderr.
  const log = (msg: string) => console.error(`ttyl-channel: ${msg}`)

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

  // Connect to ttyld only once Claude Code has finished the MCP handshake,
  // so no event arrives before the session can take it.
  channel.server.oninitialized = () => hub.start()
  await channel.server.connect(new StdioServerTransport())

  const shutdown = () => {
    hub.close()
    process.exit(0)
  }
  process.stdin.on('close', shutdown)
  process.on('SIGTERM', shutdown)
}
