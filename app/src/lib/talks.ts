// Talk on mate panels (docs/CREW-ROUTER-DESIGN.md, R4): each consult,
// box read and recall a mate made or was the target of shows on its panel.
// The header holds what is live (at most 2 chips), and the message column
// a note at the time it happened.
// Hovering one end of a talk outlines the other end, in any box.
//
// ttyld stores a talk once it ended (#648): there is no start event and no
// state yet. Until there is, a talk counts as live for LIVE_MS after it
// ended, failed when it failed, and done after that.

import { useEffect, useState, useSyncExternalStore } from 'react'
import type { TalkKind, TalkState, TalkDir } from '../components/TalkIcon.tsx'
import type { Shell } from './bridge.ts'
import { t } from './i18n/index.ts'
import type { LiveTalk, MessageView, TalkView } from './types.ts'

/** How long a finished talk stays live in the header. */
export const LIVE_MS = 90_000
/** At most this many chips in the header. */
export const HEADER_MAX = 2
/** Talks loaded per box. */
const PAGE = 50
/** A consult's system line within this of its talk is the same event: the note replaces it. */
const SAME_MS = 5_000

/** The newest first, one per id. */
export function mergeTalk(list: TalkView[], talk: TalkView, mateId: string): TalkView[] {
  if (talk.from_id !== mateId && talk.to_id !== mateId) return list
  return [talk, ...list.filter((x) => x.id !== talk.id)].sort((a, b) => b.at - a.at)
}

/** This mate's talks, newest first: loaded once, then kept from the stream. */
export function useTalks(bridge: Shell, mateId: string, workspace: number): TalkView[] {
  const [talks, setTalks] = useState<TalkView[]>([])
  useEffect(() => {
    setTalks([])
    if (!mateId) return
    let live = true
    const load = () =>
      bridge
        .api<{ talks: TalkView[] }>('GET', `/v1/talks?workspace=${workspace}&mate=${encodeURIComponent(mateId)}&limit=${PAGE}`)
        .then((r) => live && setTalks((l) => l.reduce((acc, x) => mergeTalk(acc, x, mateId), r.talks ?? [])))
        .catch(() => {})
    const off = bridge.onEvent((ev) => {
      // Back from a dropped stream: what was said meanwhile comes from the list.
      if (!ev) return
      if (ev.type === 'hello') void load()
      else if (ev.type === 'talk') setTalks((l) => mergeTalk(l, ev.talk, mateId))
    })
    void load()
    return () => {
      live = false
      off()
    }
  }, [bridge, mateId, workspace])
  return talks
}

/** A talk as one box sees it: its glyph, its state, which way it went and the other party. */
export interface TalkSide {
  kind: TalkKind
  state: TalkState
  dir: TalkDir
  party: string
}

