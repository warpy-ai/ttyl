// What a mate worked on, for the side panel's Details tab (#610): the issues
// and pull requests its steps touched, its background tasks, and which new
// thing should pull the panel to a tab. Pure functions over turns.

import type { ArtifactView, PrLink, SubagentDetail, TurnView } from './types.ts'
import { githubRef } from './pulls.ts'
import { t } from './i18n/index.ts'

/** The Details tab's id among the side panel's tabs. */
export const DETAILS_TAB = 'details'

/** How many rows a Details group shows before its "Show all N" (#800). */
export const GROUP_CAP = 3

/** The first `cap` of `items`, or every one once the owner asked for all. */
export function capped<T>(items: T[], all: boolean, cap = GROUP_CAP): T[] {
  return all ? items : items.slice(0, cap)
}

const two = (n: number) => String(n).padStart(2, '0')

/** A row's time, short: the clock today, "yesterday", else the day. */
export function when(ms: number, now = Date.now()): string {
  const d = new Date(ms)
  const day = new Date(now)
  if (d.toDateString() === day.toDateString()) return `${two(d.getHours())}:${two(d.getMinutes())}`
  day.setDate(day.getDate() - 1)
  if (d.toDateString() === day.toDateString()) return t('yesterday')
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

export interface WorkedRef {
  repo: string
  n: number
  kind: 'pull' | 'issue'
  url: string
  /** Known from the mate's own links, else absent until GitHub answers. */
  title?: string
  state?: PrLink['state']
}

const MAX_REFS = 10
const URL_RE = /https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/(?:pull|issues)\/\d+/g

/** Issues and pull requests the mate linked or its steps named, oldest first, each once. The Details tab reverses them. */
export function workedOn(turns: TurnView[], prs: PrLink[] = []): WorkedRef[] {
  const seen = new Map<string, WorkedRef>()
  const add = (r: WorkedRef) => {
    const key = `${r.repo}#${r.n}`
    const old = seen.get(key)
    seen.set(key, { ...old, ...r, title: r.title ?? old?.title, state: r.state ?? old?.state })
  }
  for (const turn of turns) {
    for (const e of turn.entries) {
      if (e.kind !== 'tool') continue
      // Its own command and words, not what a command printed: `gh pr list` names everyone's.
      for (const url of `${e.input ?? ''}\n${e.text}`.match(URL_RE) ?? []) {
        const g = githubRef(url)
        if (g) add({ ...g, url })
      }
    }
  }
  for (const p of prs) add({ repo: p.repo, n: p.number, kind: 'pull', url: p.url, title: p.title, state: p.state })
  // The newest few: each pull request row reads GitHub once.
  return [...seen.values()].slice(-MAX_REFS)
}

export interface BackgroundTask {
  id: string
  /** `Monitor`, a background command, or a subagent. */
  kind: 'monitor' | 'command' | 'subagent'
  label: string
  state: 'running' | 'done' | 'failed'
  at: number
}

const MONITOR = /^Monitor\b/
// ttyld hands the app only a command's text, not its `run_in_background` flag.
const BG_CMD = /(?:^|\s)nohup\s|\s&\s*$/

/** Running background commands, Monitors and background subagents, newest last. */
export function backgroundTasks(turns: TurnView[], agents: SubagentDetail[]): BackgroundTask[] {
  const out: BackgroundTask[] = []
  for (const turn of turns) {
    for (const e of turn.entries) {
      if (e.kind !== 'tool') continue
      const cmd = e.input ?? e.text
      const monitor = MONITOR.test(e.text)
      if (!monitor && !BG_CMD.test(cmd)) continue
      out.push({
        id: e.id ?? `${turn.turn}:${e.at}`,
        kind: monitor ? 'monitor' : 'command',
        label: e.text.replace(/^Bash\s+/, ''),
        state: e.status === 'failed' ? 'failed' : e.status === 'running' ? 'running' : 'done',
        at: e.at,
      })
    }
  }
  for (const a of agents) {
    if (!a.background) continue
    out.push({ id: a.id, kind: 'subagent', label: a.name || a.description, state: a.status === 'running' ? 'running' : a.status === 'completed' ? 'done' : 'failed', at: a.started_at })
  }
  return out.sort((a, b) => a.at - b.at)
}

/** What a mate has done so far, as ids that only ever grow, so a change is something new. */
export interface Seen {
  artifacts: Map<string, number>
  refs: Set<string>
  tasks: Set<string>
  sim: boolean
}

export function snapshot(artifacts: Map<string, ArtifactView>, refs: WorkedRef[], tasks: BackgroundTask[], sim: boolean): Seen {
  return {
    artifacts: new Map([...artifacts.values()].map((a) => [a.id, a.updated_at])),
    refs: new Set(refs.map((r) => `${r.repo}#${r.n}`)),
    tasks: new Set(tasks.map((t) => t.id)),
    sim,
  }
}

/**
 * The tab to open or focus for the newest thing that appeared between two
 * snapshots, else null. An artifact new or updated wins, then a pull request
 * or issue, a background task, a booted simulator.
 */
export function newTab(prev: Seen, next: Seen, pick: { artifact(id: string): string; ref(ref: string): string; task: string; sim: string }): string | null {
  for (const [id, at] of next.artifacts) if ((prev.artifacts.get(id) ?? -1) < at) return pick.artifact(id)
  for (const r of next.refs) if (!prev.refs.has(r)) return pick.ref(r)
  for (const t of next.tasks) if (!prev.tasks.has(t)) return pick.task
  if (next.sim && !prev.sim) return pick.sim
  return null
}

/** How long after a key the owner still counts as typing. */
export const TYPING_MS = 3000

/** Whether the owner is typing: a key went down a moment ago, or the focused
 * field holds text (a half-written message). A field that merely has focus
 * doesn't count: the bar keeps it all day. */
export function typing(el: Element | null, lastKey = 0, now = Date.now()): boolean {
  if (now - lastKey < TYPING_MS) return true
  if (!el) return false
  const tag = el.tagName
  if (tag === 'TEXTAREA' || tag === 'INPUT') return ((el as HTMLInputElement).value ?? '') !== ''
  return (el as HTMLElement).isContentEditable === true && (el.textContent ?? '') !== ''
}
