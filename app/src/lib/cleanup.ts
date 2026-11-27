// The cleanup line in workspace settings (docs/DESIGN.md, "Workspace
// settings"): what the daily sweep removed, and what it kept for you.

import type { CleanupView, KeptWork } from './types.ts'
import { t, tn } from './i18n/index.ts'

/** "Cleaned up 2 hours ago: removed 3 worktrees and 1 branch." */
export function cleanupLine(v: CleanupView, now: number): string {
  if (v.last_run == null) return t('No cleanup yet. ttyl tidies up once a day.')
  const parts: string[] = []
  if (v.removed.length) parts.push(tn(v.removed.length, 'removed {n} worktree', 'removed {n} worktrees'))
  if (v.deleted_branches.length) parts.push(tn(v.deleted_branches.length, 'deleted {n} branch', 'deleted {n} branches'))
  const what = parts.length ? parts.join(t(' and ')) : t('nothing to remove')
  return t('Cleaned up {when}: {what}.', { when: ago(now - v.last_run), what })
}

function ago(ms: number): string {
  const m = Math.round(ms / 60_000)
  if (m < 1) return t('just now')
  if (m < 60) return t('{n} min ago', { n: m })
  const h = Math.round(m / 60)
  if (h < 24) return tn(h, '{n} hour ago', '{n} hours ago')
  const d = Math.round(h / 24)
  return tn(d, '{n} day ago', '{n} days ago')
}

/** What was kept for this workspace (worktrees first, as the sweep lists them). */
export function keptIn(v: CleanupView, workspace: number): KeptWork[] {
  return v.kept.filter((k) => (k.workspace ?? 1) === workspace)
}

/** The last two parts of a path: `c_12/api`. */
export function shortPath(p: string): string {
  return p.split('/').filter(Boolean).slice(-2).join('/')
}
