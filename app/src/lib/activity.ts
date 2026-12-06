// What a working mate is doing, as the activity line's states
// (components/MateStatus.tsx). The running turn's newest step decides, so a
// web search reads "Researching" and a file edit "Writing" for Claude, Codex
// and ACP alike. A turn with no steps yet falls back to the mate's note.

import { kindOf, type Kind } from './steps.ts'
import type { Status, TurnView } from './types.ts'

export type Activity = 'thinking' | 'researching' | 'analyzing' | 'writing' | 'stalled'

const OF_KIND: Record<Kind, Activity | null> = {
  run: 'analyzing',
  read: 'researching',
  search: 'researching',
  fetch: 'researching',
  edit: 'writing',
  agent: 'analyzing',
  step: null,
}

const RULES: [Activity, RegExp][] = [
  ['writing', /\b(writ|edit|fix|patch|refactor|implement|add|draft|rewrit|renam|updat|commit|build)/i],
  ['analyzing', /\b(test|analy|review|check|debug|compar|profil|measur|verif|lint|typecheck|run)/i],
  ['researching', /\b(read|search|look|grep|find|fetch|brows|research|scan|explor|open|investigat)/i],
]

function fromWords(text: string | null | undefined): Activity | null {
  if (text) for (const [a, re] of RULES) if (re.test(text)) return a
  return null
}

/** The words being written, else the last step: a tool by its kind, or by its title when the kind is unknown (an ACP agent's own title). */
function fromTurn(turn: TurnView): Activity | null {
  if (turn.draft?.text.trim()) return turn.draft.kind === 'text' ? 'writing' : 'thinking'
  const last = turn.entries.at(-1)
  if (!last) return null
  if (last.kind !== 'tool') return 'thinking'
  return OF_KIND[kindOf(last)] ?? fromWords(last.text)
}

/** `null` when the mate isn't working. `turn` is the running turn, when known. */
export function activity(status: Status, note: string | null | undefined, turn?: TurnView): Activity | null {
  if (status === 'stalled') return 'stalled'
  if (status !== 'running') return null
  return (turn && fromTurn(turn)) ?? fromWords(note) ?? 'thinking'
}
