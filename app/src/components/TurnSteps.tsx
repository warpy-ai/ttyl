// What a mate did during a turn (docs/DESIGN.md, "Live turns"): the text it
// wrote between tools stays in the open, and each run of tool calls between
// them folds into one group with a summary ("Ran 6 commands ›") that opens
// to one titled row per step. While the turn runs, its last group words the
// summary as still going and shows the latest step under it, and the words
// it is writing right now stream at the end. A finished turn unfolds from
// its reply's "Worked for" line.
//
// Everything here comes from the session and is untrusted: tools and
// thinking are plain text, the mate's own words go through Reply like any
// reply.

import { useState } from 'react'
import { Reply } from './Reply.tsx'
import type { Refs } from '../lib/refs.ts'
import type { SubagentEntry, TurnView } from '../lib/types.ts'
import { segments, summary, title } from '../lib/steps.ts'
import { t } from '../lib/i18n/index.ts'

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

function Row({ e }: { e: SubagentEntry }) {
  if (e.kind === 'thinking') return <ThinkingStep text={e.text} />
  return (
    <div className={`turn-row${e.kind === 'error' ? ' error' : ''}`} title={e.text}>
      {title(e)}
    </div>
  )
}

/** A run of steps, folded to its summary. `current` while the turn is still in it. */
function Group({ steps, current }: { steps: SubagentEntry[]; current: boolean }) {
  const [open, setOpen] = useState(false)
  const failed = steps.some((e) => e.kind === 'error')
  const latest = current && !open ? steps.filter((e) => e.kind !== 'thinking').at(-1) : undefined
  return (
    <div className="turn-group">
      <button
        type="button"
        className={`turn-group-toggle${open ? ' open' : ''}${failed ? ' failed' : ''}`}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        {summary(steps, current)}
        <svg className="chev" width="8" height="8" viewBox="0 0 8 8" aria-hidden>
          <path d="M2.5 1.5 5.5 4l-3 2.5" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      {latest && (
        <div className={`turn-group-latest${latest.kind === 'error' ? ' error' : ''}`} title={latest.text}>
          {title(latest)}
        </div>
      )}
      {open && (
        <div className="turn-group-rows">
          {steps.map((e, i) => (
            <Row key={`${e.at}-${i}`} e={e} />
          ))}
        </div>
      )}
    </div>
  )
}

export function TurnSteps({ turn, live, refs }: { turn: TurnView; live?: boolean; refs?: Refs }) {
  const segs = segments(turn.entries)
  const draft = live && turn.draft?.text.trim() ? turn.draft : null
  if (!segs.length && !draft) return null
  // The last group is still going until the mate starts writing again.
  const going = live && draft?.kind !== 'text' ? segs.length - 1 : -1
  return (
    <div className={`turn-steps${live ? ' live' : ''}`}>
      {segs.map((s, i) =>
        s.kind === 'text' ? (
          <div key={`${s.entry.at}-${i}`} className="turn-step text">
            <Reply text={s.entry.text} fresh={false} refs={refs} />
          </div>
        ) : (
          <Group key={s.key} steps={s.steps} current={i === going} />
        ),
      )}
      {draft &&
        (draft.kind === 'thinking' ? (
          <ThinkingStep text={draft.text} live />
        ) : (
          <div className="turn-step text draft">
            <Reply text={draft.text} fresh={false} live refs={refs} />
          </div>
        ))}
    </div>
  )
}
