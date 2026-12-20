// The Chat with choice (docs/CREW-ROUTER-DESIGN.md, R6 and R6b): Mates and
// router, or Router only. Settings › Workspaces › General shows it as two
// cards; the New workspace form as two compact rows. Each has a small
// drawing of its layout, and its radio sits beside the title. Talk on panels
// was not in the owner's request (brief, open decision 7), so it is not here;
// Mod+Shift+0 switches the choice from anywhere (lib/chatWith.ts).

import { t } from '../lib/i18n/index.ts'
import type { ChatWith } from '../lib/types.ts'

const MODES: ChatWith[] = ['mates', 'router']

const title = (m: ChatWith) => (m === 'mates' ? t('Mates and Captain') : t('Captain only'))

const words = (m: ChatWith, compact: boolean) =>
  m === 'mates'
    ? compact
      ? t('A Captain panel at the left, a panel per mate.')
      : t('The Captain gets a panel at the left. Every mate keeps its own panel, and you can talk to any of them.')
    : compact
      ? t('One chat. The Captain delegates; mates sit in a rail.')
      : t('One chat. The Captain hands work to mates and brings back what needs you. Mates sit in a rail; peek into any box.')

type Box = readonly [x: number, y: number, w: number, h: number]

/**
 * The drawing at its two sizes, as R6 (card, 168 × 92) and R6b (row, 96 × 56)
 * draw them: the lead panel (the Captain's, or the one chat), the mates'
 * boxes or the rail's rows, and the chat's lines.
 */
const SIZES = {
  card: {
    w: 168, h: 92,
    mates: { lead: [4, 12, 50, 76], boxes: [[57, 12, 52, 40], [112, 12, 52, 40], [57, 55, 52, 33], [112, 55, 52, 33]] },
    rail: { rail: [4, 12, 37, 76], marks: [17, 30, 43, 57, 70], dash: [18, 32, 45, 58, 71], dashW: 18, lead: [44, 12, 120, 76], lines: [[64, 39, 50], [64, 48, 38], [64, 57, 59]] },
  },
  row: {
    w: 96, h: 56,
    mates: { lead: [4, 12, 29, 40], boxes: [[36, 12, 27, 20], [65, 12, 27, 20], [36, 35, 27, 17], [65, 35, 27, 17]] },
    rail: { rail: [4, 12, 21, 40], marks: [17, 23, 29, 35, 41], dash: [18, 24, 30, 36, 42], dashW: 2, lead: [28, 12, 64, 40], lines: [[48, 24, 17], [48, 29, 13], [48, 35, 20]] },
  },
} as const

/** The mates' marks in the boxes' order; the rail lists them m2, m0, m3, m1, m4. */
const RAIL = [2, 0, 3, 1, 4]

const rect = ([x, y, width, height]: Box, className: string, rx = 4) => <rect x={x} y={y} width={width} height={height} rx={rx} className={className} />

/** A window at thumbnail size: the Captain's panel and four boxes, or a rail and one chat. */
function Drawing({ mode, compact }: { mode: ChatWith; compact: boolean }) {
  const z = SIZES[compact ? 'row' : 'card']
  const lead = mode === 'mates' ? z.mates.lead : z.rail.lead
  return (
    <svg className="chat-with-drawing" width={z.w} height={z.h} viewBox={`0 0 ${z.w} ${z.h}`} aria-hidden>
      {[8, 13, 18].map((cx) => (
        <circle key={cx} cx={cx} cy={6} r={1.6} className="dots" />
      ))}
      {mode === 'router' ? (
        <>
          {rect(z.rail.rail, 'pane')}
          {z.rail.marks.map((y, i) => (
            <g key={y}>
              {rect([9, y, 5, 5], `tint m${RAIL[i]}`, 1.5)}
              {rect([17, z.rail.dash[i]!, z.rail.dashW, 2], 'line', 1)}
            </g>
          ))}
        </>
      ) : (
        z.mates.boxes.map((b, i) => (
          <g key={i}>
            {rect(b, 'pane')}
            {rect([b[0] + 4, b[1] + 4, 6, 6], `tint m${i}`, 2)}
          </g>
        ))
      )}
      {rect(lead, 'lead')}
      <circle cx={lead[0] + 8} cy={20} r={3} className="captain" />
      {mode === 'router' && z.rail.lines.map(([x, y, w]) => <rect key={y} x={x} y={y} width={w} height={3} rx={1.5} className="line" />)}
    </svg>
  )
}

/** Mates and router, or Router only: two cards (Settings) or two rows (New workspace). */
export function ChatWithChoice({ value, onChange, compact = false }: { value: ChatWith; onChange(v: ChatWith): void; compact?: boolean }) {
  return (
    <div className={`chat-with${compact ? ' compact' : ''}`} role="radiogroup" aria-label={t('Chat with')}>
      {MODES.map((m) => (
        <label key={m} className={`chat-with-opt${value === m ? ' on' : ''}`}>
          <input type="radio" name="chat-with" value={m} checked={value === m} onChange={() => onChange(m)} />
          <Drawing mode={m} compact={compact} />
          <span className="chat-with-words">
            <span className="chat-with-title">
              <b>{title(m)}</b>
              <i className="chat-with-radio" aria-hidden />
            </span>
            <span className="dim">{words(m, compact)}</span>
          </span>
        </label>
      ))}
    </div>
  )
}
