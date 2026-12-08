// A turn's steps as the box shows them: the mate's words stay in the
// open, and each run of tool calls between them folds into one group with
// a summary in plain words ("Ran 6 commands", "Read 4 files, edited 2
// files"). Every rule reads the entry lines, or a step's kind when its
// agent names one (ACP), so it works the same for Claude, Codex and ACP.

import type { SubagentEntry } from './types.ts'
import { t, tn } from './i18n/index.ts'

export type Segment =
  | { kind: 'text'; entry: SubagentEntry }
  /** A maximal run of tool, error and thinking entries. */
  | { kind: 'group'; key: string; steps: SubagentEntry[] }

/** The mate's words, each its own segment, and the runs between them as groups. */
export function segments(entries: SubagentEntry[]): Segment[] {
  const out: Segment[] = []
  let group: SubagentEntry[] | null = null
  for (const e of entries) {
    if (e.kind === 'text') {
      group = null
      out.push({ kind: 'text', entry: e })
    } else if (group) {
      group.push(e)
    } else {
      group = [e]
      out.push({ kind: 'group', key: `${e.at}:${e.text}`, steps: group })
    }
  }
  return out
}

/** The tool's name and the rest of its line. */
export function splitTool(text: string): [string, string] {
  const i = text.indexOf(' ')
  return i < 0 ? [text, ''] : [text.slice(0, i), text.slice(i + 1)]
}

export type Kind = 'run' | 'read' | 'edit' | 'search' | 'fetch' | 'agent' | 'step'

/**
 * A line's first word, lowercased, to its kind. Claude's names, Codex's
 * (`codexStepLine`: Bash, Edit, WebSearch, Subagent) and ACP's titles, for
 * a step that came without its kind (`acpToolLine`: "ran …" for a command,
 * otherwise the agent's own title).
 */
const KIND_OF: Record<string, Kind> = {
  bash: 'run', ran: 'run', shell: 'run',
  read: 'read', read_file: 'read',
  edit: 'edit', write: 'edit', multiedit: 'edit', notebookedit: 'edit', write_file: 'edit', replace: 'edit',
  grep: 'search', glob: 'search', search: 'search', websearch: 'search', web_search: 'search', google_web_search: 'search',
  webfetch: 'fetch', fetch: 'fetch', web_fetch: 'fetch',
  subagent: 'agent', agent: 'agent', task: 'agent',
}

export function kindOf(e: SubagentEntry): Kind {
  if (e.tool_kind && e.tool_kind !== 'unknown') return e.tool_kind
  return KIND_OF[splitTool(e.text)[0].toLowerCase()] ?? 'step'
}

/** Each kind's phrase, done and while it runs. */
const PHRASE: Record<Kind, (n: number, live: boolean) => string> = {
  run: (n, live) =>
    live ? tn(n, 'Running 1 command', 'Running {n} commands') : tn(n, 'Ran 1 command', 'Ran {n} commands'),
  read: (n, live) => (live ? tn(n, 'Reading 1 file', 'Reading {n} files') : tn(n, 'Read 1 file', 'Read {n} files')),
  edit: (n, live) =>
    live ? tn(n, 'Editing 1 file', 'Editing {n} files') : tn(n, 'Edited 1 file', 'Edited {n} files'),
  search: (n, live) =>
    live ? tn(n, 'Running 1 search', 'Running {n} searches') : tn(n, 'Searched once', 'Searched {n} times'),
  fetch: (n, live) =>
    live ? tn(n, 'Fetching 1 page', 'Fetching {n} pages') : tn(n, 'Fetched 1 page', 'Fetched {n} pages'),
  agent: (n, live) =>
    live ? tn(n, 'Running 1 agent', 'Running {n} agents') : tn(n, 'Ran 1 agent', 'Ran {n} agents'),
  step: (n) => tn(n, '1 step', '{n} steps'),
}

/**
 * A group's summary: its two most frequent kinds, then "and N more", then
 * how many failed. `live` words it as still going.
 */
export function summary(steps: SubagentEntry[], live = false): string {
  const counts = new Map<Kind, number>()
  let failed = 0
  // A failed step and the error line that reports it are one failure, even
  // when other calls ran between them: each failed step covers one error.
  let unreported = 0
  for (const e of steps) {
    if (e.kind === 'error') {
      if (unreported) unreported--
      else failed++
    } else if (e.kind === 'tool') {
      counts.set(kindOf(e), (counts.get(kindOf(e)) ?? 0) + 1)
      if (broke(e)) {
        failed++
        unreported++
      }
    }
  }
  // Map keeps first-seen order, and the sort is stable, so ties go to the earlier kind.
  const kinds = [...counts].sort((a, b) => b[1] - a[1])
  if (!kinds.length) return live ? t('Thinking') : t('Thought')
  const shown = kinds.slice(0, 2)
  const rest = kinds.slice(2).reduce((sum, [, n]) => sum + n, 0)
  let line = shown.map(([k, n], i) => (i ? lower(PHRASE[k](n, live)) : PHRASE[k](n, live))).join(', ')
  if (rest) line += ` ${tn(rest, 'and 1 more', 'and {n} more')}`
  if (failed) line += `, ${tn(failed, '1 failed', '{n} failed')}`
  return line
}

/** A tool step that ended badly: its status says so, or a nonzero exit code. */
const broke = (e: SubagentEntry) => e.kind === 'tool' && (e.status === 'failed' || !!e.exit_code)

const lower = (s: string) => s.charAt(0).toLowerCase() + s.slice(1)

/**
 * A step's one-line title. A command or a subagent shows its description
 * (or the command itself) without the tool's name; a file shows its verb
 * and its file name. An error is its message.
 */
export function title(e: SubagentEntry): string {
  if (e.kind !== 'tool') return e.text
  const [name, rest] = splitTool(e.text)
  if (!rest) return name
  const kind = kindOf(e)
  if (kind === 'run' || kind === 'agent') return rest
  const path = (kind === 'read' || kind === 'edit') && !/\s/.test(rest)
  return `${name} ${path ? (rest.split('/').filter(Boolean).pop() ?? rest) : rest}`
}
