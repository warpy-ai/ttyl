// A panel's conversation as a reading column (the quiet E1 layout): the
// owner's prompt is the heading of its turn, everything the turn did folds
// to one muted steps row, a finished reply ends in a row of words (Copy,
// Retry), a running turn ends in a working row, and a rail of dashes on the
// panel's left edge jumps between prompts. Works the same for Claude, Codex
// and ACP mates: it reads ttyld's turns and messages, never agent specifics.

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { TurnSteps } from '../components/TurnSteps.tsx'
import { ChangesChip } from '../components/ChangesChip.tsx'
import { duration } from '../components/Subagents.tsx'
import { AiStatus } from '../components/rare/ai-status.tsx'
import { liveRow } from '../lib/activity.ts'
import { panelStatus, since } from '../lib/panel-status.ts'
import { kindOf, title } from '../lib/steps.ts'
import { t, tn } from '../lib/i18n/index.ts'
import type { Refs } from '../lib/refs.ts'
import type { BusyView, MateView, MessageView, Rating, TurnView } from '../lib/types.ts'
import './reading.css'

/**
 * The turn's prompt as a heading. A long one clamps to three lines and a
 * click opens it; a click on a link or one that ends a selection leaves it be.
 */
export function Prompt({ children, heading = false }: { children: ReactNode; heading?: boolean }) {
  const ref = useRef<HTMLHeadingElement & HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  const [long, setLong] = useState(false)
  useLayoutEffect(() => {
    const el = ref.current
    if (el && !open) setLong(el.scrollHeight > el.clientHeight + 1)
  })
  const toggle = (e: React.MouseEvent) => {
    // A link inside (a helper's report) opens itself; a selection is being read.
    if ((e.target as Element).closest('a') || document.getSelection()?.toString()) return
    if (long || open) setOpen(!open)
  }
  const Tag = heading ? 'h3' : 'div'
  return (
    <Tag
      ref={ref}
      className={`prompt${heading ? '' : ' from'}${open ? ' open' : ''}${long ? ' long' : ''}`}
      title={long && !open ? t('Show all of it') : undefined}
      onClick={toggle}
    >
      {children}
    </Tag>
  )
}

/** A turn's tool steps: what the steps row counts. */
const toolSteps = (turn: TurnView) => turn.entries.filter((e) => e.kind === 'tool' || e.kind === 'error')

/** How many distinct files a turn's edit steps touched. */
export function editedFiles(turn: TurnView): number {
  const files = new Set(turn.entries.filter((e) => e.kind === 'tool' && kindOf(e) === 'edit').map((e) => (e.input ?? e.text).split(/\s/).find((w) => w.includes('/') || w.includes('.')) ?? e.text))
  return files.size
}

/**
 * Everything a turn did (commands, searches, reads, edits, how long it
 * took) as one muted row: "4 steps · rg merge_method app/src". A click
 * opens today's steps in place.
 */
export function StepsRow({
  turn,
  live,
  busy,
  worked,
  refs,
  onCopy,
}: {
  turn: TurnView
  live?: boolean
  busy?: BusyView
  /** Seconds the turn took, for a finished reply. */
  worked?: number | null
  refs?: Refs
  onCopy?: (text: string) => Promise<void>
}) {
  const [open, setOpen] = useState(false)
  // A turn that only thought or wrote counts those, so it still opens.
  const tools = toolSteps(turn)
  const steps = tools.length ? tools : turn.entries
  if (!steps.length) return null
  const last = steps.filter((e) => e.kind !== 'error').at(-1)
  const failed = steps.some((e) => e.kind === 'error' || e.status === 'failed' || !!e.exit_code)
  const spent = worked != null ? t('Worked for {time}', { time: duration(worked * 1000) }) : undefined
  return (
    <div className="steps">
      <button type="button" className={`steps-row${open ? ' open' : ''}${failed ? ' failed' : ''}`} aria-expanded={open} title={spent} onClick={() => setOpen(!open)}>
        <svg className="chev" aria-hidden width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <path d="m9 6 6 6-6 6" />
        </svg>
        <span className="steps-n">{tn(steps.length, '1 step ·', '{n} steps ·')}</span>
        {last && <span className="steps-last mono">{title(last)}</span>}
        {spent && <span className="steps-worked">· {spent}</span>}
      </button>
      {open && (
        <div className="steps-open">
          {worked != null && <AiStatus state="done" elapsed={worked} className="mate-status" />}
          <TurnSteps turn={turn} live={live} busy={busy} refs={refs} onCopy={onCopy} />
        </div>
      )}
      {!live && <ChangesChip turn={turn.turn} />}
    </div>
  )
}

