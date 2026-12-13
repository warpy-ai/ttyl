// Talk on a mate's panel (docs/CREW-ROUTER-DESIGN.md, R4): the header's
// live chips, the strip of the last few under it, and the inline note in
// the message column. The words and rules are in lib/talks.ts; this file
// only draws them. A chip opens the other mate's box; hovering any end of
// a talk outlines its other end, in this box and the other.

import { useEffect, useState } from 'react'
import type { Bridge } from '../lib/bridge.ts'
import { t } from '../lib/i18n/index.ts'
import { hoverTalk, nextChange, noteText, panelTalks, talkSide, useHoveredTalk } from '../lib/talks.ts'
import type { TalkView } from '../lib/types.ts'
import { TalkChip, TalkIcon } from './TalkIcon.tsx'

/** Now, redrawn when the next live talk stops being live. */
function useNow(talks: TalkView[]): number {
  const [tick, setTick] = useState(0)
  const now = Date.now()
  useEffect(() => {
    const wait = nextChange(talks, Date.now())
    if (wait === null) return
    const id = setTimeout(() => setTick((n) => n + 1), wait + 50)
    return () => clearTimeout(id)
  }, [talks, tick])
  return now
}

function Chip({ bridge, talk, mateId, now, hovered }: { bridge: Bridge; talk: TalkView; mateId: string; now: number; hovered: string | null }) {
  const side = talkSide(talk, mateId, now)
  const other = side.dir === 'out' ? talk.to_id : talk.from_id
  return (
    <TalkChip
      kind={side.kind}
      state={side.state}
      dir={side.dir}
      party={side.party}
      paired={hovered === talk.id}
      title={noteText(talk, mateId)}
      onPair={(on) => hoverTalk(on ? talk.id : null)}
      onClick={other ? () => bridge.openBox(other, { focus: true }) : undefined}
    />
  )
}

/** The header's live talks (at most 2) and the strip of the last 4 others, from one list. */
export function useTalkRows(talks: TalkView[]) {
  const now = useNow(talks)
  return { now, ...panelTalks(talks, now) }
}

export function TalkHeader({ bridge, talks, mateId, now }: { bridge: Bridge; talks: TalkView[]; mateId: string; now: number }) {
  const hovered = useHoveredTalk()
  if (!talks.length) return null
  return (
    <span className="talk-head" aria-label={t('Talking now')}>
      {talks.map((x) => (
        <Chip key={x.id} bridge={bridge} talk={x} mateId={mateId} now={now} hovered={hovered} />
      ))}
    </span>
  )
}

export function TalkStrip({ bridge, talks, mateId, now }: { bridge: Bridge; talks: TalkView[]; mateId: string; now: number }) {
  const hovered = useHoveredTalk()
  if (!talks.length) return null
  return (
    <div className="talk-strip" aria-label={t('Recent talk')}>
      {talks.map((x) => (
        <Chip key={x.id} bridge={bridge} talk={x} mateId={mateId} now={now} hovered={hovered} />
      ))}
    </div>
  )
}

/** A talk in the message column, at its time. */
export function TalkNote({ talk, mateId, text, time }: { talk: TalkView; mateId: string; text: string; time: string }) {
  const hovered = useHoveredTalk()
  const side = talkSide(talk, mateId, 0)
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
