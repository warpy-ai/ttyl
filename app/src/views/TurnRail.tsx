// The turn rail on a panel's left edge (#685, frame QuietTyping): it maps the
// whole conversation, with at most eight dashes for the turns that matter,
// spread by where they sit in it, and a thumb that follows the scroll and
// drags like a volume slider (#739); the track and thumb fade in on hover
// (#765). Hovering grows the dashes like the macOS dock and shows a card with
// the prompt and up to three lines of its answer; a click on a dash or the card scrolls that prompt's heading into
// view. The conversation still scrolls as one; the rail is only a shortcut.
// Reference: Vibe src/chat/chrome.rs render_minimap.

import { useEffect, useRef, useState } from 'react'
import { SLACK } from '../lib/follow.ts'
import { t } from '../lib/i18n/index.ts'
import type { MessageView } from '../lib/types.ts'

export interface RailTurn {
  /** The prompt row's element id. */
  id: string
  /** The prompt's index in the conversation, for a row not rendered yet. */
  index: number
  title: string
  /** The start of the answer, flattened; the card shows up to three lines of it. */
  summary: string
  /** How much the turn matters, for picking the rail's highlights: its answer's length, plus a bonus for a handoff, a merge, or your own prompt. */
  weight: number
}

/** The most dashes the rail draws. */
export const MAX_DASHES = 8
/** The rail's height in px: the track the dashes and the thumb sit on. */
export const TRACK = 132
/** The thumb's height in px. */
export const THUMB = 20

/** One dash's row, in px: a 2px dash centred in it. */
export const ROW = 11

/** A dash's width: by its distance from the hovered one (26/20/15, else 11), or 20 for the turn in view. */
export function dashWidth(i: number, hover: number | null, current: number): number {
  if (hover == null) return i === current ? 20 : 11
  return [26, 20, 15][Math.abs(i - hover)] ?? 11
}

/** The card's lines for a turn: its prompt, then its answer, else "Working…" while it runs. */
export function cardLines(turn: RailTurn, running: boolean): { title: string; body: string | null; working: boolean } {
  if (turn.summary) return { title: turn.title, body: turn.summary, working: false }
  return { title: turn.title, body: running ? t('Working…') : null, working: running }
}

const line = (s: string) => s.replace(/\s+/g, ' ').trim()

const MATTERS = /\b(merge[ds]?|handoff|handed|ship|release|deploy)\b/i

/** Every prompt of the conversation (yours, another mate's, a route's), newest last, with the start of its answer. */
export function turnRail(messages: MessageView[]): RailTurn[] {
  const out: RailTurn[] = []
  let open: RailTurn | null = null
  messages.forEach((m, index) => {
    if (m.role === 'user' && !m.search && !m.wrap_up && !m.memory_pass && !(m.artifact && m.from)) {
      const title = line(m.file ? m.file.name : m.text.replace(/^Your helper [^\n]{1,80} says:\n+/, '')).slice(0, 160)
      // Your own prompts and a turn about a handoff or a merge count for more; another mate's route is a handoff itself.
      const weight = (m.from ? 1500 : 500) + (MATTERS.test(title) ? 1500 : 0)
      open = { id: `m-${m.id}`, index, title, summary: '', weight }
      out.push(open)
    } else if (open && m.role === 'mate' && m.text.trim()) {
      if (!open.summary) open.summary = line(m.text).slice(0, 400)
      open.weight += m.text.length
    }
  })
  return out
}

/** The turns the rail draws: all of them up to `max`, else the heaviest of each equal stretch of the conversation (and the newest), so they spread over the whole history. Indexes into `turns`. */
export function highlights(turns: RailTurn[], max = MAX_DASHES): number[] {
  const n = turns.length
  if (n <= max) return turns.map((_, i) => i)
  const picks: number[] = []
  for (let b = 0; b < max; b++) {
    const from = Math.floor((b * n) / max)
    const to = Math.floor(((b + 1) * n) / max)
    let best = to - 1
    if (b < max - 1) for (let i = from; i < to; i++) if (turns[i]!.weight >= turns[best]!.weight) best = i
    picks.push(best)
  }
  return picks
}

/** A turn's place on the track, in px from its top: by where the turn sits in the conversation. */
export function dashTop(index: number, count: number): number {
  return count < 2 ? 0 : Math.round((index / (count - 1)) * (TRACK - ROW))
}

/** The thumb's top, in px, for how far the conversation is scrolled (0 to 1). */
export function thumbTop(fraction: number): number {
  return Math.round(Math.min(1, Math.max(0, fraction)) * (TRACK - THUMB))
}

/** How far down the conversation a pointer at `y` (viewport px) means, given the track's top. */
export function scrubFraction(y: number, trackTop: number): number {
  return Math.min(1, Math.max(0, (y - trackTop - THUMB / 2) / (TRACK - THUMB)))
}

