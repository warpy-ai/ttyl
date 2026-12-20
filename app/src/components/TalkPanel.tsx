// Talk on a mate's panel (docs/CREW-ROUTER-DESIGN.md, R4): the header's
// live chips and the inline note in the message column. The words and rules are
// in lib/talks.ts; this file only draws them. A chip or a note opens the other
// mate's box; hovering any end of a talk outlines its other end, in this box and the other.

import { useMemo } from 'react'
import type { Bridge } from '../lib/bridge.ts'
import { t } from '../lib/i18n/index.ts'
import { hoverTalk, panelTalks, shortLabel, talkRows, talkSide, useHoveredTalk, type TalkRow } from '../lib/talks.ts'
import type { LiveTalk, MateView, TalkView } from '../lib/types.ts'
import { RouterMark, TalkChip, TalkIcon } from './TalkIcon.tsx'
import { Tile } from './Tile.tsx'

/**
 * This box's talks, for the header (what is live). Live comes from ttyld's open talks, not from how recent a stored
 * one is.
 */
export function useTalkRows(talks: TalkView[], live: LiveTalk[], mateId: string) {
  return useMemo(() => panelTalks(talkRows(talks, live, mateId)), [talks, live, mateId])
}

/** The header's live chips, icon and the other end's tile only: the note in the column says the words. */
export function TalkHeader({ bridge, rows, mates }: { bridge: Bridge; rows: TalkRow[]; mates: Map<string, MateView> }) {
  const hovered = useHoveredTalk()
  if (!rows.length) return null
  return (
    <span className="talk-head" aria-label={t('Talking now')}>
      {rows.map((x) => {
        const other = x.other ? mates.get(x.other) : undefined
        return (
          <TalkChip
            key={x.id}
            kind={x.kind}
            state={x.state}
            dir={x.dir}
            party={other ? <Tile mate={other} emoji={false} /> : x.captain ? <RouterMark size={14} /> : x.party}
            paired={hovered === x.pair}
            title={x.title}
            onPair={(on) => hoverTalk(on ? x.pair : null)}
            onClick={other ? () => bridge.openBox(other.id, { focus: true }) : undefined}
          />
        )
      })}
    </span>
  )
}

/** A talk in the message column, at its time. */
export function TalkNote({ bridge, talk, mateId, text, time }: { bridge: Bridge; talk: TalkView; mateId: string; text: string; time: string }) {
  const hovered = useHoveredTalk()
  const side = talkSide(talk, mateId)
  const otherId = side.dir === 'out' ? talk.to_id : talk.from_id
  const otherLabel = side.dir === 'out' ? talk.to_label : talk.from_label
  const other = otherId && otherId !== 'router' ? otherId : undefined
  const body = (
    <>
      <TalkIcon kind={side.kind} state={talk.ok ? 'done' : 'failed'} size={14} />
      <span className="talk-text">{text}</span>
      <span className="talk-time">{time}</span>
    </>
  )
  const hover = { onMouseEnter: () => hoverTalk(talk.id), onMouseLeave: () => hoverTalk(null) }
  const cls = `msg talk-note${hovered === talk.id ? ' paired' : ''}`
  // A real button when it opens a box, so the keyboard reaches it; a plain line for a recall or the router.
  return other ? (
    <button
      type="button"
      className={`${cls} openable`}
      title={t('Open {name}', { name: shortLabel(otherLabel ?? '') })}
      onClick={() => bridge.openBox(other, { focus: true })}
      {...hover}
    >
      {body}
    </button>
  ) : (
    <div className={cls} {...hover}>
      {body}
    </div>
  )
}
