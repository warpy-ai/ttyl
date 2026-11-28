// What a mate did during a turn (docs/DESIGN.md, "Live turns"): each tool it
// ran as one quiet line, the text it wrote between them, its thinking in
// italics, and, while the turn runs, the words it is writing right now. The
// live view shows the latest steps and folds the earlier ones; a finished
// turn unfolds from its reply's "Worked for" line.
//
// Everything here comes from the session and is untrusted: tools and
// thinking are plain text, the mate's own words go through Reply like any
// reply.

import { useState } from 'react'
import { Reply } from './Reply.tsx'
import type { Refs } from '../lib/refs.ts'
import type { SubagentEntry, TurnView } from '../lib/types.ts'
import { t } from '../lib/i18n/index.ts'

/** Steps a live turn shows before folding the earlier ones. */
export const LIVE_STEPS = 6

/** The tool's name and the rest of its line, for a two-tone row. */
export function splitTool(text: string): [string, string] {
  const i = text.indexOf(' ')
  return i < 0 ? [text, ''] : [text.slice(0, i), text.slice(i + 1)]
}

function Step({ e, refs }: { e: SubagentEntry; refs?: Refs }) {
  if (e.kind === 'tool') {
    const [name, rest] = splitTool(e.text)
    return (
      <div className="turn-step tool" title={e.text}>
        <span className="turn-glyph" aria-hidden />
        <span className="mono">
          <span className="turn-tool">{name}</span> {rest}
        </span>
      </div>
    )
  }
  if (e.kind === 'error') return <div className="turn-step error">{e.text}</div>
  if (e.kind === 'thinking') return <ThinkingStep text={e.text} />
  return (
    <div className="turn-step text">
      <Reply text={e.text} fresh={false} refs={refs} />
    </div>
  )
}

function ThinkingStep({ text, live }: { text: string; live?: boolean }) {
  const [open, setOpen] = useState(false)
  return (
    <button
      type="button"
      className={`turn-step thinking${open ? ' open' : ''}${live ? ' live' : ''}`}
      onClick={() => setOpen(!open)}
      title={open ? t('Show less') : t('Show all of it')}
    >
      {text}
    </button>
  )
}

export function TurnSteps({ turn, live, refs }: { turn: TurnView; live?: boolean; refs?: Refs }) {
  const [all, setAll] = useState(!live)
  const steps = turn.entries
  const hidden = all ? 0 : Math.max(0, steps.length - LIVE_STEPS)
  const draft = live && turn.draft?.text.trim() ? turn.draft : null
  if (!steps.length && !draft) return null
  return (
    <div className={`turn-steps${live ? ' live' : ''}`}>
      {hidden > 0 && (
        <button type="button" className="turn-more" onClick={() => setAll(true)}>
          {hidden === 1 ? t('1 earlier step') : t('{n} earlier steps', { n: hidden })}
        </button>
      )}
      {steps.slice(hidden).map((e, i) => (
        <Step key={`${e.at}-${hidden + i}`} e={e} refs={refs} />
      ))}
      {draft &&
        (draft.kind === 'thinking' ? (
          <ThinkingStep text={draft.text} live />
        ) : (
          <div className="turn-step text draft">
            <Reply text={draft.text} fresh={false} refs={refs} />
          </div>
        ))}
    </div>
  )
}