/**
 * Under a finished reply: Copy and Retry as words, the files its turn
 * edited, and More on hover for the rest (rating, reading aloud).
 */
export function ReplyActions({
  m,
  files,
  worked,
  speaking,
  onSpeak,
  onRate,
  onRetry,
}: {
  m: MessageView
  files: number
  worked?: number | null
  speaking: boolean
  onSpeak(): void
  /** Rejects when the rating didn't take: it goes back. */
  onRate?(rating: Rating | null): void | Promise<unknown>
  onRetry?(): void
}) {
  const [copied, setCopied] = useState(false)
  const [more, setMore] = useState(false)
  const [rating, setRating] = useState<Rating | null>(m.rating ?? null)
  useEffect(() => setRating(m.rating ?? null), [m.rating])
  useEffect(() => {
    if (!copied) return
    const id = setTimeout(() => setCopied(false), 1500)
    return () => clearTimeout(id)
  }, [copied])
  const rate = (r: Rating) => {
    const before = rating
    const next = rating === r ? null : r
    setRating(next)
    void Promise.resolve(onRate?.(next)).catch(() => setRating(before))
  }
  return (
    <div className={`reply-actions${more ? ' more-open' : ''}`} title={worked != null ? t('Worked for {time}', { time: duration(worked * 1000) }) : undefined}>
      <button type="button" onClick={() => void navigator.clipboard?.writeText(m.text).then(() => setCopied(true), () => {})}>
        {copied ? t('Copied') : t('Copy')}
      </button>
      {onRetry && (
        <button type="button" onClick={onRetry}>
          {t('Retry')}
        </button>
      )}
      {files > 0 && <span className="reply-files">{tn(files, '1 file', '{n} files')}</span>}
      <button type="button" className="reply-more" aria-expanded={more} onClick={() => setMore(!more)}>
        {t('More')}
      </button>
      {more && (
        <>
          {onRate && (
            <>
              <button type="button" aria-pressed={rating === 'up'} onClick={() => rate('up')}>
                {t('Good response')}
              </button>
              <button type="button" aria-pressed={rating === 'down'} onClick={() => rate('down')}>
                {t('Bad response')}
              </button>
            </>
          )}
          <button type="button" aria-pressed={speaking} onClick={onSpeak}>
            {speaking ? t('Stop reading') : t('Read aloud')}
          </button>
        </>
      )}
    </div>
  )
}

/** Ticks once a second while `on`. */
function useNow(on: boolean): number {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    setNow(Date.now())
    if (!on) return
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [on])
  return now
}

/** The header's status while the mate works: "Working · 1m". */
export function WorkingStatus({ mate }: { mate: MateView }) {
  const now = useNow(true)
  return (
    <span className="panel-status working" role="status" title={mate.status_note ?? undefined}>
      {t('Working · {time}', { time: since(now - mate.status_since) })}
    </span>
  )
}

/**
 * The end of a running turn: Rare's animated AI status, its word from the
 * newest step's kind and what that step does inline ("Researching ·
 * Reading Bar.tsx · 1m 05s"), then Stop. Only while the mate runs.
 */
export function WorkingRow({ mate, turn, onStop }: { mate: MateView; turn?: TurnView; onStop(): void }) {
  const on = mate.status === 'running'
  const now = useNow(on)
  if (!on) return null
  // Asleep with a message that waits for room to wake: ttyld's note says why.
  if (mate.asleep && mate.status_note) return <div className="msg working-row" role="status">{mate.status_note}</div>
  const s = panelStatus(mate, undefined, turn, now)
  const doing = s.tone === 'working' ? [s.text, s.time, s.detail].filter(Boolean).join(' · ') : s.text
  const row = liveRow(mate, turn, now)
  return (
    <div className="msg working-row" role="status" title={doing}>
      <AiStatus state={row.state} detail={row.detail} elapsed={Math.max(0, Math.floor((now - mate.status_since) / 1000))} role={undefined} className="mate-status live-status" />
      <button type="button" className="working-stop" onClick={onStop}>
        {t('Stop')} <span className="dim">· esc</span>
      </button>
    </div>
  )
}
