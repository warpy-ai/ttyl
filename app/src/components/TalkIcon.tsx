// The talk icons (docs/CREW-ROUTER-DESIGN.md, R5): one line glyph per kind
// of mate-to-mate or router talk, coloured by its state, plus the chip that
// names the other party ("→ review", "← eng-2") and the Captain's own mark.
// They only show events the runtime already has; they never start one.
// Glyphs are original line icons on a 24×24 box, never mirrored: the arrow
// in the chip carries the direction.

import type { ReactNode } from 'react'
import { t } from '../lib/i18n/index.ts'
import './talk.css'

/** The speech bubble that consult, answer and ask draw inside. */
const BUBBLE = 'M20 11.5a8 8 0 0 1-11.8 7L4 20l1.3-3.9A8 8 0 1 1 20 11.5z'

/**
 * The Captain's cap, drawn as the mates' clips are: a 2px stroke on the 24
 * grid (lib/glyphs.tsx). Settings › Captain draws the same one, and the
 * iPhone keeps a copy (TtylKit's `Glyph.captain`).
 */
export const CAPTAIN_PATH = 'M5.5 14 2.5 9.5C5 6.5 8.5 5 12 5s7 1.5 9.5 4.5L18.5 14M5.5 14c4-1.3 9-1.3 13 0l1.5 5c-2.5-1.2-5.2-1.7-8-1.7S6.5 17.8 4 19zM12 9v.5'

/** Every kind, in the icon sheet's order, with its glyph. */
export const TALK_PATHS = {
  router: [CAPTAIN_PATH],
  delegate: ['M5 4v6a4 4 0 0 0 4 4h11M16 10l4 4-4 4'],
  handoff: ['M4 6v12M8 12h12M16 8l4 4-4 4'],
  consult: [BUBBLE, 'M9.8 9.3a2.3 2.3 0 0 1 4.4.9c0 1.5-2.2 1.8-2.2 3.1M12 16.2h.01'],
  answer: [BUBBLE, 'M8.5 10h7M8.5 13.5h4.5'],
  read_box: ['M12 7c-1.6-1.7-4.2-2.5-9-2.5v13c4.8 0 7.4.8 9 2.5 1.6-1.7 4.2-2.5 9-2.5v-13c-4.8 0-7.4.8-9 2.5zM12 7v13'],
  recall: ['M4 11a7 7 0 1 0 14 0 7 7 0 1 0-14 0M20.5 20.5 16 16M11 7.5V11l2.5 1.5'],
  helper: ['M4 7a3 3 0 1 0 6 0 3 3 0 1 0-6 0M7 10v3a4 4 0 0 0 4 4h3M15 14h5v6h-5z'],
  ask: [BUBBLE, 'M12 7.5v4.5M12 15.6h.01'],
  merge: ['M6 3.5a2 2 0 1 0 0 4 2 2 0 1 0 0-4M18 16.5a2 2 0 1 0 0 4 2 2 0 1 0 0-4M6 7.5v13M6 9c0 5 4 9.5 10 9.5'],
  fanout: ['M12 3v5M12 8c0 3.5-7 3-7 8.5M12 8v8.5M12 8c0 3.5 7 3 7 8.5M5 20.5h.01M12 20.5h.01M19 20.5h.01'],
  done: ['M3 12a9 9 0 1 0 18 0 9 9 0 1 0-18 0M8 12.5l2.7 2.7L16 9.5'],
  bounce: ['M4 8h14M15 5l3 3-3 3M20 16H6M9 13l-3 3 3 3'],
  propose: ['M6 8a4 4 0 1 0 8 0 4 4 0 1 0-8 0M3 20a7 7 0 0 1 12.5-4.3M18.5 14v6M15.5 17h6'],
  stuck: ['M6 3h12M6 21h12M7.5 3c0 4.5 4.5 6 4.5 9s-4.5 4.5-4.5 9M16.5 3c0 4.5-4.5 6-4.5 9s4.5 4.5 4.5 9'],
} as const satisfies Record<string, readonly string[]>

export type TalkKind = keyof typeof TALK_PATHS
export const TALK_KINDS = Object.keys(TALK_PATHS) as TalkKind[]

/** live is blue with a haloed dot, waiting amber with a ring, failed red with a dot, done muted with none. */
export type TalkState = 'live' | 'waiting' | 'failed' | 'done'
export const TALK_STATES: readonly TalkState[] = ['live', 'waiting', 'failed', 'done']

