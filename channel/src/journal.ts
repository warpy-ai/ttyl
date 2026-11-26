// A short log of what a mate's agent did with its tools, one line each, in
// `<home>/tools.jsonl`. When the owner moves the mate to another agent
// (Claude Code to Codex, say), ttyld hands the new one these lines with
// the conversation, so it knows what was run and changed, not only what
// was said (docs/SPEC.md, "Switching agents").

import { appendFileSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** Lines kept; the file is trimmed back to this when it doubles. */
export const KEEP = 300
const MAX_LINE = 200

const clip = (s: string) => {
  const one = s.replace(/\s+/g, ' ').trim()
  return one.length > MAX_LINE ? `${one.slice(0, MAX_LINE - 1)}…` : one
}

const str = (v: unknown) => (typeof v === 'string' ? v : '')

/** The ttyl tools are the conversation itself; they're in the messages already. */
const SKIP = /^(mcp__ttyl__|reply$|set_status$|TodoWrite$|ToolSearch$)/

/** One line for a Claude Code tool call, or null when it isn't worth one. */
export function toolLine(name: string, input: Record<string, unknown>): string | null {
  if (SKIP.test(name)) return null
  switch (name) {
    case 'Bash':
      return `ran \`${clip(str(input.command))}\``
    case 'Write':
      return `wrote ${str(input.file_path)}`
    case 'Edit':
    case 'MultiEdit':
      return `edited ${str(input.file_path)}`
    case 'NotebookEdit':
      return `edited ${str(input.notebook_path)}`
    case 'Read':
      return `read ${str(input.file_path)}`
    case 'Grep':
      return `searched for \`${clip(str(input.pattern))}\`${input.path ? ` in ${str(input.path)}` : ''}`
    case 'Glob':
      return `listed ${clip(str(input.pattern))}`
    case 'WebFetch':
      return `fetched ${str(input.url)}`
    case 'WebSearch':
      return `searched the web for "${clip(str(input.query))}"`
    case 'Task':
    case 'Agent':
      return `started a subagent: ${clip(str(input.description) || str(input.prompt))}`
    default:
      return `used ${name}`
  }
}

/** Appends lines to the journal, trimming it now and then. Never throws. */
export function record(home: string, lines: string[], now = Date.now()) {
  if (!lines.length) return
  const file = join(home, 'tools.jsonl')
  try {
    appendFileSync(file, lines.map((line) => `${JSON.stringify({ at: now, line })}\n`).join(''), { mode: 0o600 })
    if (statSync(file).size > KEEP * 2 * 120) {
      const kept = readFileSync(file, 'utf8').split('\n').filter(Boolean).slice(-KEEP)
      writeFileSync(file, `${kept.join('\n')}\n`, { mode: 0o600 })
    }
  } catch {
    // Only a convenience for a later switch.
  }
}

/** Claude Code's tool calls in one SDK message (the mate's own, not a subagent's). */
export function sdkToolLines(m: unknown): string[] {
  const msg = m as { type?: string; parent_tool_use_id?: unknown; message?: { content?: unknown } }
  if (msg?.type !== 'assistant' || msg.parent_tool_use_id != null || !Array.isArray(msg.message?.content)) return []
  const out: string[] = []
  for (const b of msg.message.content as { type?: string; name?: unknown; input?: unknown }[]) {
    if (b?.type !== 'tool_use' || typeof b.name !== 'string') continue
    const line = toolLine(b.name, (b.input && typeof b.input === 'object' ? b.input : {}) as Record<string, unknown>)
    if (line) out.push(line)
  }
  return out
}

/** A finished Codex item, as a line. */
export function codexItemLine(item: unknown): string | null {
  const i = item as { type?: string; command?: unknown; changes?: unknown; query?: unknown }
  if (i?.type === 'commandExecution') return `ran \`${clip(str(i.command))}\``
  if (i?.type === 'fileChange' && Array.isArray(i.changes)) {
    const paths = i.changes.map((c: { path?: unknown }) => str(c?.path)).filter(Boolean)
    return paths.length ? `changed ${clip(paths.join(', '))}` : null
  }
  if (i?.type === 'webSearch') return `searched the web for "${clip(str(i.query))}"`
  return null
}

/** An ACP tool call, as a line: its title says what it does. */
export function acpToolLine(update: unknown): string | null {
  const u = update as { title?: unknown; kind?: unknown }
  const title = clip(str(u?.title))
  if (!title) return null
  return u.kind === 'execute' ? `ran ${title}` : title
}
