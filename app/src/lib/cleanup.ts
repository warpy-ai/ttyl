// The cleanup line in workspace settings (docs/DESIGN.md, "Workspace
// settings"): what the daily sweep removed, and what it kept for you.

import type { CleanupView, KeptWork } from './types.ts'

/** "Cleaned up 2 hours ago: removed 3 worktrees and 1 branch." */
export function cleanupLine(v: CleanupView, now: number): string {
  if (v.last_run == null) return 'No cleanup yet. ttyl tidies up once a day.'
  const parts: string[] = []
  if (v.removed.length) parts.push(`removed ${count(v.removed.length, 'worktree')}`)
  if (v.deleted_branches.length) parts.push(`deleted ${count(v.deleted_branches.length, 'branch')}`)
  const what = parts.length ? parts.join(' and ') : 'nothing to remove'
  return `Cleaned up ${ago(now - v.last_run)}: ${what}.`
}

function count(n: number, word: string): string {
  if (n === 1) return `1 ${word}`
  return `${n} ${word.endsWith('ch') ? `${word}es` : `${word}s`}`
}

function ago(ms: number): string {
  const m = Math.round(ms / 60_000)
  if (m < 1) return 'just now'
  if (m < 60) return `${m} min ago`
  const h = Math.round(m / 60)
  if (h < 24) return `${h} hour${h === 1 ? '' : 's'} ago`
  const d = Math.round(h / 24)
  return `${d} day${d === 1 ? '' : 's'} ago`
}

/** What was kept for this workspace (worktrees first, as the sweep lists them). */
export function keptIn(v: CleanupView, workspace: number): KeptWork[] {
  return v.kept.filter((k) => (k.workspace ?? 1) === workspace)
}

/** The last two parts of a path: `c_12/api`. */
export function shortPath(p: string): string {
  return p.split('/').filter(Boolean).slice(-2).join('/')
}
