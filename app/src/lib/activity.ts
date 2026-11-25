// Maps a mate's status and note onto the activity line's states
// (components/MateStatus.tsx), so "running · reading auth.ts" shows the
// research icon and "running · editing the parser" shows the pen.

import type { Status } from './types.ts'

export type Activity = 'thinking' | 'researching' | 'analyzing' | 'writing' | 'stalled' | 'error'

const RULES: [Activity, RegExp][] = [
  ['writing', /\b(writ|edit|fix|patch|refactor|implement|add|draft|rewrit|renam|updat|commit|build)/i],
  ['analyzing', /\b(test|analy|review|check|debug|compar|profil|measur|verif|lint|typecheck|run)/i],
  ['researching', /\b(read|search|look|grep|find|fetch|brows|research|scan|explor|open|investigat)/i],
]

/** `null` when the mate isn't doing anything worth a live line. */
export function activity(status: Status, note: string | null | undefined): Activity | null {
  if (status === 'error') return 'error'
  if (status === 'stalled') return 'stalled'
  if (status !== 'running') return null
  if (note) for (const [a, re] of RULES) if (re.test(note)) return a
  return 'thinking'
}
