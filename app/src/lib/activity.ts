// What a working mate is doing, for its panel header's status
// (lib/panel-status.ts). `liveness` reads ttyld's facts: the tool call its
// worker reports, the running turn's steps, draft and marks, and its last
// sign of life. So a running tool, a silent model and a turn that already
// replied read the same for Claude, Codex and ACP. Otherwise the running
// turn's newest step gives the word, so a web search reads "Researching" and
// a file edit "Writing"; a turn with no steps yet falls back to the mate's
// note.

import { t } from './i18n/index.ts'
import { kindOf, splitTool, type Kind } from './steps.ts'
import type { BusyView, MateView, SubagentEntry, TurnView } from './types.ts'

export type Activity = 'thinking' | 'researching' | 'analyzing' | 'writing'

/** What a running mate is doing, as its header says it. */
export type Liveness =
  /** A tool call is open since `since`; `procs` once its worker's beat says whether the tool's processes work. */
  | { kind: 'tool'; line: string; since: number; procs?: 'working' | 'idle' }
  /** Its reply is stored at `since` and nothing followed it, but the turn hasn't ended. */
  | { kind: 'finishing'; since: number }
  /** No tool open and nothing streaming: the model has been silent since `since`. */
  | { kind: 'model'; since: number }
  /** Anything else: the word for what it does. */
  | { kind: 'doing'; activity: Activity }

/** Silence shorter than this is just thinking. */
export const QUIET_MS = 5_000
/**
 * A tool call still open a minute in has its worker's first busy beat
 * (channel/src/busy.ts), so a tool step this old without one has ended.
 */
export const BEAT_MS = 75_000

const OF_KIND: Record<Kind, Activity | null> = {
  run: 'analyzing',
  read: 'researching',
  search: 'researching',
  fetch: 'researching',
  edit: 'writing',
  agent: 'analyzing',
  step: null,
}

const RULES: [Activity, RegExp][] = [
  ['writing', /\b(writ|edit|fix|patch|refactor|implement|add|draft|rewrit|renam|updat|commit|build)/i],
  ['analyzing', /\b(test|analy|review|check|debug|compar|profil|measur|verif|lint|typecheck|run)/i],
  ['researching', /\b(read|search|look|grep|find|fetch|brows|research|scan|explor|open|investigat)/i],
]

function fromWords(text: string | null | undefined): Activity | null {
  if (text) for (const [a, re] of RULES) if (re.test(text)) return a
  return null
}

/** The words being written, else the last step: a tool by its kind, or by its title when neither its agent nor its line names one. */
function fromTurn(turn: TurnView): Activity | null {
  if (turn.draft?.text.trim()) return turn.draft.kind === 'text' ? 'writing' : 'thinking'
  const last = turn.entries.at(-1)
  if (!last) return null
  if (last.kind !== 'tool') return 'thinking'
  return OF_KIND[kindOf(last)] ?? fromWords(last.text)
}

/** What a running mate does now. `turn` is the running turn, when known. */
export function activity(note: string | null | undefined, turn?: TurnView): Activity {
  return (turn && fromTurn(turn)) ?? fromWords(note) ?? 'thinking'
}

/**
 * The tool call open now: the one ttyld's busy beat reports, else the
 * running turn's newest step when it is a tool that nothing has followed
 * (no draft, no reply), that hasn't ended, and that is younger than a beat.
 */
export function openTool(turn: TurnView | undefined, busy: BusyView | undefined, now: number): Omit<Extract<Liveness, { kind: 'tool' }>, 'kind'> | null {
  if (busy) return { line: busy.tool, since: busy.since, procs: busy.active ? 'working' : 'idle' }
  const last = turn?.entries.at(-1)
  if (!turn || turn.ended_at || turn.draft?.text.trim() || last?.kind !== 'tool') return null
  const ended = last.ended_at != null || last.status === 'done' || last.status === 'failed'
  const replied = (turn.marks?.replied_at ?? -Infinity) >= last.at
  return ended || replied || now - last.at > BEAT_MS ? null : { line: last.text, since: last.at }
}

