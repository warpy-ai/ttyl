// The Crew tab's data (#588): ttyld's per-workspace event log (#559), read
// as a tail first and then after the newest seq, plus the pure parts the
// views share: merging pages, filtering, and the line an event reads as.

import { useEffect, useRef, useState } from 'react'
import type { Shell } from './bridge.ts'
import { t } from './i18n/index.ts'

/** The Crew tab's id among the side panel's tabs. */
export const CREW_TAB = 'crew'

/** One entry of the log (`ttyl_api::CrewEvent`). */
export interface CrewEvent {
  seq: number
  at: number
  kind: string
  mate_id: string | null
  run: string | null
  detail: string
}

/** `GET /v1/crew/debug`, the parts the tab reads. */
export interface CrewTail {
  crew: boolean
  events: CrewEvent[]
  last_seq: number
}

/** `GET /v1/crew/events`. */
export interface CrewPage {
  events: CrewEvent[]
  cursor: number
  more: boolean
}

/** What ttyld writes, in the order the filter lists them. */
export const KINDS = ['handoff', 'claim', 'reply', 'status', 'pr', 'ci', 'merge', 'ask'] as const

/** How many events the tab keeps: the log itself holds 10,000. */
export const KEEP = 500
const TAIL = 200
const POLL_MS = 3000

/** The word on an event's tag. */
export function kindWord(kind: string): string {
  switch (kind) {
    case 'handoff':
      return t('Handoff')
    case 'claim':
      return t('Claim')
    case 'reply':
      return t('Reply')
    case 'status':
      return t('Status')
    case 'pr':
      return t('PR')
    case 'ci':
      return t('CI')
    case 'merge':
      // A noun on the tag: plain 'Merge' is the button's verb in pt-BR.
      return t('Merged')
    case 'ask':
      return t('Ask')
    default:
      return kind
  }
}

/** Folds a page into what is held: by seq, oldest first, the newest `KEEP`. */
export function mergeEvents(held: CrewEvent[], page: CrewEvent[], keep = KEEP): CrewEvent[] {
  if (page.length === 0) return held
  const bySeq = new Map<number, CrewEvent>()
  for (const e of held) bySeq.set(e.seq, e)
  for (const e of page) bySeq.set(e.seq, e)
  const all = [...bySeq.values()].sort((a, b) => a.seq - b.seq)
  return all.length > keep ? all.slice(all.length - keep) : all
}

export interface CrewFilter {
  mate: string | null
  kind: string | null
}

/** Newest first, narrowed to a mate and a kind. */
export function newestFirst(events: CrewEvent[], f: CrewFilter): CrewEvent[] {
  const out = events.filter((e) => (!f.mate || e.mate_id === f.mate) && (!f.kind || e.kind === f.kind))
  return out.reverse()
}

/** The mates that have events, in the order they first appear. */
export function matesIn(events: CrewEvent[]): string[] {
  const seen = new Set<string>()
  for (const e of events) if (e.mate_id) seen.add(e.mate_id)
  return [...seen]
}

/** The kinds that have events, in `KINDS` order. */
export function kindsIn(events: CrewEvent[]): string[] {
  const seen = new Set(events.map((e) => e.kind))
  const known: string[] = KINDS.filter((k) => seen.has(k))
  return [...known, ...[...seen].filter((k) => !known.includes(k))]
}

/**
 * The newest events of a workspace, kept current: a tail on open, then what
 * follows the newest seq, every few seconds while `on`, and right away when
 * the stream says a handoff, merge or message happened. `crew` is null until
 * the first answer, false when Crew is off there (nothing is polled then).
 */
export function useCrewEvents(bridge: Shell, workspace: number, on = true): { events: CrewEvent[]; crew: boolean | null; error: boolean } {
  const [events, setEvents] = useState<CrewEvent[]>([])
  const [crew, setCrew] = useState<boolean | null>(null)
  const [error, setError] = useState(false)
  const last = useRef(0)
  const tailed = useRef(false)
  useEffect(() => {
    if (!on) return
    let live = true
    let timer: ReturnType<typeof setTimeout> | undefined
    let nudge: ReturnType<typeof setTimeout> | undefined
    let busy = false
    // Crew is off: stop polling until the hook is re-armed.
    let stopped = false
    const poll = async () => {
      if (busy) return
      busy = true
      try {
        if (!tailed.current) {
          const tail = await bridge.api<CrewTail>('GET', `/v1/crew/debug?workspace=${workspace}&tail=${TAIL}`)
          if (!live) return
          setCrew(tail.crew)
          if (!tail.crew) {
            stopped = true
            return
          }
          tailed.current = true
          last.current = tail.last_seq
          setEvents((h) => mergeEvents(h, tail.events))
        } else {
          // A long gap can leave more than a page: read on until it is caught up.
          for (let i = 0; i < 5; i++) {
            const page = await bridge.api<CrewPage>('GET', `/v1/crew/events?workspace=${workspace}&after=${last.current}&limit=${TAIL}`)
            if (!live) return
            last.current = Math.max(last.current, page.cursor)
            setEvents((h) => mergeEvents(h, page.events))
            if (!page.more) break
          }
        }
        setError(false)
      } catch {
        if (live) setError(true)
      } finally {
        busy = false
        if (live && !stopped) {
          clearTimeout(timer)
          timer = setTimeout(() => void poll(), POLL_MS)
        }
      }
    }
    last.current = 0
    tailed.current = false
    setEvents([])
    setCrew(null)
    void poll()
    const off = bridge.onEvent((ev) => {
      if (stopped) return
      if (ev.type !== 'handoff' && ev.type !== 'merge' && ev.type !== 'message') return
      // Messages come in bursts: one poll for the lot.
      clearTimeout(nudge)
      nudge = setTimeout(() => void poll(), 250)
    })
    return () => {
      live = false
      clearTimeout(timer)
      clearTimeout(nudge)
      off()
    }
  }, [bridge, workspace, on])
  return { events, crew, error }
}