/** The sizes on the icon sheet. */
export type TalkSize = 12 | 14 | 16

/** The word a panel shows for each kind. */
export function talkLabel(k: TalkKind): string {
  switch (k) {
    case 'router':
      return t('Captain')
    case 'delegate':
      return t('Delegated')
    case 'handoff':
      return t('Handoff')
    case 'consult':
      return t('Consult')
    case 'answer':
      return t('Answered')
    case 'read_box':
      return t('Read box')
    case 'recall':
      return t('Recall')
    case 'helper':
      return t('Helper')
    case 'ask':
      return t('Ask')
    case 'merge':
      return t('Merge card')
    case 'fanout':
      return t('Fanout')
    case 'done':
      return t('Finished')
    case 'bounce':
      return t('Bouncing')
    case 'propose':
      return t('New mate')
    case 'stuck':
      return t('Stuck')
  }
}

function stateLabel(s: TalkState): string {
  switch (s) {
    case 'live':
      return t('live')
    case 'waiting':
      return t('waiting')
    case 'failed':
      return t('failed')
    case 'done':
      return t('done')
  }
}

/** The sheet's rule: a 2px stroke on the 24 grid, 1.8 from 16 up (as the app's other line icons). */
export const strokeFor = (size: number) => (size >= 16 ? 1.8 : 2)

function Glyph({ kind, size }: { kind: TalkKind; size: TalkSize }) {
  return (
    <svg className="talk-glyph" aria-hidden width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={strokeFor(size)} strokeLinecap="round" strokeLinejoin="round">
      {TALK_PATHS[kind].map((d) => (
        <path key={d} d={d} />
      ))}
    </svg>
  )
}

/**
 * One glyph in its state's colour, with the state's dot at the top right
 * (every state but done). `title` overrides the default "Kind · state".
 */
export function TalkIcon({ kind, state = 'done', size = 14, title }: { kind: TalkKind; state?: TalkState; size?: TalkSize; title?: string }) {
  return (
    <span className={`talk-icon ${state}`} style={{ width: size, height: size }} role="img" aria-label={title ?? `${talkLabel(kind)} · ${stateLabel(state)}`} title={title}>
      <Glyph kind={kind} size={size} />
      {state !== 'done' && <i className="talk-dot" aria-hidden />}
    </span>
  )
}

/** Outgoing names the party with "→", incoming with "←"; the glyph never flips (decision 4). */
export type TalkDir = 'out' | 'in'
export const talkArrow = (dir: TalkDir) => (dir === 'out' ? '→' : '←')

/**
 * The 22px round chip: glyph, arrow, the other party (the caller passes
 * the party's tile and name, or a state word, as on the sheet). `paired` draws the
 * 1px blue inset outline a hovered or linked pair gets; `onPair` reports
 * hover so the other end can light up.
 */
export function TalkChip({
  kind,
  state = 'done',
  dir,
  party,
  paired = false,
  onPair,
  onClick,
  title,
}: {
  kind: TalkKind
  state?: TalkState
  dir: TalkDir
  party: ReactNode
  paired?: boolean
  onPair?: (on: boolean) => void
  onClick?: () => void
  title?: string
}) {
  const cls = `talk-chip ${state}${paired ? ' paired' : ''}`
  const body = (
    <>
      <TalkIcon kind={kind} state={state} size={12} title={title} />
      <span className="talk-arrow" aria-hidden>
        {talkArrow(dir)}
      </span>
      <span className="talk-party">{party}</span>
    </>
  )
  const hover = onPair ? { onMouseEnter: () => onPair(true), onMouseLeave: () => onPair(false), onFocus: () => onPair(true), onBlur: () => onPair(false) } : {}
  return onClick ? (
    <button type="button" className={cls} onClick={onClick} {...hover}>
      {body}
    </button>
  ) : (
    <span className={cls} {...hover}>
      {body}
    </span>
  )
}

/** The Captain's mark: its cap on a tile shaped like a mate's (components/Tile.tsx), in ink. Never a mate hue. */
export function RouterMark({ size = 22 }: { size?: number }) {
  return (
    <span className="router-mark" style={{ width: size, height: size }} role="img" aria-label={t('Captain')}>
      <svg aria-hidden viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
        <path d={CAPTAIN_PATH} />
      </svg>
    </span>
  )
}
