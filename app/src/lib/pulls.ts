// Pull requests in the side panel: tab ids, GitHub links, the readiness
// line, unified diffs as rows, and line notes for a mate. Pure functions;
// components/PullTab.tsx draws them.

import type { PullCheckRun, PullDetail } from './types.ts'

/** A pull request tab's id among the side panel's tabs. */
export function pullTabId(repo: string, n: number): string {
  return `pr:${repo}#${n}`
}

/** The repository and number in a pull request tab's id. */
export function parsePullTab(id: string): { repo: string; n: number } | null {
  const m = id.match(/^pr:([\w.-]+\/[\w.-]+)#(\d+)$/)
  return m ? { repo: m[1]!, n: Number(m[2]) } : null
}

/**
 * A pull request or issue on github.com, from its URL. Issues come back
 * too: GitHub numbers both alike, and the tab says when it isn't a pull
 * request.
 */
export function githubRef(url: string): { repo: string; n: number; kind: 'pull' | 'issue' } | null {
  const m = url.match(/^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/(pull|issues)\/(\d+)(?:[/?#].*)?$/)
  return m ? { repo: m[1]!, n: Number(m[3]), kind: m[2] === 'pull' ? 'pull' : 'issue' } : null
}

/** The API path of an issue. */
export function issuePath(repo: string, n: number, action?: 'comment' | 'state'): string {
  return `/v1/github/issues/${repo}/${n}${action ? `/${action}` : ''}`
}

/** What a mate is told when the owner gives it an issue. */
export function issueTask(i: { repo: string; number: number; title: string; body: string; url: string }): string {
  const body = i.body.trim()
  const quoted = body ? `\n\n${body.length > 4000 ? `${body.slice(0, 4000)}…` : body}` : ''
  return `Work on ${i.repo}#${i.number}: ${i.title}${quoted}\n\n${i.url}\nRead the comments on it first. Open a pull request that fixes it and mention ${i.repo}#${i.number} in it.`
}

/** The API path of a pull request. */
export function pullPath(repo: string, n: number, action?: 'comment' | 'review' | 'merge'): string {
  return `/v1/github/pulls/${repo}/${n}${action ? `/${action}` : ''}`
}

export type CheckTone = 'ok' | 'bad' | 'running' | 'neutral'

export function checkTone(c: PullCheckRun): CheckTone {
  if (c.status !== 'completed') return 'running'
  switch (c.conclusion) {
    case 'success':
      return 'ok'
    case 'failure':
    case 'timed_out':
    case 'action_required':
    case 'cancelled':
      return 'bad'
    default:
      return 'neutral'
  }
}

/** One line on the checks: `2 failing · 1 running · 5 passed`. */
export function checksLine(checks: PullCheckRun[]): string {
  if (!checks.length) return 'No checks'
  const count = (t: CheckTone) => checks.filter((c) => checkTone(c) === t).length
  const parts = [
    [count('bad'), 'failing'],
    [count('running'), 'running'],
    [count('ok'), 'passed'],
    [count('neutral'), 'skipped'],
  ] as const
  return parts
    .filter(([n]) => n > 0)
    .map(([n, w]) => `${n} ${w}`)
    .join(' · ')
}

/** Whether it can merge, in a few words, and how it feels. */
export function readiness(pr: PullDetail): { text: string; tone: CheckTone } {
  if (pr.state === 'merged') return { text: 'Merged', tone: 'ok' }
  if (pr.state === 'closed') return { text: 'Closed without merging', tone: 'neutral' }
  if (pr.state === 'draft') return { text: 'Draft: mark it ready on GitHub to merge', tone: 'neutral' }
  const failing = pr.checks.some((c) => checkTone(c) === 'bad')
  const running = pr.checks.some((c) => checkTone(c) === 'running')
  switch (pr.mergeable_state) {
    case 'dirty':
      return { text: `Conflicts with ${pr.base}`, tone: 'bad' }
    case 'behind':
      return { text: `Behind ${pr.base}: update the branch first`, tone: 'neutral' }
    case 'blocked':
      return { text: failing ? 'Blocked: checks are failing' : 'Blocked: needs a review or a required check', tone: 'bad' }
    case 'unstable':
      return { text: 'Can merge, but some checks fail', tone: 'bad' }
    case 'clean':
      return { text: running ? 'Can merge once checks finish' : 'Ready to merge', tone: running ? 'running' : 'ok' }
  }
  if (failing) return { text: 'Some checks fail', tone: 'bad' }
  if (running) return { text: 'Checks are running', tone: 'running' }
  return { text: 'Checking whether it can merge', tone: 'running' }
}

export type DiffRow =
  | { t: 'hunk'; text: string }
  | { t: 'add' | 'del' | 'ctx'; text: string; old?: number; new?: number }
  | { t: 'note'; text: string }

/** A unified diff's hunks as rows with old and new line numbers. */
export function diffRows(patch: string): DiffRow[] {
  const rows: DiffRow[] = []
  let oldN = 0
  let newN = 0
  for (const line of patch.split('\n')) {
    const h = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/)
    if (h) {
      oldN = Number(h[1])
      newN = Number(h[2])
      rows.push({ t: 'hunk', text: line })
    } else if (line.startsWith('\\')) {
      rows.push({ t: 'note', text: line.slice(1).trim() })
    } else if (line.startsWith('+')) {
      rows.push({ t: 'add', text: line.slice(1), new: newN++ })
    } else if (line.startsWith('-')) {
      rows.push({ t: 'del', text: line.slice(1), old: oldN++ })
    } else if (rows.length) {
      rows.push({ t: 'ctx', text: line.startsWith(' ') ? line.slice(1) : line, old: oldN++, new: newN++ })
    }
  }
  return rows
}

/** A note on one line of a file, for the mate. */
export interface LineNote {
  path: string
  /** The new file's line, or the old one's for a removed line. */
  line: number
  side: 'new' | 'old'
  code: string
  text: string
}

/** The message a mate gets for the notes on a pull request. */
export function notesMessage(repo: string, n: number, notes: LineNote[]): string {
  const lines = notes.map((x) => {
    const where = `${x.path}:${x.line}${x.side === 'old' ? ' (removed line)' : ''}`
    const code = x.code.trim() ? `\n  \`${x.code.trim().replace(/`/g, "'")}\`` : ''
    return `- ${where}${code}\n  ${x.text.trim()}`
  })
  return `Review notes on ${repo}#${n}:\n${lines.join('\n')}`
}

/** "3h", "2d": how long ago, short. */
export function ago(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return ''
  const s = Math.max(0, (now - Date.parse(iso)) / 1000)
  if (s < 60) return 'now'
  if (s < 3600) return `${Math.floor(s / 60)}m`
  if (s < 86400) return `${Math.floor(s / 3600)}h`
  return `${Math.floor(s / 86400)}d`
}
