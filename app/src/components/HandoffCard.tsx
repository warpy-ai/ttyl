// Another mate in the transcript (#799, #801): its tile with a status ring, a
// bold title and one muted line, in place of the old "→ Handed to …" row. A
// handoff names the receiver; a helper's reply or a mate's message names the
// sender. Click opens that mate's box. The ring shows the mate's status now only
// on the newest card for it; older cards settle to done, since the status at the
// time is not kept.

import type { Bridge } from '../lib/bridge.ts'
import { t } from '../lib/i18n/index.ts'
import { label } from '../lib/store.ts'
import type { MateView } from '../lib/types.ts'
import { Tile } from './Tile.tsx'

/** "Handed to #2 eng (build): the task" -> who, the stage and the task, any of which may be absent. */
export function parseHandoff(text: string): { number: number; stage?: string; task?: string } | null {
  const m = /^Handed to #(\d+)(?: [^(:]*?)?(?: \(([^)]+)\))?(?::\s*(.+))?$/s.exec(text.trim())
  return m ? { number: Number(m[1]), stage: m[2], task: m[3]?.trim() } : null
}

export function ringOf(status: MateView['status'], live = true): 'working' | 'ask' | 'error' | 'done' {
  if (!live) return 'done'
  if (status === 'running') return 'working'
  if (status === 'ask') return 'ask'
  if (status === 'error' || status === 'stalled') return 'error'
  return 'done'
}

/** "#3 agents-runtime" (a message's `from`) -> 3. */
export function fromNumber(from: string): number | null {
  const m = /^#(\d+)\b/.exec(from.trim())
  return m ? Number(m[1]) : null
}

/** A message's first line as a card title: no markdown marks, one line. */
export function cardTitle(text: string): string {
  const line = text.split('\n').find((l) => l.trim()) ?? ''
  return line.replace(/^\s*(?:#{1,6}\s+|[-*>]\s+)/, '').replace(/[*_`]/g, '').trim()
}

function Card({ bridge, mate, ring, title, line, time, inline }: { bridge: Bridge; mate: MateView; ring: ReturnType<typeof ringOf>; title: string; line: string; time: string; inline?: boolean }) {
  return (
    <button className={inline ? 'handoff-card inline' : 'msg handoff-card'} title={time} onClick={() => bridge.openBox(mate.id, { focus: true })}>
      <span className={`handoff-ring ${ring}`} aria-label={ring}>
        <Tile mate={mate} emoji={false} />
        {ring === 'done' && (
          <svg className="handoff-check" viewBox="0 0 12 12" aria-hidden>
            <path d="M3 6.2l2 2 4-4.4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        )}
      </span>
      <span className="handoff-body">
        <span className="handoff-title" title={title}>{title}</span>
        <span className="handoff-line">{line}</span>
      </span>
    </button>
  )
}

export function HandoffCard({ bridge, text, time, mates, live = true }: { bridge: Bridge; text: string; time: string; mates: MateView[]; live?: boolean }) {
  const h = parseHandoff(text)
  const mate = h ? mates.find((c) => c.number === h.number) : undefined
  if (!h || !mate) {
    return (
      <div className="msg handoff-card plain" title={time}>
        <span className="handoff-title">{text}</span>
      </div>
    )
  }
  const first = (h.task ?? '').split('\n')[0]
  const line = [t('Handed to {stage}', { stage: label(mate) }), h.stage].filter(Boolean).join(' · ')
  return <Card bridge={bridge} mate={mate} ring={ringOf(mate.status, live)} title={first || label(mate)} line={line} time={time} />
}

/** What a card heads: the first line as its title when it is a heading or short and holds no link or #ref; else null (the sender's label heads it and the whole text stays in the body). */
export function cardSplit(text: string): { title: string; body: string } | null {
  const lines = text.split('\n')
  const at = lines.findIndex((l) => l.trim())
  if (at < 0) return null
  const first = lines[at]!
  const heading = /^\s*#{1,6}\s/.test(first)
  const title = cardTitle(first)
  if (!title || /https?:\/\/|\]\(|(^|\s)#\d/.test(first) || (!heading && title.length > 60)) return null
  return { title, body: lines.slice(at + 1).join('\n').trim() }
}

/** A helper's reply or a mate's message to this one: the sender's card, as the header over the message. Null when the sender is not known. */
export function MateCard({ bridge, from, text, time, mates, live = true }: { bridge: Bridge; from: string; text: string; time: string; mates: MateView[]; live?: boolean }) {
  const n = fromNumber(from)
  const mate = n == null ? undefined : mates.find((c) => c.number === n)
  if (!mate) return null
  const title = cardSplit(text)?.title ?? label(mate)
  return <Card bridge={bridge} mate={mate} ring={ringOf(mate.status, live)} title={title} line={t('From {name}', { name: label(mate) })} time={time} inline />
}
