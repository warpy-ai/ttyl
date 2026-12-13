// The turn rail on a panel's left edge: one dash per prompt, the turn in
// view drawn longer. Hovering a dash shows the prompt and the first line of
// its answer; a click scrolls that prompt's heading into view. The
// conversation still scrolls as one; the rail is only a shortcut.

import { useEffect, useState } from 'react'
import { t } from '../lib/i18n/index.ts'
import type { MessageView } from '../lib/types.ts'

export interface RailTurn {
  /** The prompt row's element id. */
  id: string
  /** The prompt's index in the conversation, for a row not rendered yet. */
  index: number
  title: string
  summary: string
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
      open.summary = line(m.text.split('\n').find((l) => l.trim()) ?? '').slice(0, 160)
    }
  })
  return out.slice(-max)
}

/** The last prompt whose heading sits above a third of the way down the view, else the newest. */
function inView(turns: RailTurn[], scroller: HTMLElement): number {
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

export function TurnRail({ turns, scroller, onJump }: { turns: RailTurn[]; scroller: React.RefObject<HTMLElement | null>; onJump(turn: RailTurn): void }) {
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
  const shown = hover != null ? turns[hover] : undefined
  return (
    <nav className="turn-rail" aria-label={t('Turns')} onMouseLeave={() => setHover(null)}>
      {turns.map((x, i) => (
        <button
          key={x.id}
          type="button"
          className={`turn-dash${i === Math.min(current, turns.length - 1) ? ' on' : ''}`}
          aria-label={x.title}
          aria-current={i === current ? 'true' : undefined}
          onMouseEnter={() => setHover(i)}
          onFocus={() => setHover(i)}
          onBlur={() => setHover(null)}
          onClick={() => onJump(x)}
        />
      ))}
      {shown && (
        <div className="turn-card" role="tooltip" style={{ top: hover! * 11 }}>
          <div className="turn-card-title">{shown.title}</div>
          {shown.summary && <div className="turn-card-summary">{shown.summary}</div>}
        </div>
      )}
    </nav>
  )
}
