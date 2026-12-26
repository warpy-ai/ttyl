// ttyl-sdk: started by ttyld for one mate. Runs Claude Code headless through
// the Agent SDK, on the owner's own login or the profile's Console key. A
// mate whose model names another agent (`codex`, `gemini/...`, see
// src/agents.ts) runs that agent instead, on its own login: Codex through
// its app server, the others through the Agent Client Protocol.
// TTYL_ENV_FILE holds the mate's id, secret and hub address;
// TTYL_PROFILE_DIR is its profile; TTYL_SDK_HOME is a private folder for
// the SDK's config and session id; TTYL_MCP_CONFIG lists the profile's
// connectors and integrations; TTYL_PLUGINS lists the plugins every mate
// loads; TTYL_ADD_DIRS lists the git folders behind
// its worktrees and the folders below; TTYL_ARTIFACTS is the folder ttyld
// publishes from when a turn ends; TTYL_PROJECT_MEMORY and TTYL_MATE_MEMORY
// are the project's and the mate's memory (a helper has no mate memory),
// and TTYL_TEAM_MEMORY its teammates', which it only reads;
// TTYL_SPARE_WORKER=1 starts it before any mate needs it: it waits for the mate's
// environment and folder on stdin (src/spare.ts), then runs as below.
// TTYL_CLAUDE is the owner's installed `claude`. The working directory is
// the workspace. With TTYL_ASK=1 it answers one question instead and exits
// (src/ask.ts), and with TTYL_SESSIONS=1 it lists an ACP agent's sessions or
// loads one (src/sessions.ts).

import { mkdirSync, readSync } from 'node:fs'
import { delimiter, dirname, join } from 'node:path'
import type { Server } from 'node:net'
import { readEnvFile, splitPaths } from './env.ts'
import { HubClient } from './hub.ts'
import { loadMcpServers, ttylCommand, type McpServer } from './mcp-config.ts'
import { toolsSocket } from './relay.ts'
import { createAcp } from './acp.ts'
import { agentEnv, agentInstructions, agentNotices, findCommand, folderEnv, VERSION } from './agent-env.ts'
import { parseModel, type AgentSpec } from './agents.ts'
import { createCodex } from './codex.ts'
import { pooledTransport, poolSocketIn, spawnPoolBroker } from './pool.ts'
import { Rpc } from './rpc.ts'
import { createWorker, readPlugins, type Worker } from './sdk.ts'
import { createTurnWorker } from './turns.ts'
import { memoryRoots } from './memory-access.ts'
import { nameSocket, removeStaleSockets, serveShellTools } from './shell-tools.ts'
import { runAsk } from './ask.ts'
import { runSessions } from './sessions.ts'
import { claimSpare } from './spare.ts'
import type { PermissionMode } from './protocol.ts'

// A quick call and the import's ACP helper need no hub, no mate and no session.
if (process.env.TTYL_ASK === '1') {
  const { query, startup } = await import('@anthropic-ai/claude-agent-sdk')
  process.exit(await runAsk(() => Bun.stdin.text(), process.env, { query, startup }, claudePath()))
}
if (process.env.TTYL_SESSIONS === '1') process.exit(await runSessions(await Bun.stdin.text(), process.env))

// A spare worker (TTYL_SPARE_WORKER=1) has booted and loaded the Agent SDK but
// belongs to no mate yet: it waits for ttyld to hand it one (src/spare.ts)
// and then carries on as that mate's worker.
if (process.env.TTYL_SPARE_WORKER === '1') {
  await import('@anthropic-ai/claude-agent-sdk')
  claimSpare((buf) => readSync(0, buf), process.env, (dir) => process.chdir(dir), (msg) => console.error(`ttyl-sdk +${Math.round(performance.now())}ms: ${msg}`))
}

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

// Milliseconds since the worker started, so ttyld.log shows where a slow
// start went.
const log = (msg: string) => console.error(`ttyl-sdk +${Math.round(performance.now())}ms: ${msg}`)

/** The owner's language, from the env file ttyld wrote for this mate. */
const locale = (() => {
  try {
    return readEnvFile(envFile).locale
  } catch {
    return undefined
  }
})()

let worker: Worker
let shellTools: Server | null = null
const hub = new HubClient(() => readEnvFile(envFile), {
  onEvent: (content, meta, attachments) => worker.deliver(content, meta, attachments),
  onVerdict: (id, behavior) => worker.verdict(id, behavior),
  onControl: (frame) => {
    worker.control(frame)
    // ttyld sends the mate's settings right after its welcome: start the
    // agent now, with them, so the first message finds it ready.
    if (frame.type === 'settings') worker.warm()
  },
  log,
})
// The mate's model says which agent it runs on (src/agents.ts).
const picked = parseModel(process.env.TTYL_MODEL)
const addDirs = splitPaths(process.env.TTYL_ADD_DIRS)
// The folders its memory rule allows, resolved once (src/memory-access.ts).
const memory = memoryRoots(process.env)
worker = picked.agent.protocol === 'claude' ? createWorker({
  hub,
  sdk: await import('@anthropic-ai/claude-agent-sdk').then(({ query, createSdkMcpServer, tool }) => ({ query, createSdkMcpServer, tool })),
  profileDir,
  workspace: process.cwd(),
  addDirs,
  memory,
  model: picked.model,
  home,
  claudePath: claudePath(),
  mcpServers: () => loadMcpServers(process.env.TTYL_MCP_CONFIG, undefined, log),
  plugins: () => readPlugins(process.env.TTYL_PLUGINS),
  ...(process.env.TTYL_AGENT_TYPE ? { agentType: process.env.TTYL_AGENT_TYPE } : {}),
  ...(locale ? { locale } : {}),
  log,
}) : otherAgent(picked.agent, picked.model)
hub.start()

