// The consolidation pass in a lead's box (docs/PROJECTS-PHASE-3.md, 3.6):
// the pass rides on ttyld's prompt message, which comes again each time
// the pass changes. Pure functions.

import type { MemoryChange, MemoryPassView, MessageView } from './types.ts'

/** The pass waiting for your answer in this box: the newest one proposed. */
export function openPass(messages: readonly MessageView[]): MemoryPassView | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const p = messages[i]!.memory_pass
    if (p?.state === 'proposed') return p
  }
  return null
}

/** How many subject files a pass adds, rewrites and drops. */
export function passCounts(p: MemoryPassView): Record<MemoryChange['kind'], number> {
  const n = { added: 0, changed: 0, dropped: 0 }
  for (const c of p.changes ?? []) n[c.kind]++
  return n
}
