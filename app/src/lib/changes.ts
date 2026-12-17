// Changes this turn (#840): the side panel tab that lists what a turn
// changed in the mate's worktrees, per file, with a revert behind a confirm.

import type { FileChange } from './types.ts'
import { t, tn } from './i18n/index.ts'

const PREFIX = 'changes:'

export function changesTabId(turn: string): string {
  return PREFIX + turn
}

/** The turn in a side panel tab's id. */
export function parseChangesTab(tab: string): string | null {
  return tab.startsWith(PREFIX) && tab.length > PREFIX.length ? tab.slice(PREFIX.length) : null
}

export const changesPath = (mateId: string, turn: string) => `/v1/mates/${encodeURIComponent(mateId)}/turns/${encodeURIComponent(turn)}/changes`
export const revertPath = (mateId: string, turn: string) => `${changesPath(mateId, turn)}/revert`

/** "3 files +40 −12". */
export function totalsLine(files: number, additions: number, deletions: number): string {
  return `${tn(files, '1 file', '{n} files')} +${additions} −${deletions}`
}

/** A file's key in the list: its folder and path. */
export const fileKey = (f: Pick<FileChange, 'root' | 'path'>) => `${f.root}\0${f.path}`

/** What the confirm says before a file is put back. */
export function revertWords(f: Pick<FileChange, 'path' | 'status'>): string {
  return f.status === 'added'
    ? t('Delete {path}? The turn made it.', { path: f.path })
    : t('Put {path} back as it was before this turn?', { path: f.path })
}
