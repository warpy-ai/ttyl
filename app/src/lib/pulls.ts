// Pull requests in the side panel: tab ids, GitHub links, the readiness
// line, unified diffs as rows, and line notes for a mate. Pure functions;
// components/PullTab.tsx draws them.

import type { PullCheckRun, PullDetail } from './types.ts'
import { t } from './i18n/index.ts'

/** A pull request tab's id among the side panel's tabs. */
export function pullTabId(repo: string, n: number): string {
  return `pr:${repo}#${n}`
}

/** The repository and number in a pull request tab's id. */
export function parsePullTab(id: string): { repo: string; n: number } | null {
  const m = id.match(/^pr:([\w.-]+\/[\w.-]+)#(\d+)$/)
  return m ? { repo: m[1]!, n: Number(m[2]) } : null
}

// `#12` opens as a pull request tab; when GitHub says it is an issue the
// tab shows the issue, and its glyph follows (components/Subagents.tsx).
const issues = new Set<string>()
const issueListeners = new Set<() => void>()
/** Marks a pull request tab's `owner/repo#N` as an issue. */
export function markIssue(ref: string): void {
  if (issues.has(ref)) return
  issues.add(ref)
  issueListeners.forEach((f) => f())
}
export function isIssue(ref: string): boolean {
  return issues.has(ref)
}
export function onIssueMarked(f: () => void): () => void {
  issueListeners.add(f)
  return () => void issueListeners.delete(f)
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

function validRepo(repo: string): boolean {
  const parts = repo.split('/')
  return parts.length === 2 && parts.every((s) => /^[\w.-]+$/.test(s) && s !== '.' && s !== '..')
}

/** What the "+" menu's picker was given: `12`, `#12`, `owner/name#12` or a
 * github.com link. A bare number is in `fallback`'s repository. */
export function parseRefInput(text: string, fallback: string | null): { repo: string; n: number } | null {
  const v = text.trim()
  const url = githubRef(v)
  if (url) return validRepo(url.repo) && url.n > 0 ? { repo: url.repo, n: url.n } : null
  const full = v.match(/^([\w.-]+\/[\w.-]+)#(\d+)$/)
  if (full) {
    const n = Number(full[2])
    return validRepo(full[1]!) && n > 0 ? { repo: full[1]!, n } : null
  }
  const bare = v.match(/^#?(\d+)$/)
  if (bare && fallback && validRepo(fallback)) {
    const n = Number(bare[1])
    return n > 0 ? { repo: fallback, n } : null
  }
  return null
}

/** The API path of an issue. */
export function issuePath(repo: string, n: number, action?: 'comment' | 'state'): string {
  return `/v1/github/issues/${repo}/${n}${action ? `/${action}` : ''}`
}

/** What a mate is told when the owner gives it an issue. */
export function issueTask(i: { repo: string; number: number; title: string; body: string; url: string }): string {
  const body = i.body.trim()
  const quoted = body ? `\n\n${body.length > 4000 ? `${body.slice(0, 4000)}…` : body}` : ''
  return t('Work on {ref}: {title}{quoted}\n\n{url}\nRead the comments on it first. Open a pull request that fixes it and mention {ref} in it.', {
    ref: `${i.repo}#${i.number}`,
    title: i.title,
    quoted,
    url: i.url,
  })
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
  if (!checks.length) return t('No checks')
  const count = (t: CheckTone) => checks.filter((c) => checkTone(c) === t).length
  const parts = [
    [count('bad'), t('{n} failing', { n: count('bad') })],
    [count('running'), t('{n} running', { n: count('running') })],
    [count('ok'), t('{n} passed', { n: count('ok') })],
    [count('neutral'), t('{n} skipped', { n: count('neutral') })],
  ] as const
  return parts
    .filter(([n]) => n > 0)
    .map(([, w]) => w)
    .join(' · ')
}

/** Whether it can merge, in a few words, and how it feels. */
export function readiness(pr: PullDetail): { text: string; tone: CheckTone } {
  if (pr.state === 'merged') return { text: t('Merged'), tone: 'ok' }
  if (pr.state === 'closed') return { text: t('Closed without merging'), tone: 'neutral' }
  if (pr.state === 'draft') return { text: t('Draft: mark it ready on GitHub to merge'), tone: 'neutral' }
  const failing = pr.checks.some((c) => checkTone(c) === 'bad')
  const running = pr.checks.some((c) => checkTone(c) === 'running')
  switch (pr.mergeable_state) {
    case 'dirty':
      return { text: t('Conflicts with {base}', { base: pr.base }), tone: 'bad' }
    case 'behind':
      return { text: t('Behind {base}: update the branch first', { base: pr.base }), tone: 'neutral' }
    case 'blocked':
      return { text: failing ? t('Blocked: checks are failing') : t('Blocked: needs a review or a required check'), tone: 'bad' }
    case 'unstable':
      return { text: t('Can merge, but some checks fail'), tone: 'bad' }
    case 'clean':
      return { text: running ? t('Can merge once checks finish') : t('Ready to merge'), tone: running ? 'running' : 'ok' }
  }
  if (failing) return { text: t('Some checks fail'), tone: 'bad' }
  if (running) return { text: t('Checks are running'), tone: 'running' }
  return { text: t('Checking whether it can merge'), tone: 'running' }
}

export type DiffRow =
  | { t: 'hunk'; text: string }
  | { t: 'add' | 'del' | 'ctx'; text: string; old?: number; new?: number }
  | { t: 'note'; text: string }

/** A unified diff's hunks as rows with old and new line numbers. File headers before the first hunk are skipped. */
export function diffRows(patch: string): DiffRow[] {
  const rows: DiffRow[] = []
  let oldN = 0
  let newN = 0
  for (const line of patch.replace(/\n$/, '').split('\n')) {
    const h = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/)
    if (h) {
      oldN = Number(h[1])
      newN = Number(h[2])
      rows.push({ t: 'hunk', text: line })
    } else if (!rows.length) {
      continue
    } else if (line.startsWith('\\')) {
      rows.push({ t: 'note', text: line.slice(1).trim() })
    } else if (line.startsWith('+')) {
      rows.push({ t: 'add', text: line.slice(1), new: newN++ })
    } else if (line.startsWith('-')) {
      rows.push({ t: 'del', text: line.slice(1), old: oldN++ })
    } else {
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
    const where = `${x.path}:${x.line}${x.side === 'old' ? ` ${t('(removed line)')}` : ''}`
    const code = x.code.trim() ? `\n  \`${x.code.trim().replace(/`/g, "'")}\`` : ''
    return `- ${where}${code}\n  ${x.text.trim()}`
  })
  return `${t('Review notes on {ref}:', { ref: `${repo}#${n}` })}\n${lines.join('\n')}`
}

/** "3h", "2d": how long ago, short. */
export function ago(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return ''
  const s = Math.max(0, (now - Date.parse(iso)) / 1000)
  if (s < 60) return t('now')
  if (s < 3600) return t('{n}m', { n: Math.floor(s / 60) })
  if (s < 86400) return t('{n}h', { n: Math.floor(s / 3600) })
  return t('{n}d', { n: Math.floor(s / 86400) })
}
