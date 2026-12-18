// Talk on a mate's panel (docs/CREW-ROUTER-DESIGN.md, R4): the header's
// live chips, the strip of the latest four under the header and the inline
// note in the message column. The words and rules are in lib/talks.ts; this file
// only draws them. A chip opens the other mate's box; hovering any end of
// a talk outlines its other end, in this box and the other.

import { useMemo } from 'react'
import type { Bridge } from '../lib/bridge.ts'
import { t } from '../lib/i18n/index.ts'
import { hoverTalk, noteText, panelTalks, talkRows, talkSide, useHoveredTalk, type TalkRow } from '../lib/talks.ts'
import type { LiveTalk, MateView, TalkView } from '../lib/types.ts'
import { TalkChip, TalkIcon } from './TalkIcon.tsx'
import { Tile } from './Tile.tsx'

function Chip({ bridge, row, hovered, mates }: { bridge: Bridge; row: TalkRow; hovered: string | null; mates: Map<string, MateView> }) {
  const other = row.other ? mates.get(row.other) : undefined
  return (
    <TalkChip
      kind={row.kind}
      state={row.state}
      dir={row.dir}
      party={
        <>
          {other && <Tile mate={other} emoji={false} />}
          <span className="talk-word">{other ? row.word : `${row.party} · ${row.word}`}</span>
        </>
      }
      paired={hovered === row.pair}
      title={row.title}
      onPair={(on) => hoverTalk(on ? row.pair : null)}
      onClick={other ? () => bridge.openBox(other.id, { focus: true }) : undefined}
    />
  )
}

/**
 * This box's talks, for the header (what is live) and the strip (the latest
 * four). Live comes from ttyld's open talks, not from how recent a stored
 * one is.
 */
export function useTalkRows(talks: TalkView[], live: LiveTalk[], mateId: string) {
  return useMemo(() => panelTalks(talkRows(talks, live, mateId)), [talks, live, mateId])
}

/** The header's live chips, icon and the other end's tile only: the strip under the header says the words. */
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
            party={other ? <Tile mate={other} emoji={false} /> : x.party}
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

/** R4: the latest four talks in a strip under the panel header, live ones first lit. A chip opens the other mate's box. */
export function TalkStrip({ bridge, rows, mates }: { bridge: Bridge; rows: TalkRow[]; mates: Map<string, MateView> }) {
  const hovered = useHoveredTalk()
  if (!rows.length) return null
  return (
    <div className="talk-strip" aria-label={t('Talk')}>
      {rows.map((x) => (
        <Chip key={x.id} bridge={bridge} row={x} hovered={hovered} mates={mates} />
      ))}
    </div>
  )
}

/** A talk in the message column, at its time. */
export function TalkNote({ talk, mateId, text, time }: { talk: TalkView; mateId: string; text: string; time: string }) {
  const hovered = useHoveredTalk()
  const side = talkSide(talk, mateId)
  return (
    <div
      className={`msg talk-note${hovered === talk.id ? ' paired' : ''}`}
      onMouseEnter={() => hoverTalk(talk.id)}
      onMouseLeave={() => hoverTalk(null)}
    >
      <TalkIcon kind={side.kind} state={talk.ok ? 'done' : 'failed'} size={14} />
      <span className="talk-text">{text}</span>
      <span className="talk-time">{time}</span>
    </div>
  )
}
