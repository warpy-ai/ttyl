// A box's conversation sticks to its newest line while you're at the bottom
// and lets go the moment you scroll up (#409). New messages, a status, tool
// steps or a reply growing don't pull you back down: only reaching the
// bottom again, or sending a message (`follow()`), does.

/** How close (px) to the bottom still counts as at the bottom. */
export const SLACK = 24

const UP_KEYS = new Set(['ArrowUp', 'PageUp', 'Home'])

export type Follow = {
  /** Whether the box is stuck to the bottom. */
  readonly on: boolean
  /** Stick to the bottom again and go there, as sending a message does. */
  follow(): void
  /** Let go without scrolling, as jumping to an older message does. */
  release(): void
  /** The content changed size: keep to the bottom if stuck there. */
  resized(): void
  dispose(): void
}

/** Follows `el`'s bottom while `content` (its one inner wrapper) grows; `onChange` hears it stick and let go. */
export function followBottom(el: HTMLElement, content: HTMLElement | null, onChange?: (on: boolean) => void): Follow {
  let on = true
  const distance = () => el.scrollHeight - el.scrollTop - el.clientHeight
  let lastTop = el.scrollTop
  let lastDist = distance()
  const set = (next: boolean) => {
    if (next === on) return
    on = next
    onChange?.(on)
  }
  // Browser scroll anchoring stays off for good: it would fight the jump
  // to the bottom, and the virtualizer already keeps your place when rows
  // above you change size (two corrections would jump twice).
  el.style.overflowAnchor = 'none'
  const toBottom = () => {
    el.scrollTop = el.scrollHeight
    lastTop = el.scrollTop
    lastDist = distance()
  }
  const scrollable = () => el.scrollHeight - el.clientHeight > SLACK
  // A scroll that comes closer to the bottom and ends there sticks. One
  // moving away never does, or a small trackpad tick or the first frame of
  // a smooth jump up would pin it right back; nor does the virtualizer
  // moving the position as a row above grows, which leaves the distance be.
  // Moving up lets go only under a held pointer (a selection dragged
  // upward): the virtualized rows also move the position as they measure,
  // and that's not the reader.
  let held = false
  const onScroll = () => {
    const top = el.scrollTop
    const dist = distance()
    if (dist < lastDist - 1 && dist < SLACK) set(true)
    else if (held && top < lastTop - 1) set(false)
    lastTop = top
    lastDist = dist
  }
  const onDown = () => void (held = true)
  const onUp = () => void (held = false)
  // The intent is known before the scroll event lands, and an update in
  // between would otherwise snap the reader back down.
  const onWheel = (e: WheelEvent) => {
    if (e.deltaY < 0 && scrollable()) set(false)
    // Already at the bottom, a wheel down never scrolls: it pins here.
    else if (e.deltaY > 0 && distance() < SLACK) set(true)
  }
  const onKey = (e: KeyboardEvent) => {
    if ((UP_KEYS.has(e.key) || (e.key === ' ' && e.shiftKey)) && scrollable()) set(false)
  }
  set(true)
  el.addEventListener('scroll', onScroll, { passive: true })
  el.addEventListener('wheel', onWheel, { passive: true })
  el.addEventListener('keydown', onKey)
  el.addEventListener('pointerdown', onDown)
  window.addEventListener('pointerup', onUp)
  window.addEventListener('pointercancel', onUp)
  window.addEventListener('blur', onUp)
  const resized = () => {
    if (on) toBottom()
  }
  const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(resized)
  if (content) ro?.observe(content)
  ro?.observe(el)
  return {
    get on() {
      return on
    },
    follow() {
      set(true)
      toBottom()
    },
    release: () => set(false),
    resized,
    dispose() {
      ro?.disconnect()
      el.removeEventListener('scroll', onScroll)
      el.removeEventListener('wheel', onWheel)
      el.removeEventListener('keydown', onKey)
      el.removeEventListener('pointerdown', onDown)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
      window.removeEventListener('blur', onUp)
    },
  }
}

/** What you typed into the box or the bar, as against a mate's words, a
 * routine's prompt or ttyld's own: sending one follows the box again. */
export function sentByYou(m: { role: string; from?: string | null; routine?: string | null; wrap_up?: boolean; memory_pass?: unknown }) {
  return m.role === 'user' && !m.from && !m.routine && !m.wrap_up && !m.memory_pass
}

const flat = (s: string) => s.replace(/\s+/g, ' ').trim()

/** A reply whose words already streamed in the box's live draft: it shows
 * settled when it lands, instead of playing in a second time (#408). */
export function streamedLive(draft: string | undefined, reply: string) {
  if (!draft) return false
  const head = flat(draft).slice(0, 48)
  return head.length > 0 && flat(reply).startsWith(head)
}

/** The turn a reply came from, whichever message it answers (#453): the
 * last to start before it landed. Through the reply tool it lands while its
 * turn runs; sent for the turn, right after it ends and before the next. */
export function replyTurn<T extends { started_at: number }>(turns: readonly T[], reply: { created_at: number }): T | undefined {
  for (let i = turns.length - 1; i >= 0; i--) if (turns[i]!.started_at <= reply.created_at) return turns[i]
  return undefined
}

/** A row's height before it renders, in a list `width` px wide, so the
 * rows above the view take about the room they will. */
export function estimateRow(m: { role: string; text: string }, width = 600) {
  const perLine = Math.max(24, Math.floor((m.role === 'user' ? width * 0.8 - 28 : width) / 7.5))
  const lines = Math.ceil(m.text.length / perLine) + (m.text.match(/\n/g)?.length ?? 0) / 2
  return Math.round((m.role === 'user' ? 36 : m.role === 'mate' ? 44 : 20) + Math.min(lines, 80) * 20)
}

/**
 * "↓ N new below" (#685): the lines that came in after the last one you
 * saw, the newest message when you let go of the bottom. Your own sends
 * follow again, so they never count. Another session: 0.
 */
export function newBelow(messages: readonly { id: string }[], seen: string | null): number {
  if (!seen) return 0
  const at = messages.findIndex((m) => m.id === seen)
  return at < 0 ? 0 : messages.length - 1 - at
}
