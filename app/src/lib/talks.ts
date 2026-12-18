// Talk on mate panels (docs/CREW-ROUTER-DESIGN.md, R4): each consult,
// box read and recall a mate made or was the target of shows on its panel.
// The header holds what is live (at most 2 chips), a strip under it the
// latest four, and the message column a note at the time it happened.
// Hovering one end of a talk outlines the other end, in any box.
//
// ttyld stores a talk once it ended (#648). Whether one is live comes from
// ttyld's own state (#874): a consult, box read or handoff in flight is a
// LiveTalk until it ends (`useLiveTalks`, below). A stored talk is done, or
// failed when it failed.

import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import type { TalkKind, TalkState, TalkDir } from '../components/TalkIcon.tsx'
import type { Shell } from './bridge.ts'
import { t } from './i18n/index.ts'
import type { LiveTalk, MessageView, TalkView } from './types.ts'

/** At most this many chips in the header. */
export const HEADER_MAX = 2
/** The strip under the header shows this many of the latest talks (R4). */
export const STRIP_MAX = 4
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

/** A stored talk has ended: done, or failed when it failed. Live is ttyld's (a `LiveTalk` still open). */
export const talkState = (talk: TalkView): TalkState => (talk.ok ? 'done' : 'failed')

export function talkSide(talk: TalkView, mateId: string): TalkSide {
  const out = talk.from_id === mateId
  const party = talk.kind === 'recall' ? `“${talk.summary}”` : shortLabel((out ? talk.to_label : talk.from_label) ?? '')
  return { kind: talk.kind, state: talkState(talk), dir: out ? 'out' : 'in', party }
}

/** One chip of the header or the strip: a stored talk or a live one, from this box's side. */
export interface TalkRow extends TalkSide {
  id: string
  /** What hovering it pairs with: the other box's chip and the inline note share it. */
  pair: string
  /** The other mate, for a click to open; none for a recall or the router. */
  other?: string
  /** What happened, in a word, for the strip: "asked", "reading", "#13 failed". */
  word: string
  title: string
  at: number
}

/** The strip chip's word: what this box did or had done to it, and how it stands. */
function chipWord(kind: TalkKind | 'handoff', state: TalkState, out: boolean, tag?: string): string {
  if (kind === 'handoff') return state === 'failed' ? t('{tag} failed', { tag: tag ?? '' }).trim() : tag || t('handed off')
  if (state === 'failed') return t('failed')
  if (kind === 'read_box') return state === 'live' ? (out ? t('reading') : t('being read')) : out ? t('read') : t('read by')
  if (kind === 'recall') return t('recalled')
  return out ? t('asked') : state === 'live' ? t('answering') : t('asked you')
}

const storedRow = (x: TalkView, mateId: string): TalkRow => {
  const side = talkSide(x, mateId)
  const other = side.dir === 'out' ? x.to_id : x.from_id
  return { ...side, id: x.id, pair: x.id, other: other && other !== 'router' ? other : undefined, word: chipWord(x.kind, side.state, side.dir === 'out'), title: noteText(x, mateId), at: x.at }
}

/** A live talk this mate is part of (open, or ended a moment ago); null for someone else's. */
export function liveRow(x: LiveTalk, mateId: string): TalkRow | null {
  if (x.from_id !== mateId && x.to_id !== mateId) return null
  const out = x.from_id === mateId
  const named = shortLabel((out ? x.to_label : x.from_label) ?? '')
  const state: TalkState = x.ended_at === undefined ? 'live' : x.ok === false ? 'failed' : 'done'
  const other = out ? x.to_id : x.from_id
  return {
    id: x.id,
    kind: x.kind,
    state,
    dir: out ? 'out' : 'in',
    party: x.kind === 'handoff' ? x.run_tag || named : named,
    pair: x.talk_id ?? x.id,
    other: other && other !== 'router' ? other : undefined,
    word: chipWord(x.kind, state, out, x.run_tag),
    title: x.summary ? `${named}: ${x.summary}` : named,
    at: x.started_at,
  }
}

/**
 * This mate's talks, newest first: the stored ones and ttyld's live ones. A
 * live consult or box read that ended is its stored talk by then, so it is
 * listed once; a handoff has no stored talk and stays as the live one.
 */
export function talkRows(talks: TalkView[], live: LiveTalk[], mateId: string): TalkRow[] {
  const stored = new Set(talks.map((x) => x.id))
  const rows = [
    ...talks.map((x) => storedRow(x, mateId)),
    ...live.filter((x) => !(x.talk_id && stored.has(x.talk_id))).flatMap((x) => liveRow(x, mateId) ?? []),
  ]
  return rows.sort((a, b) => b.at - a.at)
}

/** The header's live talks (at most 2) and the strip of the latest four (R4). */
export function panelTalks(rows: TalkRow[]): { header: TalkRow[]; strip: TalkRow[] } {
  return { header: rows.filter((x) => x.state === 'live').slice(0, HEADER_MAX), strip: rows.slice(0, STRIP_MAX) }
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
  // Stable callbacks: a new `subscribe` each render would drop and restart the feed.
  const subscribe = useCallback((notify: () => void) => subscribeLive(bridge, workspace, notify), [bridge, workspace])
  const snapshot = useCallback(() => liveSnapshot(bridge, workspace), [bridge, workspace])
  return useSyncExternalStore(subscribe, snapshot)
}

// One feed per workspace, shared by every box and the rail: one
// `GET /v1/crew/debug` per `hello` and one event subscription, however many
// panels are open. It starts with the first subscriber and stops with the last.
interface LiveFeed {
  talks: LiveTalk[]
  subs: Set<() => void>
  stop: () => void
}
const feeds = new WeakMap<Shell, Map<number, LiveFeed>>()
const NO_TALKS: LiveTalk[] = []

const liveSnapshot = (bridge: Shell, workspace: number): LiveTalk[] => feeds.get(bridge)?.get(workspace)?.talks ?? NO_TALKS

function subscribeLive(bridge: Shell, workspace: number, notify: () => void): () => void {
  let byWs = feeds.get(bridge)
  if (!byWs) feeds.set(bridge, (byWs = new Map()))
  let feed = byWs.get(workspace)
  if (!feed) {
    const f: LiveFeed = { talks: NO_TALKS, subs: new Set(), stop: () => {} }
    const set = (next: LiveTalk[]) => {
      f.talks = next
      f.subs.forEach((n) => n())
    }
    let live = true
    const load = () =>
      bridge
        .api<{ talking?: LiveTalk[] }>('GET', `/v1/crew/debug?workspace=${workspace}&tail=1`)
        .then((d) => live && set((d.talking ?? []).reduce((acc, x) => mergeLive(acc, x), f.talks)))
        .catch(() => {})
    const off = bridge.onEvent?.((ev) => {
      if (!ev) return
      if (ev.type === 'hello') void load()
      else if (ev.type === 'talking' && ev.talk.workspace === workspace) set(mergeLive(f.talks, ev.talk))
    })
    void load()
    f.stop = () => {
      live = false
      off?.()
    }
    byWs.set(workspace, (feed = f))
  }
  const f = feed
  f.subs.add(notify)
  return () => {
    f.subs.delete(notify)
    if (!f.subs.size) {
      f.stop()
      byWs!.delete(workspace)
    }
  }
}
