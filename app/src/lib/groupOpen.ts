// Which sidebar groups are open (#754), remembered per workspace. Settled
// starts collapsed; Needs you, Working and Later start open.

import type { Attention } from './types.ts'

export type GroupOpen = Partial<Record<Attention, boolean>>

const key = (workspace: number) => `ttyl.sidebar.groups.${workspace}`

export const isOpen = (open: GroupOpen, id: Attention): boolean => open[id] ?? id !== 'settled'

export function loadGroupOpen(workspace: number): GroupOpen {
  try {
    const v = JSON.parse(localStorage.getItem(key(workspace)) ?? '{}')
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {}
  } catch {
    return {}
  }
}

export function saveGroupOpen(workspace: number, open: GroupOpen): void {
  try {
    localStorage.setItem(key(workspace), JSON.stringify(open))
  } catch {}
}