/** The dashes' tops in px: each at its turn's place in the conversation, kept a row apart. */
export function dashTops(picks: number[], count: number): number[] {
  const tops = picks.map((i) => dashTop(i, count))
  for (let k = 1; k < tops.length; k++) tops[k] = Math.max(tops[k]!, tops[k - 1]! + ROW)
  const last = TRACK - ROW
  if (tops.length && tops.at(-1)! > last) {
    tops[tops.length - 1] = last
    for (let k = tops.length - 2; k >= 0; k--) tops[k] = Math.min(tops[k]!, tops[k + 1]! - ROW)
  }
  return tops
}

export function TurnRail({
  turns,
  scroller,
  onJump,
  onScrub,
  running = false,
}: {
  turns: RailTurn[]
  scroller: React.RefObject<HTMLElement | null>
  onJump(turn: RailTurn): void
  /** The thumb was grabbed: the conversation is read back, not followed. */
  onScrub?(): void
  /** The mate is working: the newest turn's card says so until its answer starts. */
  running?: boolean
}) {
  const [fraction, setFraction] = useState(1)
  const [hover, setHover] = useState<number | null>(null)
  const [dragging, setDragging] = useState(false)
  const track = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = scroller.current
    if (!el) return
    let frame = 0
    const update = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        const room = el.scrollHeight - el.clientHeight
        setFraction(room > 0 ? el.scrollTop / room : 1)
      })
    }
    update()
    el.addEventListener('scroll', update, { passive: true })
    return () => (cancelAnimationFrame(frame), el.removeEventListener('scroll', update))
  }, [turns, scroller])
  if (turns.length < 2) return null
  const picks = highlights(turns)
  const tops = dashTops(picks, turns.length)
  // The dash for the turn in view: the last highlight at or above where the thumb is.
  const at = Math.round(fraction * (turns.length - 1))
  const on = Math.max(0, picks.reduce((k, i, j) => (i <= at ? j : k), 0))
  const shown = hover != null ? turns[picks[hover]!] : undefined
  const card = shown && cardLines(shown, running && picks[hover!] === turns.length - 1)

  const scrubTo = (f: number) => {
    const el = scroller.current
    if (!el) return
    el.scrollTop = f * (el.scrollHeight - el.clientHeight)
    setFraction(f)
    if (f < 0.98) onScrub?.()
  }
  // The rail sits over the conversation, so the wheel or trackpad on it scrolls the conversation (#765).
  const wheel = (e: React.WheelEvent) => {
    const el = scroller.current
    if (!el) return
    el.scrollTop += e.deltaMode === 1 ? e.deltaY * 16 : e.deltaMode === 2 ? e.deltaY * el.clientHeight : e.deltaY
    // Only release follow when there is something to scroll back through.
    if (e.deltaY < 0 && el.scrollHeight - el.clientHeight > SLACK) onScrub?.()
  }
  const scrub = (y: number) => scrubTo(scrubFraction(y, track.current?.getBoundingClientRect().top ?? 0))
  return (
    // The card is inside the rail, so moving onto it keeps it open.
    <nav className={`turn-rail${dragging ? ' dragging' : ''}`} aria-label={t('Turns')} onMouseLeave={() => setHover(null)} onWheel={wheel}>
      <div
        ref={track}
        className="turn-track"
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId)
          setDragging(true)
          scrub(e.clientY)
        }}
        onPointerMove={(e) => dragging && scrub(e.clientY)}
        onPointerUp={() => setDragging(false)}
        onPointerCancel={() => setDragging(false)}
      >
        <div
          className="turn-thumb"
          role="slider"
          tabIndex={0}
          aria-label={t('Scroll through the conversation')}
          aria-orientation="vertical"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(fraction * 100)}
          style={{ top: thumbTop(fraction) }}
          onKeyDown={(e) => {
            const step = e.key === 'ArrowUp' || e.key === 'ArrowLeft' ? -0.05 : e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 0.05 : e.key === 'Home' ? -1 : e.key === 'End' ? 1 : 0
            if (!step) return
            e.preventDefault()
            scrubTo(Math.min(1, Math.max(0, Math.abs(step) === 1 ? (step < 0 ? 0 : 1) : fraction + step)))
          }}
        />
      </div>
      {picks.map((turn, k) => {
        const x = turns[turn]!
        return (
          <button
            key={x.id}
            type="button"
            className={`turn-dash${k === on ? ' on' : ''}${k === hover ? ' hover' : ''}`}
            style={{ top: tops[k], ['--dash-w' as string]: `${dashWidth(k, hover, on)}px` }}
            aria-label={x.title}
            aria-current={k === on ? 'true' : undefined}
            onMouseEnter={() => setHover(k)}
            onFocus={() => setHover(k)}
            onBlur={() => setHover(null)}
            onClick={() => onJump(x)}
          />
        )
      })}
      {shown && card && (
        // Its transparent left padding bridges the rail and the card.
        <div className="turn-card-holder" style={{ top: tops[hover!]! - 12 }} onClick={() => onJump(shown)}>
          <div className="turn-card" role="tooltip">
            <div className="turn-card-title">{card.title}</div>
            {card.body && <div className={`turn-card-summary${card.working ? ' working' : ''}`}>{card.body}</div>}
          </div>
        </div>
      )}
    </nav>
  )
}
