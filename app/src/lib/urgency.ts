// Which status a group of mates wears as one outline (docs/DESIGN.md,
// "Workspaces"): a workspace tab shows its most urgent mate's. `running`
// has no outline: the working mate's tile shimmers (WorkingShimmer).

import type { Status } from './types.ts'

/** The statuses an outline shows, most urgent first. `waiting` and `running` draw none. */
export const URGENCY = ['ask', 'error', 'stalled'] as const satisfies readonly Status[]

export type Urgent = (typeof URGENCY)[number]

/** The most urgent status among `mates`, or null when every one is waiting or running (or there are none). */
export function mostUrgent(mates: Iterable<{ status: Status }>): Urgent | null {
  let best: number = URGENCY.length
  for (const m of mates) {
    const i = (URGENCY as readonly Status[]).indexOf(m.status)
    if (i !== -1 && i < best) best = i
  }
  return URGENCY[best] ?? null
}

/** Whether one of `mates` needs the owner: it is in `ask` or `error`. */
export function needsYou(mates: Iterable<{ status: Status }>): boolean {
  const s = mostUrgent(mates)
  return s === 'ask' || s === 'error'
}

/** Whether `mate` is waiting on the owner for a question or a pending approval. */
export function isMateAsking(
  mate: { id: string; status: Status },
  approvals: Iterable<{ mate_id: string }> = [],
): boolean {
  if (mate.status === 'ask') return true
  for (const a of approvals) if (a.mate_id === mate.id) return true
  return false
}
