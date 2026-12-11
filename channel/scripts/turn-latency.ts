#!/usr/bin/env bun
// Times one mate turn end to end through the real worker (src/sdk.ts) and
// the owner's installed `claude`, with a fake hub that stamps each frame.
// Prints when the first draft, the first reply text and the turn's end
// reach ttyld, relative to the message being delivered. Each start is a
// fresh session: `cold` gets the message first, `warmed` is warmed up as
// sdk-main does on connect, `second` already answered one message.
//
//   bun scripts/turn-latency.ts [runs=3] [message]
//
// Uses the default profile's persona and the owner's Claude Code login.
// TTYL_MCP_CONFIG, TTYL_PLUGINS, TTYL_ADD_DIRS and TTYL_MODEL work as they
// do for a mate; BENCH_WORKSPACE runs in a mate's workspace instead of a
// fresh empty folder.

import { mkdtempSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { createSdkMcpServer, query, tool } from '@anthropic-ai/claude-agent-sdk'
import { splitPaths } from '../src/env.ts'
import { loadMcpServers } from '../src/mcp-config.ts'
import { createWorker, readPlugins } from '../src/sdk.ts'
import type { Request } from '../src/protocol.ts'

const runs = Number(process.argv[2] ?? 3)
const message = process.argv[3] ?? 'hi, how are you?'
const profileDir = process.env.TTYL_PROFILE_DIR ?? join(homedir(), 'ttyl/profiles/default')
const claude = Bun.which('claude') ?? undefined

type Mark = { draft?: number; reply?: number; end?: number; frames: string[] }

type Start = 'cold' | 'warmed' | 'second'

async function once(i: number, start: Start): Promise<Mark> {
  const home = mkdtempSync(join(tmpdir(), 'ttyl-bench-'))
  const workspace = process.env.BENCH_WORKSPACE ?? mkdtempSync(join(tmpdir(), 'ttyl-bench-ws-'))
  let t0 = 0
  const mark: Mark = { frames: [] }
  const at = () => Math.round(performance.now() - t0)
  const hub = {
    async request(r: Request) {
      if (!t0) return
      if (r.type === 'activity') {
        if (r.draft?.text && mark.draft === undefined) mark.draft = at()
        if (r.done && mark.end === undefined) mark.end = at()
      } else if (r.type === 'reply' && mark.reply === undefined) {
        mark.reply = at()
      }
      mark.frames.push(`${at()}ms ${r.type}${r.type === 'activity' && r.draft ? ' draft' : ''}`)
    },
    send() {},
  }
  const worker = createWorker({
    hub,
    sdk: { query, createSdkMcpServer, tool },
    profileDir,
    workspace,
    addDirs: splitPaths(process.env.TTYL_ADD_DIRS),
    home,
    claudePath: claude,
    // As ttyld starts a mate: the profile's connectors and the shared plugins.
    mcpServers: () => loadMcpServers(process.env.TTYL_MCP_CONFIG, undefined, () => {}),
    plugins: () => readPlugins(process.env.TTYL_PLUGINS),
    ...(process.env.TTYL_MODEL ? { model: process.env.TTYL_MODEL } : {}),
    log: (m) => process.env.BENCH_LOG && console.error(`[log] ${m}`),
  })
  const meta = { mate_id: 'c_bench', kind: 'chat' as const, sender: 'owner' }
  if (start === 'warmed') {
    // As sdk-main does once ttyld welcomes the worker; the message comes
    // later. Claude Code reports `init` only with the first message, so wait.
    worker.warm()
    await Bun.sleep(Number(process.env.BENCH_WARM_MS ?? 10_000))
  }
  if (start === 'second') {
    // A system message first, as ttyld sends a new mate, so the timed turn
    // measures a running session, not its cold start.
    worker.deliver('You are new. Say nothing; call pass.', { ...meta, msg_id: 's_warm', kind: 'system' })
    await worker.idle()
  }
  t0 = performance.now()
  worker.deliver(message, { ...meta, msg_id: `m_${i}` })
  await worker.idle()
  worker.close()
  return mark
}

const starts = (process.env.BENCH_STARTS ?? 'cold,warmed,second').split(',') as Start[]
for (const start of starts) {
  for (let i = 0; i < runs; i++) {
    const m = await once(i, start)
    console.log(
      JSON.stringify({ start, run: i, firstDraftMs: m.draft, replyMs: m.reply, turnEndMs: m.end }),
    )
    if (process.env.BENCH_FRAMES) console.log(m.frames.join('\n'))
  }
}
process.exit(0)
