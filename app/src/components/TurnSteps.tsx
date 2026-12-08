// What a mate did during a turn (docs/DESIGN.md, "Live turns"): the text it
// wrote between tools stays in the open, and each run of tool calls between
// them folds into one group with a summary ("Ran 6 commands ›") that opens
// to one titled row per step. While the turn runs, its last group words the
// summary as still going and shows the latest step under it, with a timer
// while that step is the tool in flight, and what it is thinking right now
// shows at the end; the words it is writing stream as the reply itself
// (views/Box.tsx LiveTurn). A finished turn unfolds from its reply's "Worked
// for" line, led by where its time went.
//
// Everything here comes from the session and is untrusted: tools and
// thinking are plain text, the mate's own words go through Reply like any
// reply.

import { useEffect, useState, type ReactNode } from 'react'
import { Reply } from './Reply.tsx'
import { duration } from './Subagents.tsx'
import { openTool } from '../lib/activity.ts'
import type { Refs } from '../lib/refs.ts'
import type { BusyView, SubagentEntry, TurnView } from '../lib/types.ts'
import { segments, summary, title } from '../lib/steps.ts'
import { t } from '../lib/i18n/index.ts'
import { StepRow } from './StepRow.tsx'

/**
 * Where a finished turn's time went, from ttyld's marks: "waited 2s · first
 * output in 14s · answered in 6s · finished 6m 06s later". Null without them.
 */
export function timings(turn: TurnView): string | null {
  const m = turn.marks ?? {}
  const span = (from: number | null | undefined, to: number | null | undefined, least = 0) => (from != null && to != null && to - from >= least ? duration(to - from) : null)
  const parts = [
    [span(m.sent_at, turn.started_at), (time: string) => t('waited {time}', { time })],
    [span(turn.started_at, m.first_output_at), (time: string) => t('first output in {time}', { time })],
    [span(m.first_output_at ?? turn.started_at, m.replied_at), (time: string) => t('answered in {time}', { time })],
    // A turn that ended right on its reply has nothing to add.
    [span(m.replied_at, turn.ended_at, 1000), (time: string) => t('finished {time} later', { time })],
  ] as const
  const line = parts.flatMap(([time, say]) => (time ? [say(time)] : [])).join(' · ')
  return line ? line.charAt(0).toUpperCase() + line.slice(1) : null
}

/** Whether a tool step's line is the one `busy.tool` names, which its worker cuts to 200 characters. */
const names = (tool: string, line: string) => tool === line || (tool.endsWith('…') && line.startsWith(tool.slice(0, -1)))

/** How long the tool in flight has run, ticking, so a long one is visibly alive; nothing once the turn's latest step isn't that tool. */
function InFlight({ turn, busy }: { turn: TurnView; busy?: BusyView }) {
  const [now, setNow] = useState(Date.now)
  const last = turn.entries.at(-1)
  const open = last?.kind === 'tool' && (!busy || names(busy.tool, last.text)) ? openTool(turn, busy, now) : null
  const ticking = open != null
  useEffect(() => {
    if (!ticking) return
    setNow(Date.now())
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [ticking])
  return open ? <span className="turn-step-time"> · {duration(now - open.since)}</span> : null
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

function Row({ e, live, onCopy }: { e: SubagentEntry; live?: boolean; onCopy?: (text: string) => Promise<void> }) {
  if (e.kind === 'thinking') return <ThinkingStep text={e.text} />
  return <StepRow e={e} live={live} onCopy={onCopy} />
}

const isFailed = (e: SubagentEntry) => e.kind === 'error' || e.status === 'failed' || !!e.exit_code

/** A run of steps, folded to its summary. `current` while the turn is still in it; `timer` follows its latest step while that is the turn's newest. */
function Group({
  steps,
  current,
  live,
  timer,
  onCopy,
}: {
  steps: SubagentEntry[]
  current: boolean
  live?: boolean
  timer?: ReactNode
  onCopy?: (text: string) => Promise<void>
}) {
  const [open, setOpen] = useState(false)
  const failed = steps.some(isFailed)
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
        <div className={`turn-group-latest${isFailed(latest) ? ' error' : ''}`} title={latest.text}>
          <span className="turn-step-title">{title(latest)}</span>
          {latest === steps.at(-1) && timer}
        </div>
      )}
      {open && (
        <div className="turn-group-rows">
          {steps.map((e, i) => (
            <Row key={`${e.at}-${i}`} e={e} live={live} onCopy={onCopy} />
          ))}
        </div>
      )}
    </div>
  )
}

/** `busy` is the tool call ttyld says the mate runs (`MateView.busy`), for the live turn's timer. */
export function TurnSteps({
  turn,
  live,
  busy,
  refs,
  onCopy,
}: {
  turn: TurnView
  live?: boolean
  busy?: BusyView
  refs?: Refs
  onCopy?: (text: string) => Promise<void>
}) {
  const segs = segments(turn.entries)
  const draft = live && turn.draft?.text.trim() ? turn.draft : null
  if (!segs.length && draft?.kind !== 'thinking') return null
  // The last group is still going until the mate starts writing again.
  const going = live && draft?.kind !== 'text' ? segs.length - 1 : -1
  const spent = live ? null : timings(turn)
  return (
    <div className={`turn-steps${live ? ' live' : ''}`}>
      {spent && <div className="turn-timings">{spent}</div>}
      {segs.map((s, i) =>
        s.kind === 'text' ? (
          <div key={`${s.entry.at}-${i}`} className="turn-step text">
            <Reply text={s.entry.text} fresh={false} refs={refs} />
          </div>
        ) : (
          <Group
            key={s.key}
            steps={s.steps}
            current={i === going}
            live={live}
            timer={i === going && <InFlight turn={turn} busy={busy} />}
            onCopy={onCopy}
          />
        ),
      )}
      {draft?.kind === 'thinking' && <ThinkingStep text={draft.text} live />}
    </div>
  )
}
