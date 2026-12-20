// The mic on a panel's line: a hold (or a click on, a click off) records
// through the bar's push to talk (bridge.voicePtt), and the transcript lands
// in the line of the panel that started it, not through the bar's routing.
// One store for the window, since there is one microphone.

import { useSyncExternalStore } from 'react'
import type { Bridge } from './bridge.ts'
import type { VoiceMode } from './voice.ts'

/** A press shorter than this is a click: the mic stays on until the next one. */
export const TAP_MS = 300
/** Silence transcribes to nothing and may never send a final (as in the bar). */
const SILENT_MS = 8000

export type Hearing = { owner: string; phase: 'listening' | 'transcribing'; partial: string; level: number }
/** What a panel heard: `n` tells one transcript from the next. */
export type Heard = { owner: string; text: string; n: number }
export type PanelVoice = { mode: VoiceMode; hearing: Hearing | null; heard: Heard | null; error: { owner: string; message: string } | null }

type Mic = Pick<Bridge, 'voicePtt'>

let snap: PanelVoice = { mode: 'off', hearing: null, heard: null, error: null }
/** The panel the next transcript belongs to. Kept a moment past the final, so the bar's own listener leaves it alone too. */
let owner: string | null = null
/** Esc while it listened: the transcript still comes, and goes nowhere. */
let dropped = false
let downAt = 0
let silent: ReturnType<typeof setTimeout> | null = null
let release: ReturnType<typeof setTimeout> | null = null
const listeners = new Set<() => void>()
const wired = new WeakSet<object>()

const set = (next: Partial<PanelVoice>) => {
  snap = { ...snap, ...next }
  listeners.forEach((l) => l())
}
const subscribe = (l: () => void) => (listeners.add(l), () => void listeners.delete(l))
const clearTimers = () => {
  if (silent) clearTimeout(silent)
  if (release) clearTimeout(release)
  silent = release = null
}
const letGo = () => {
  clearTimers()
  release = setTimeout(() => ((owner = null), (dropped = false)), 500)
}

/** Listens to the shell's voice events, once per bridge. */
function wire(bridge: Partial<Pick<Bridge, 'voiceState' | 'onVoice'>>) {
  if (wired.has(bridge)) return
  wired.add(bridge)
  Promise.resolve()
    .then(() => bridge.voiceState?.())
    .then((s) => s && set({ mode: s.mode }), () => {})
  bridge.onVoice?.((ev) => {
    if (ev.kind === 'state') return set({ mode: ev.mode })
    const h = snap.hearing
    if (!owner) return
    if (ev.kind === 'level') return h && set({ hearing: { ...h, level: ev.level } })
    if (ev.kind === 'partial') return h && set({ hearing: { ...h, partial: ev.text } })
    if (ev.kind === 'error') return (letGo(), set({ hearing: null, error: dropped ? null : { owner, message: ev.message } }))
    if (ev.kind === 'final') {
      const text = ev.text.trim()
      const to = owner
      const keep = !dropped && text
      letGo()
      set({ hearing: null, heard: keep ? { owner: to, text, n: (snap.heard?.n ?? 0) + 1 } : snap.heard })
    }
  })
}

/** True while a panel's mic has the microphone: the bar leaves that transcript alone. */
export const panelHolds = () => owner !== null

const stop = (bridge: Mic) => {
  const h = snap.hearing
  if (!h) return
  set({ hearing: { ...h, phase: 'transcribing' } })
  silent = setTimeout(() => (letGo(), set({ hearing: null })), SILENT_MS)
  void bridge.voicePtt(false).catch(() => {})
}

/** The mic pressed on `id`'s panel: starts listening, or stops what a click started. */
export function micDown(bridge: Mic, id: string) {
  const h = snap.hearing
  if (h?.owner === id && h.phase === 'listening') return stop(bridge)
  if (h) return
  clearTimers()
  owner = id
  dropped = false
  downAt = Date.now()
  set({ hearing: { owner: id, phase: 'listening', partial: '', level: 0 }, error: null })
  bridge.voicePtt(true).catch((e) => (letGo(), set({ hearing: null, error: { owner: id, message: String((e as Error).message ?? e) } })))
}

/** The mic let go: a hold ends there; a click leaves it listening until the next. */
export function micUp(bridge: Mic, id: string) {
  const h = snap.hearing
  if (h?.owner === id && h.phase === 'listening' && Date.now() - downAt >= TAP_MS) stop(bridge)
}

/** Esc while it listens or transcribes: nothing lands in the line. False when `id` isn't hearing. */
export function micCancel(bridge: Mic, id: string): boolean {
  const h = snap.hearing
  if (h?.owner !== id) return false
  dropped = true
  clearTimers()
  set({ hearing: null })
  if (h.phase === 'listening') void bridge.voicePtt(false).catch(() => {})
  silent = setTimeout(letGo, SILENT_MS)
  return true
}

/** The store as a panel reads it. */
export function usePanelVoice(bridge: Partial<Pick<Bridge, 'voiceState' | 'onVoice'>>): PanelVoice {
  wire(bridge)
  return useSyncExternalStore(subscribe, () => snap)
}

/** For tests: no panel has the mic. */
export function forgetPanelVoice() {
  clearTimers()
  owner = null
  dropped = false
  snap = { mode: 'off', hearing: null, heard: null, error: null }
}
