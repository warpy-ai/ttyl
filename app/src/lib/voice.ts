// Voice input on the UI side: what to do with a finished transcript. Audio
// capture and Whisper live in the shell (src-tauri/src/voice.rs); routing
// uses the same rules as typing plus the voice-only ones in routing.ts.
// The rules here follow docs/DESIGN.md ("Voice"). Pure, so they are tested.

import { route, type Route, type Target } from './routing.ts'
import type { MateView } from './types.ts'

export type VoiceMode = 'off' | 'push_to_talk' | 'open_mic'

export type VoiceEvent =
  | { kind: 'state'; mode: VoiceMode; live: boolean }
  | { kind: 'level'; level: number }
  | { kind: 'partial'; text: string }
  | { kind: 'final'; text: string; mode: VoiceMode }
  | { kind: 'model'; progress: number }
  | { kind: 'error'; message: string }

/** Push-to-talk waits this long after release before sending. */
export const SEND_WINDOW_MS = 600
/** In open mic, a mate you just addressed keeps listening this long. */
export const FOLLOW_UP_MS = 20_000
/** Unaddressed open-mic speech fades from the review tray after this. */
export const REVIEW_TTL_MS = 30_000

export interface FollowUp {
  mateId: string
  until: number
}

export type Decision =
  /** Put the text in the bar and send it after the send window. */
  | { kind: 'countdown'; route: Route }
  /** Send at once (open mic: the utterance's end was the send window). */
  | { kind: 'send'; route: Route; followUp: FollowUp | null }
  /** Nobody was named: hold it in the review tray. */
  | { kind: 'review' }
  | { kind: 'ignore' }

/**
 * Decides what a final transcript does.
 *
 * Push-to-talk is deliberate, so it routes like typing (sticky target, then
 * a new mate). Open mic only acts on speech that names a mate, or that
 * falls inside the follow-up window of the last one it addressed; anything
 * else goes to the review tray and never starts a mate.
 */
export function decide(
  text: string,
  mode: VoiceMode,
  open: MateView[],
  sticky: Target[],
  followUp: FollowUp | null,
  now: number,
  /** In a call, open-mic speech that names no mate goes to every mate in it, like typed text. */
  inCall = false,
): Decision {
  if (!text.trim()) return { kind: 'ignore' }
  if (mode !== 'open_mic') {
    return { kind: 'countdown', route: route(text, open, sticky, { voice: true }) }
  }
  const r = route(text, open, [], { voice: true })
  const addressed = r.source === 'mention' || r.source === 'leading'
  if (addressed) {
    if (!r.text.trim()) return { kind: 'ignore' }
    const only = r.targets.length === 1 && r.targets[0]!.kind === 'mate' ? r.targets[0]!.id : null
    return { kind: 'send', route: r, followUp: only && !inCall ? { mateId: only, until: now + FOLLOW_UP_MS } : null }
  }
  if (inCall) return { kind: 'send', route: { targets: [], text: r.text, source: 'none', prefixLength: 0 }, followUp: null }
  if (followUp && now < followUp.until && open.some((c) => c.id === followUp.mateId)) {
    return {
      kind: 'send',
      route: { targets: [{ kind: 'mate', id: followUp.mateId }], text: r.text, source: 'sticky', prefixLength: 0 },
      followUp: { mateId: followUp.mateId, until: now + FOLLOW_UP_MS },
    }
  }
  return { kind: 'review' }
}

export interface ReviewItem {
  id: number
  text: string
  at: number
}

/** Drops review chips older than the TTL; keeps the newest five. */
export function pruneReview(items: ReviewItem[], now: number): ReviewItem[] {
  return items.filter((i) => now - i.at < REVIEW_TTL_MS).slice(-5)
}

/** The level meter's bar heights (0–1) from recent RMS levels. */
export function meter(levels: number[], bars = 24): number[] {
  const recent = levels.slice(-bars)
  const pad = Array(Math.max(0, bars - recent.length)).fill(0) as number[]
  // Speech RMS sits around 0.02–0.2; a square root spreads it out.
  return [...pad, ...recent].map((l) => Math.min(1, Math.sqrt(Math.max(0, l) * 8)))
}
