// Claude Code's own subagents (the Agent tool), for the mate's box in the app.
// The worker watches the SDK's stream: `task_*` system messages say when a
// subagent starts, how it is doing and how it ended; with
// `forwardSubagentText` its messages arrive tagged with the Agent call's
// `parent_tool_use_id`. Both become `agent` frames keyed by the task id, so
// ttyld keeps one entry per subagent and the box can show its transcript.

import type { SubagentEntry, Request } from './protocol.ts'

type SubagentRequest = Extract<Request, { type: 'subagent' }>

/** Claude Code's tool for starting a subagent, and its older name. */
export const AGENT_TOOLS = new Set(['Agent', 'Task'])

/** Characters kept per transcript entry and per prompt. */
const MAX_TEXT = 4000
const MAX_PROMPT = 2000

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null
const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v : undefined)
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s)

function blocks(message: Record<string, unknown>): Record<string, unknown>[] {
  const content = isRecord(message.message) ? message.message.content : undefined
  return Array.isArray(content) ? content.filter(isRecord) : []
}

/** One line for a tool call, the way the box shows tools: name and its main argument. */
export function toolLine(name: string, input: unknown): string {
  const i = isRecord(input) ? input : {}
  const arg =
    str(i.description) ??
    str(i.command) ??
    str(i.file_path) ??
    str(i.path) ??
    str(i.pattern) ??
    str(i.query) ??
    str(i.url) ??
    str(i.prompt) ??
    ''
  const short = name.startsWith('mcp__') ? name.split('__').slice(1).join(' ') : name
  return clip(arg ? `${short} ${arg.replace(/\s+/g, ' ').trim()}` : short, 200)
}

/** Claude Code's own edit tools: ttyld's `EDIT_TOOLS` (crew_touches.rs). */
const EDIT_TOOL_NAMES = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit'])

/**
 * A tool call's command or file path, for session touches (#564, #722):
 * unclipped, unlike `toolLine`'s 200-character display line, so a long path
 * or branch command still matches by name. Only a Bash command (for
 * branches) or an edit tool's own path field — not, say, a `Read`'s
 * `file_path`, which shouldn't count as a touch.
 */
export function toolInput(name: string, input: unknown): string | undefined {
  const i = isRecord(input) ? input : {}
  if (name === 'Bash') return str(i.command)
  if (EDIT_TOOL_NAMES.has(name)) return str(i.file_path) ?? str(i.path) ?? str(i.notebook_path)
  return undefined
}

interface Known {
  toolUseId?: string
}

/**
 * Follows one session's stream and returns the frames to send for each
 * message. Only subagent tasks are tracked; shells and monitors are not.
 */