/** A mate on Codex or an Agent Client Protocol agent, signed in with its own login. */
function otherAgent(agent: AgentSpec, model: string | undefined): Worker {
  const cwd = process.cwd()
  // `ttyl handoff` and friends from the agent's shell (docs/MATE-CLI.md).
  // One socket per worker: during a restart two workers for one mate can
  // overlap, and closing a server deletes its socket file.
  const shellSocket = join(dirname(envFile), `tools-${process.pid}.sock`)
  // Codex sets each thread's shell variables. An ACP agent's one shell
  // serves every mate on it, so its commands name the mate's socket, by a
  // name that each worker points at its own, since a session's
  // instructions outlive the worker that wrote them.
  const namedSocket = agent.protocol === 'codex' ? undefined : join(dirname(envFile), 'tools.sock')
  const instructions = agentInstructions(profileDir, locale, process.env, namedSocket)
  removeStaleSockets(dirname(envFile))
  serveShellTools(shellSocket, hub, cwd, log)
    .then((s) => {
      shellTools = s
      if (s && namedSocket) nameSocket(namedSocket, shellSocket, log)
    })
    .catch((e) => log(`shell tools off: ${e}`))
  // The agent starts ttyl's stdio server, which reaches the mate tools
  // this worker serves (src/relay.ts).
  const socket = toolsSocket()
  const ttyl = ttylCommand(process.env.TTYL_MCP_CONFIG)
  const ttylServer: Record<string, McpServer> = ttyl ? { ttyl: { type: 'stdio', ...ttyl, env: { TTYL_TOOLS: socket } } } : {}
  if (!ttyl) log('no ttyl server in the MCP config: the agent gets no mate tools')
  // Each thread or session id the agent gives this worker goes to ttyld
  // once, so an import never takes it for one of the owner's.
  const reported = new Set<string>()
  let ready = false
  const nativeId = (id: string) => {
    // The thread or session is up: tell ttyld, so it marks "session ready"
    // (Claude does this when it lists its commands; these list none).
    if (!ready) {
      ready = true
      hub.request({ type: 'commands', names: [] }).catch((e) => log(`ready report failed: ${e}`))
    }
    if (reported.has(id)) return
    reported.add(id)
    hub.request({ type: 'native_id', agent: agent.id, id }).catch((e) => log(`session id report failed: ${e}`))
  }
  const modeApplied = (mode: PermissionMode | null) => {
    hub.request({ type: 'mode_applied', mode }).catch((e) => log(`mode report failed: ${e}`))
  }
  return createTurnWorker({
    hub,
    log,
    tools: { socket, workspace: cwd },
    ...(namedSocket ? { shellSocket: namedSocket } : {}),
    backend(ask, live, background, gone) {
      const command = findCommand(agent.command, process.env)
      if (!command) throw new Error(`${agent.label} isn't installed: ttyl couldn't find \`${agent.command}\`.`)
      // Nothing of this mate's: other mates on the agent share its process (src/pool.ts).
      const env = agentEnv(process.env)
      // The `ttyl` beside ttyld comes first, so `ttyl handoff` works without the CLI installed.
      if (process.env.TTYL_CLI_DIR) env.PATH = [process.env.TTYL_CLI_DIR, env.PATH].join(delimiter)
      // Retries and quota errors go to the box too, so a long wait isn't silent.
      const stderr = (text: string) => {
        log(text)
        for (const notice of agentNotices(agent, text)) live.step({ kind: 'error', text: notice })
      }
      // One warm Codex app-server or ACP agent for the mates in this data dir
      // with the same agent and env, each on its own thread or session.
      // Falls back transparently to a direct process if the pool is unavailable.
      const poolSocket = poolSocketIn(dirname(dirname(dirname(envFile))), process.env.TTYL_DAEMON_PID)
      const transport = pooledTransport(
        poolSocket,
        { protocol: agent.protocol === 'codex' ? 'codex' : 'acp', command, args: agent.args, cwd, env },
        { spawnBroker: () => spawnPoolBroker(poolSocket), log: stderr },
      )
      const rpc = new Rpc(transport, { jsonrpc: agent.protocol === 'acp', log })
      // Read at each start, like the Claude worker, so a new connector is there.
      const mcpServers = { ...loadMcpServers(process.env.TTYL_MCP_CONFIG, undefined, log), ...ttylServer }
      const common = { rpc, ask, live, cwd, instructions, home, version: VERSION, log, mcpServers, memory, nativeId, modeApplied, gone }
      return agent.protocol === 'codex'
        ? createCodex({
            ...common,
            writableRoots: [profileDir, ...addDirs],
            toolsSocket: shellSocket,
            ...(model ? { model } : {}),
            // Commands it leaves running wake it when they end.
            background,
            // A Codex config that inherits only core variables would hide these from the shell.
            shellEnv: { TTYL_TOOLS_SOCKET: shellSocket, ...folderEnv(process.env) },
          })
        : createAcp({ ...common, env, agent, background, ...(model ? { model } : {}) })
    },
  })
}

const shutdown = () => {
  shellTools?.close()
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