/** What a running mate is doing now, from ttyld's facts. `turn` is its latest turn, if any. */
export function liveness(m: Pick<MateView, 'status_note' | 'busy' | 'last_activity_at'>, turn: TurnView | undefined, now: number): Liveness {
  const live = turn && !turn.ended_at ? turn : undefined
  if (live?.draft?.text.trim()) return { kind: 'doing', activity: activity(m.status_note, live) }
  const tool = openTool(live, m.busy, now)
  if (tool) return { kind: 'tool', ...tool }
  if (!live) return { kind: 'doing', activity: activity(m.status_note) }
  const last = live.entries.at(-1)
  const replied = live.marks?.replied_at
  if (replied != null && !(last && last.at > replied)) return { kind: 'finishing', since: replied }
  const heard = Math.max(live.started_at, live.marks?.first_output_at ?? 0, last?.at ?? 0, last?.ended_at ?? 0, m.last_activity_at ?? 0)
  return now - heard >= QUIET_MS ? { kind: 'model', since: heard } : { kind: 'doing', activity: activity(m.status_note, live) }
}

/** What a step does, in a few words, as the working row shows it: "Reading Bar.tsx", "Running cargo test -p ttyld". */
export function doing(e: Pick<SubagentEntry, 'text' | 'tool_kind'>): string {
  const [name, rest] = splitTool(e.text)
  const kind = kindOf({ kind: 'tool', at: 0, ...e })
  // An ACP agent's own title ("Checking the docs page") already says it.
  if (!rest || kindOf({ kind: 'tool', at: 0, text: e.text }) === 'step') return e.text
  // A lone path reads as its file name; Codex's "a.rs, b.rs" stays as it is.
  const target = (kind === 'read' || kind === 'edit') && !/\s/.test(rest) ? (rest.split(/[\\/]/).filter(Boolean).pop() ?? rest) : rest
  switch (kind) {
    case 'run':
      return t('Running {command}', { command: target })
    case 'read':
      return t('Reading {file}', { file: target })
    case 'edit':
      return t('Editing {file}', { file: target })
    case 'search':
      return t('Searching {query}', { query: target })
    case 'fetch':
      return t('Fetching {page}', { page: target })
    case 'agent':
      return target
    case 'step':
      return e.text
  }
}

/** The word for a tool line on its own (a busy beat has no step to read). */
const ofLine = (line: string): Activity => OF_KIND[kindOf({ kind: 'tool', text: line, at: 0 })] ?? fromWords(line) ?? 'analyzing'

/**
 * The working row's live status (views/Reading.tsx WorkingRow): Rare's
 * AiStatus word, from the newest step's kind, and what that step does, so
 * the row reads "Researching · Reading Bar.tsx". A silent model and a reply
 * already in say so; words being written need no detail.
 */
export function liveRow(m: Pick<MateView, 'status_note' | 'busy' | 'last_activity_at'>, turn: TurnView | undefined, now: number): { state: Activity; detail?: string } {
  const live = turn && !turn.ended_at ? turn : undefined
  const l = liveness(m, turn, now)
  switch (l.kind) {
    case 'tool':
      return { state: ofLine(l.line), detail: doing({ text: l.line, tool_kind: live?.entries.at(-1)?.text === l.line ? live.entries.at(-1)?.tool_kind : undefined }) }
    case 'model':
      return { state: 'thinking', detail: t('Waiting on model') }
    case 'finishing':
      return { state: 'writing', detail: t('Finishing up') }
    case 'doing': {
      const last = live?.entries.at(-1)
      const words = !!live?.draft?.text.trim()
      return words || last?.kind !== 'tool' ? { state: l.activity } : { state: l.activity, detail: doing(last) }
    }
  }
}
