// ttyl-sdk with TTYL_SESSIONS=1: the import's ACP helper
// (docs/PROJECTS-PHASE-5.md, 5.2). ttyld asks one Agent Client Protocol
// agent for the sessions it remembers, or for one session's messages, and
// the agent is stopped when it has answered. ttyld writes {agent, op,
// session?, cwd?} on stdin and reads one JSON line from stdout. A failure
// exits 1 with the reason as the last line on stderr.
// - `list`: `initialize`, then `session/list` with no folder, every page.
//   Prints {lists, sessions: [{id, cwd, title, updated_at}]}; `lists` is
//   false, and nothing is asked, when `initialize` offers no list.
// - `load`: `initialize`, then `session/load` in the session's folder with
//   no MCP servers. Prints {messages: [{role, text}]}: the owner's and the
//   agent's text the replay sent, tool calls left out.
// It never sends `session/new` or `session/prompt`, and refuses every
// request the agent makes (a permission, a file, a terminal). The working
// directory is ttyld's scan folder.

import { initParams } from './acp.ts'
import { agentEnv, findCommand, VERSION } from './agent-env.ts'
import { agentById, type AgentSpec } from './agents.ts'
import { Rpc, processTransport } from './rpc.ts'

/** What ttyld writes on stdin. */
export type SessionsRequest = { agent: AgentSpec; op: 'list' } | { agent: AgentSpec; op: 'load'; session: string; cwd: string }

/** One session as the agent listed it. */
export interface Listed {
  id: string
  cwd: string | null
  title: string | null
  /** Unix ms. */
  updated_at: number | null
}

/** One message of a loaded session, oldest first. */
export interface Replayed {
  role: 'user' | 'agent'
  text: string
}

/** Pages read at most, in case an agent hands back cursors forever. */
const MAX_PAGES = 200

export function parseRequest(text: string): SessionsRequest {
  const v = JSON.parse(text)
  const agent = typeof v?.agent === 'string' ? agentById(v.agent) : undefined
  if (!agent || agent.protocol !== 'acp') throw new Error(`${JSON.stringify(v?.agent)} isn't an ACP agent`)
  if (v.op === 'list') return { agent, op: 'list' }
  if (v.op !== 'load') throw new Error(`unknown op ${JSON.stringify(v?.op)}`)
  if (typeof v.session !== 'string' || !v.session) throw new Error('a load needs the session')
  if (typeof v.cwd !== 'string' || !v.cwd.startsWith('/')) throw new Error("a load needs the session's folder")
  return { agent, op: 'load', session: v.session, cwd: v.cwd }
}

const text = (v: unknown): string | null => (typeof v === 'string' && v ? v : null)

/** `updatedAt` as Unix ms: ISO 8601, or seconds or ms since the epoch. */
function ms(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return Math.round(v > 1e12 ? v : v * 1000)
  if (typeof v !== 'string') return null
  const t = Date.parse(v)
  return Number.isNaN(t) ? null : t
}

/** Every session the agent lists, with no folder given: Antigravity ignores one anyway. */
export async function listSessions(rpc: Rpc): Promise<{ lists: boolean; sessions: Listed[] }> {
  const init = await rpc.request('initialize', initParams(VERSION))
  if (init?.agentCapabilities?.sessionCapabilities?.list == null) return { lists: false, sessions: [] }
  const sessions: Listed[] = []
  let cursor: string | null = null
  for (let page = 0; page < MAX_PAGES; page++) {
    const r: any = await rpc.request('session/list', cursor ? { cursor } : {})
    for (const s of Array.isArray(r?.sessions) ? r.sessions : []) {
      const id = text(s?.sessionId)
      if (id) sessions.push({ id, cwd: text(s.cwd), title: text(s.title), updated_at: ms(s.updatedAt) })
    }
    const next = text(r?.nextCursor)
    if (!next || next === cursor) break
    cursor = next
  }
  return { lists: true, sessions }
}

/**
 * The messages `session/load` replays: each run of the owner's or the
 * agent's text chunks is one message, and a tool call ends the agent's, as
 * Claude Code's transcript keeps the text on either side of one apart.
 */
export async function loadSession(rpc: Rpc, agent: AgentSpec, session: string, cwd: string): Promise<Replayed[]> {
  const messages: Replayed[] = []
  let open: Replayed | null = null
  rpc.on('session/update', (p: any) => {
    const u = p?.update
    const role = u?.sessionUpdate === 'user_message_chunk' ? 'user' : u?.sessionUpdate === 'agent_message_chunk' ? 'agent' : null
    if (!role) {
      if (u?.sessionUpdate === 'tool_call') open = null
      return
    }
    if (u.content?.type !== 'text' || typeof u.content.text !== 'string') return
    if (open?.role !== role) messages.push((open = { role, text: '' }))
    open.text += u.content.text
  })
  const init = await rpc.request('initialize', initParams(VERSION))
  if (!init?.agentCapabilities?.loadSession) throw new Error(`${agent.label} can't load a session`)
  await rpc.request('session/load', { sessionId: session, cwd, mcpServers: [] })
  return messages.flatMap((m) => (m.text.trim() ? [{ role: m.role, text: m.text.trim() }] : []))
}

/** Reads the request, starts the agent, asks it, and prints the answer. Returns the exit code. */
export async function runSessions(input: string, env: Record<string, string | undefined>): Promise<number> {
  const began = performance.now()
  const log = (m: string) => console.error(`ttyl-sdk sessions +${Math.round(performance.now() - began)}ms: ${m}`)
  let rpc: Rpc | null = null
  try {
    const req = parseRequest(input)
    const command = findCommand(req.agent.command, env)
    if (!command) throw new Error(`${req.agent.label} isn't installed: ttyl couldn't find \`${req.agent.command}\`.`)
    rpc = new Rpc(processTransport(command, req.agent.args, { cwd: process.cwd(), env: agentEnv(env), log }), { jsonrpc: true, log })
    const out = req.op === 'list' ? await listSessions(rpc) : { messages: await loadSession(rpc, req.agent, req.session, req.cwd) }
    log(`${req.agent.id} ${req.op} done`)
    const line = `${JSON.stringify(out)}\n`
    await new Promise<void>((resolve, reject) => process.stdout.write(line, (e) => (e ? reject(e) : resolve())))
    return 0
  } catch (e) {
    console.error(`ttyl-sdk sessions: ${(e as Error).message}`)
    return 1
  } finally {
    rpc?.close()
  }
}
