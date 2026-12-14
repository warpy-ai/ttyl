// The turn rail on a panel's left edge (#685, frame QuietTyping): one dash
// per prompt, the turn in view drawn longer. Hovering grows the dashes like
// the macOS dock and shows a card with the prompt and up to three lines of
// its answer; a click on a dash or the card scrolls that prompt's heading
// into view. The conversation still scrolls as one; the rail is only a
// shortcut. Reference: Vibe src/chat/chrome.rs render_minimap.

import { useEffect, useState } from 'react'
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
}

/** One dash's row, in px: a 2px dash centred in it, so the dashes sit 11px apart. */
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

/** Every prompt of the conversation (yours, another mate's, a route's), newest last, with the start of its answer. */
export function turnRail(messages: MessageView[], max = 40): RailTurn[] {
  const out: RailTurn[] = []
  let open: RailTurn | null = null
  messages.forEach((m, index) => {
    if (m.role === 'user' && !m.search && !m.wrap_up && !m.memory_pass && !(m.artifact && m.from)) {
      open = { id: `m-${m.id}`, index, title: line(m.file ? m.file.name : m.text.replace(/^Your helper [^\n]{1,80} says:\n+/, '')).slice(0, 160), summary: '' }
      out.push(open)
    } else if (open && !open.summary && m.role === 'mate' && m.text.trim()) {
      open.summary = line(m.text).slice(0, 400)
    }
  })
  return out.slice(-max)
}

/** The last prompt whose heading sits above a third of the way down the view, else the newest. */
export function inView(turns: RailTurn[], scroller: HTMLElement): number {
  const top = scroller.getBoundingClientRect().top + scroller.clientHeight * 0.34
  let at = turns.length - 1
  let seen = false
  for (let i = 0; i < turns.length; i++) {
    const el = document.getElementById(turns[i]!.id)
    if (!el) continue
    if (el.getBoundingClientRect().top <= top) (at = i), (seen = true)
    else if (!seen) at = Math.max(0, i - 1)
    else break
  }
  return at
}

export function TurnRail({
  turns,
  scroller,
  onJump,
  running = false,
}: {
  turns: RailTurn[]
  scroller: React.RefObject<HTMLElement | null>
  onJump(turn: RailTurn): void
  /** The mate is working: the newest turn's card says so until its answer starts. */
  running?: boolean
}) {
  const [current, setCurrent] = useState(turns.length - 1)
  const [hover, setHover] = useState<number | null>(null)
  useEffect(() => {
    const el = scroller.current
    if (!el) return
    let frame = 0
    const update = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => setCurrent(inView(turns, el)))
    }
    update()
    el.addEventListener('scroll', update, { passive: true })
    return () => (cancelAnimationFrame(frame), el.removeEventListener('scroll', update))
  }, [turns, scroller])
  if (turns.length < 2) return null
  const on = Math.min(current, turns.length - 1)
  const shown = hover != null ? turns[hover] : undefined
  const card = shown && cardLines(shown, running && hover === turns.length - 1)
  return (
    // The card is inside the rail, so moving onto it keeps it open.
    <nav className="turn-rail" aria-label={t('Turns')} onMouseLeave={() => setHover(null)}>
      {turns.map((x, i) => (
        <button
          key={x.id}
          type="button"
          className={`turn-dash${i === on ? ' on' : ''}${i === hover ? ' hover' : ''}`}
          style={{ ['--dash-w' as string]: `${dashWidth(i, hover, on)}px` }}
          aria-label={x.title}
          aria-current={i === on ? 'true' : undefined}
          onMouseEnter={() => setHover(i)}
          onFocus={() => setHover(i)}
          onBlur={() => setHover(null)}
          onClick={() => onJump(x)}
        />
      ))}
      {shown && card && (
        // Its transparent left padding bridges the rail and the card.
        <div className="turn-card-holder" style={{ top: hover! * ROW - 12 }} onClick={() => onJump(shown)}>
          <div className="turn-card" role="tooltip">
            <div className="turn-card-title">{card.title}</div>
            {card.body && <div className={`turn-card-summary${card.working ? ' working' : ''}`}>{card.body}</div>}
          </div>
        </div>
      )}
    </nav>
  )
}