export function agentTracker(now: () => number = Date.now) {
  /** Subagent tasks by task id. */
  const tasks = new Map<string, Known>()
  /** Agent tool calls by tool_use id: the task, once known, and the name the call gave it. */
  const calls = new Map<string, { task?: string; name?: string }>()

  function taskOf(toolUseId: unknown): string | undefined {
    return typeof toolUseId === 'string' ? calls.get(toolUseId)?.task : undefined
  }

  return (message: unknown): SubagentRequest[] => {
    if (!isRecord(message)) return []
    const out: SubagentRequest[] = []

    if (message.type === 'system') {
      const id = str(message.task_id)
      if (!id) return []
      switch (message.subtype) {
        case 'task_started': {
          const isAgent = message.task_type === 'local_agent' || typeof message.subagent_type === 'string'
          if (!isAgent) return []
          const toolUseId = str(message.tool_use_id)
          tasks.set(id, { toolUseId })
          const call = toolUseId ? calls.get(toolUseId) : undefined
          if (toolUseId) calls.set(toolUseId, { ...call, task: id })
          const prompt = str(message.prompt)
          out.push({
            type: 'subagent',
            id,
            status: 'running',
            description: clip(str(message.description) ?? 'Subagent', 200),
            ...(str(message.subagent_type) ? { agent_type: message.subagent_type as string } : {}),
            ...(call?.name ? { name: call.name } : {}),
            ...(prompt ? { prompt: clip(prompt, MAX_PROMPT) } : {}),
            ...(typeof message.is_backgrounded === 'boolean' ? { background: message.is_backgrounded } : {}),
            ...(str(message.parent_task_id) && tasks.has(message.parent_task_id as string)
              ? { parent: message.parent_task_id as string }
              : {}),
            started_at: now(),
          })
          return out
        }
        case 'task_progress': {
          if (!tasks.has(id)) return []
          const u = isRecord(message.usage) ? message.usage : {}
          out.push({
            type: 'subagent',
            id,
            ...usage(u),
            ...(str(message.last_tool_name) ? { last_tool: message.last_tool_name as string } : {}),
            ...(str(message.summary) ? { summary: clip(message.summary as string, 300) } : {}),
          })
          return out
        }
        case 'task_updated': {
          if (!tasks.has(id) || !isRecord(message.patch)) return []
          const p = message.patch
          const status =
            p.status === 'completed' ? 'completed' : p.status === 'failed' ? 'failed' : p.status === 'killed' ? 'stopped' : undefined
          const frame: SubagentRequest = { type: 'subagent', id }
          if (status) frame.status = status
          if (typeof p.is_backgrounded === 'boolean') frame.background = p.is_backgrounded
          if (status && status !== 'completed' && str(p.error)) frame.result = clip(p.error as string, MAX_TEXT)
          if (status) frame.ended_at = now()
          if (Object.keys(frame).length > 2) out.push(frame)
          return out
        }
        case 'task_notification': {
          if (!tasks.has(id)) return []
          const s = message.status
          const status = s === 'completed' ? 'completed' : s === 'failed' ? 'failed' : 'stopped'
          const u = isRecord(message.usage) ? message.usage : {}
          out.push({
            type: 'subagent',
            id,
            status,
            ...usage(u),
            ...(str(message.summary) ? { result: clip(message.summary as string, MAX_TEXT) } : {}),
            ended_at: now(),
          })
          return out
        }
      }
      return []
    }

    if (message.type !== 'assistant' && message.type !== 'user') return []
    const parent = message.parent_tool_use_id

    // A main-thread Agent call: remember the name it gives, for steering.
    if (message.type === 'assistant' && parent == null) {
      for (const b of blocks(message)) {
        if (b.type !== 'tool_use' || typeof b.id !== 'string' || typeof b.name !== 'string') continue
        if (!AGENT_TOOLS.has(b.name)) continue
        const name = isRecord(b.input) ? str(b.input.name) : undefined
        calls.set(b.id, { ...calls.get(b.id), ...(name ? { name } : {}) })
        const task = calls.get(b.id)?.task
        if (task && name) out.push({ type: 'subagent', id: task, name })
      }
      return out
    }

    // A message from inside a subagent: its transcript.
    const task = taskOf(parent)
    if (!task) return []
    const entries: SubagentEntry[] = []
    const at = now()
    for (const b of blocks(message)) {
      if (message.type === 'assistant' && b.type === 'text' && str(b.text)) {
        entries.push({ kind: 'text', text: clip((b.text as string).trim(), MAX_TEXT), at })
      } else if (message.type === 'assistant' && b.type === 'tool_use' && typeof b.name === 'string') {
        entries.push({ kind: 'tool', text: toolLine(b.name, b.input), input: toolInput(b.name, b.input), at })
      } else if (message.type === 'user' && b.type === 'tool_result' && b.is_error === true) {
        const t = typeof b.content === 'string' ? b.content : ''
        entries.push({ kind: 'error', text: clip(t.trim() || 'Tool failed', 300), at })
      }
    }
    if (entries.length) out.push({ type: 'subagent', id: task, entries })
    return out
  }
}

function usage(u: Record<string, unknown>) {
  const tokens = num(u.total_tokens)
  const tools = num(u.tool_uses)
  const ms = num(u.duration_ms)
  return {
    ...(tokens !== undefined ? { tokens } : {}),
    ...(tools !== undefined ? { tool_uses: tools } : {}),
    ...(ms !== undefined ? { duration_ms: ms } : {}),
  }
}

/**
 * A background Agent call becomes a ttyl helper (docs/DESIGN.md, "Helpers
 * and side panels"): plugin skills that fan out workers, like huddle's
 * fanout and panel, then get workers the person can watch and steer. Only
 * calls that ask for the background explicitly, from the mate itself (not
 * from inside a subagent), and only while the mate may start helpers.
 *
 * Returns the reason the Agent call is turned away, telling Claude what
 * happened instead, or `null` to let it run as a subagent.
 */
export async function agentToHelper(
  toolName: string,
  input: unknown,
  fromSubagent: boolean,
  start: (h: { task: string; name?: string; model?: string; agent_type?: string }) => Promise<string | void>,
): Promise<string | null> {
  if (!AGENT_TOOLS.has(toolName) || fromSubagent || !isRecord(input)) return null
  if (input.run_in_background !== true) return null
  const prompt = str(input.prompt)
  if (!prompt) return null
  const type = str(input.subagent_type)
  const model = str(input.model)
  const name = str(input.name)
  const description = str(input.description)
  const task = description ? `${description}\n\n${prompt}` : prompt
  try {
    const said = await start({
      task,
      ...(name ? { name: name.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').slice(0, 16) } : {}),
      ...(model ? { model } : {}),
      // general-purpose is what a helper is anyway.
      ...(type && !['general-purpose', 'generalPurpose', 'fork'].includes(type) ? { agent_type: type } : {}),
    })
    return (
      'ttyl ran this as a helper instead of a background subagent, so the person can watch and steer it. ' +
      (said || 'It started.') +
      ' Treat its replies as this agent\'s result: they arrive as messages from it. Do not start it again.'
    )
  } catch {
    // No room for another helper, or this mate is a helper itself: run it
    // as an ordinary subagent.
    return null
  }
}
