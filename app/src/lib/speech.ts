// Voice output and notification settings, as the shell stores them.
// Mirrors crates/clippy-desk (speech.rs and alerts.rs).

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

export interface VoiceOption {
  id: string
  name: string
}

export type SpeechEvent =
  | { kind: 'speaking'; clippy_id: string | null }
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
  { mode: 'off', label: 'Off', detail: 'Clippys stay quiet. "Read aloud" in a box still works.' },
  { mode: 'conversation', label: 'When I talk', detail: 'Talk to a clippy and it talks back. Type, and it stays quiet.' },
  { mode: 'short', label: 'Short', detail: 'A sentence or two of every reply to you. Routines stay quiet.' },
  { mode: 'always', label: 'Everything', detail: 'Every reply, routines included, up to about a minute.' },
]

export const PROVIDERS: { id: SpeechProvider; label: string; cloud: boolean }[] = [
  { id: 'system', label: 'Mac voices', cloud: false },
  { id: 'openai', label: 'OpenAI', cloud: true },
  { id: 'elevenlabs', label: 'ElevenLabs', cloud: true },
]

/** Settings key for a clippy's voice: its name, or its identity slot. */
export function voiceKey(name: string | null, slot: number): string {
  return name ? name.toLowerCase() : `slot:${slot}`
}

/** Sets or clears one clippy's voice, keeping choices for other providers. */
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
  const who = name ?? `number ${number}`
  return `Hi, I'm ${who}. Tell me what you need and I'll get on it.`
}
