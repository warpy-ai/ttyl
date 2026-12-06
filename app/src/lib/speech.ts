// Voice output and notification settings, as the shell stores them.
// Mirrors crates/ttyl-desk (speech.rs and alerts.rs).

import { t } from './i18n/index.ts'

/** When replies are read aloud. */
export type SpeakMode = 'off' | 'conversation' | 'short' | 'always'
export type SpeechProvider = 'system' | 'openai' | 'elevenlabs'

export interface SpeechPrefs {
  mode: SpeakMode
  provider: SpeechProvider
  /** Words per minute for Mac voices, 120 to 320. */
  rate: number
  /** Chosen voices by `voiceKey`, as `provider:voice`. */
  voices: Record<string, string>
}

export interface AlertPrefs {
  enabled: boolean
  replies: boolean
  asks: boolean
  errors: boolean
  routines: boolean
  notes: boolean
  sound: boolean
}

/** One kind of notification, or their sound. */
export type AlertKey = Exclude<keyof AlertPrefs, 'enabled'>

/** Whether a kind reaches you. Older settings could switch every one off at once, and that switch wins. */
export function alertOn(p: AlertPrefs, k: AlertKey): boolean {
  return p.enabled && p[k]
}

/** Turns one kind on or off. Turning one on after everything was switched off leaves the others off. */
export function withAlert(p: AlertPrefs, k: AlertKey, on: boolean): AlertPrefs {
  if (p.enabled) return { ...p, [k]: on }
  return { enabled: true, replies: false, asks: false, errors: false, routines: false, notes: false, sound: false, [k]: on }
}

export interface VoiceOption {
  id: string
  name: string
}

export type SpeechEvent =
  | { kind: 'speaking'; mate_id: string | null }
  | { kind: 'idle' }
  | { kind: 'prefs'; prefs: SpeechPrefs }
  | { kind: 'error'; message: string }

export const DEFAULT_SPEECH: SpeechPrefs = { mode: 'conversation', provider: 'system', rate: 195, voices: {} }
export const DEFAULT_ALERTS: AlertPrefs = {
  enabled: true,
  replies: true,
  asks: true,
  errors: true,
  routines: true,
  notes: true,
  sound: true,
}

export const SPEAK_MODES: { mode: SpeakMode; label: string; detail: string }[] = [
  { mode: 'off', label: t('Off'), detail: t('Mates stay quiet. "Read aloud" in a box still works.') },
  { mode: 'conversation', label: t('When I talk'), detail: t('Talk to a mate and it talks back. Type, and it stays quiet.') },
  { mode: 'short', label: t('Short'), detail: t('A sentence or two of every reply to you. Routines stay quiet.') },
  { mode: 'always', label: t('Everything'), detail: t('Every reply, routines included, up to about a minute.') },
]

export const PROVIDERS: { id: SpeechProvider; label: string; cloud: boolean }[] = [
  { id: 'system', label: t('Mac voices'), cloud: false },
  { id: 'openai', label: 'OpenAI', cloud: true },
  { id: 'elevenlabs', label: 'ElevenLabs', cloud: true },
]

/** Settings key for a mate's voice: its name, or its identity slot. */
export function voiceKey(name: string | null, slot: number): string {
  return name ? name.toLowerCase() : `slot:${slot}`
}

/** Sets or clears one mate's voice, keeping choices for other providers. */
export function withVoice(prefs: SpeechPrefs, key: string, voice: string | null): SpeechPrefs {
  const voices = { ...prefs.voices }
  if (voice) voices[key] = `${prefs.provider}:${voice}`
  else delete voices[key]
  return { ...prefs, voices }
}

/** The voice chosen for a key under the current provider, if any. */
export function chosenVoice(prefs: SpeechPrefs, key: string): string | null {
  const v = prefs.voices[key]
  if (!v) return null
  const i = v.indexOf(':')
  return v.slice(0, i) === prefs.provider ? v.slice(i + 1) : null
}

/** A line each voice says when previewed. */
export function sampleLine(name: string | null, number: number): string {
  const who = name ?? t('number {n}', { n: number })
  return t("Hi, I'm {who}. Tell me what you need and I'll get on it.", { who })
}