/** "#3 review" reads as "review" on a chip; a bare "#3" stays. */
export const shortLabel = (label: string) => label.replace(/^#\d+\s+(?=\S)/, '')

export function talkState(talk: TalkView, now: number): TalkState {
  if (!talk.ok) return 'failed'
  return now - talk.at < LIVE_MS ? 'live' : 'done'
}

export function talkSide(talk: TalkView, mateId: string, now: number): TalkSide {
  const out = talk.from_id === mateId
  const party = talk.kind === 'recall' ? `“${talk.summary}”` : shortLabel((out ? talk.to_label : talk.from_label) ?? '')
  return { kind: talk.kind, state: talkState(talk, now), dir: out ? 'out' : 'in', party }
}

/** The header's live talks (at most 2). */
export function panelTalks(talks: TalkView[], now: number): { header: TalkView[] } {
  return { header: talks.filter((x) => talkState(x, now) === 'live').slice(0, HEADER_MAX) }
}

/** When the next talk stops being live, so the panel can redraw then; null when none is. */
export function nextChange(talks: TalkView[], now: number): number | null {
  const ends = talks.filter((x) => talkState(x, now) === 'live').map((x) => x.at + LIVE_MS - now)
  return ends.length ? Math.max(0, Math.min(...ends)) : null
}

/** The inline note's words, from this box's side. */
export function noteText(talk: TalkView, mateId: string): string {
  const out = talk.from_id === mateId
  const from = shortLabel(talk.from_label)
  const to = shortLabel(talk.to_label ?? '')
  let text: string
  switch (talk.kind) {
    case 'consult':
      text = out ? t('Asked {name}: {question}', { name: to, question: talk.summary }) : t('{name} asked: {question}', { name: from, question: talk.summary })
      break
    case 'read_box':
      text = out ? t("Read {name}'s box", { name: to }) : t('{name} read this box', { name: from })
      break
    case 'recall':
      text = t('Recall “{query}”', { query: talk.summary })
      break
  }
  return talk.ok ? text : t('{text} · failed', { text })
}

/** The text of a consult's own system line in ttyld ("Consulted pm: …", "Consulted by eng: …"). */
const CONSULT_LINE = /^Consulted (?:by )?/

/**
 * The box's messages with its talks in place, each as a system row at the
 * time it happened. A consult's system line becomes its note, so the box
 * says it once.
 */
export function withTalks(messages: MessageView[], talks: TalkView[], mateId: string): MessageView[] {
  if (!talks.length) return messages
  const consults = talks.filter((x) => x.kind === 'consult')
  const shown = messages.filter(
    (m) => !(m.role === 'system' && !m.run && CONSULT_LINE.test(m.text) && consults.some((x) => Math.abs(x.at - m.created_at) < SAME_MS)),
  )
  // Talks older than the first message belong to sessions not in view.
  const first = shown[0]?.created_at ?? -Infinity
  const rows = talks
    .filter((x) => x.at >= first)
    .sort((a, b) => a.at - b.at)
    .map<MessageView>((x) => ({
      id: `talk-${x.id}`,
      mate_id: mateId,
      role: 'system',
      text: noteText(x, mateId),
      group: null,
      recipients: null,
      reply_to: null,
      file: null,
      created_at: x.at,
      talk: x,
    }))
  if (!rows.length) return shown
  const out: MessageView[] = []
  let j = 0
  for (const m of shown) {
    while (j < rows.length && rows[j]!.created_at <= m.created_at) out.push(rows[j++]!)
    out.push(m)
  }
  while (j < rows.length) out.push(rows[j++]!)
  return out
}

// The hovered talk, shared by every box: both ends outline together.
let hovered: string | null = null
const listeners = new Set<() => void>()

export function hoverTalk(id: string | null): void {
  if (hovered === id) return
  hovered = id
  for (const l of listeners) l()
}

export function useHoveredTalk(): string | null {
  return useSyncExternalStore(
    (cb) => (listeners.add(cb), () => void listeners.delete(cb)),
    () => hovered,
    () => null,
  )
}

/** How long an ended live talk is kept: its start time still dates a consult's "asked" chip. */
const LIVE_KEEP_MS = 60 * 60_000

/** A live talk from the stream or the snapshot: a known `id` is replaced in place, the newest first. */
export function mergeLive(list: LiveTalk[], talk: LiveTalk, now = Date.now()): LiveTalk[] {
  const rest = list.filter((x) => x.id !== talk.id && (x.ended_at === undefined || now - x.ended_at < LIVE_KEEP_MS))
  return [talk, ...rest].sort((a, b) => b.started_at - a.started_at)
}

/** The talks in flight in `workspace`: those ttyld has not ended. */
export const talkingNow = (list: LiveTalk[], workspace: number): LiveTalk[] => list.filter((x) => x.workspace === workspace && x.ended_at === undefined)

/**
 * Who is talking to whom right now (#874, R2): ttyld's own state, not a guess.
 * The snapshot is `GET /v1/crew/debug` (`talking`), then each `talking` event
 * replaces its talk by `id`; ended ones stay a while for the consult's start.
 */
export function useLiveTalks(bridge: Shell, workspace: number): LiveTalk[] {
  const [talks, setTalks] = useState<LiveTalk[]>([])
  useEffect(() => {
    setTalks([])
    let live = true
    const load = () =>
      bridge
        .api<{ talking?: LiveTalk[] }>('GET', `/v1/crew/debug?workspace=${workspace}&tail=1`)
        .then((d) => live && setTalks((l) => (d.talking ?? []).reduce((acc, x) => mergeLive(acc, x), l)))
        .catch(() => {})
    const off = bridge.onEvent?.((ev) => {
      if (!ev) return
      if (ev.type === 'hello') void load()
      else if (ev.type === 'talking' && ev.talk.workspace === workspace) setTalks((l) => mergeLive(l, ev.talk))
    })
    void load()
    return () => {
      live = false
      off?.()
    }
  }, [bridge, workspace])
  return talks
}
