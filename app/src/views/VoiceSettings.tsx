// "Voice & alerts" in the routines and profiles panel: when mates speak,
// in which voices, and which notifications reach you (docs/DESIGN.md,
// "Voice output" and "Notifications").

import { useEffect, useState } from 'react'
import type { Bridge } from '../lib/bridge.ts'
import { Glyph } from '../lib/glyphs.tsx'
import {
  chosenVoice,
  DEFAULT_ALERTS,
  DEFAULT_SPEECH,
  PROVIDERS,
  sampleLine,
  SPEAK_MODES,
  voiceKey,
  withVoice,
  type AlertPrefs,
  type SpeechPrefs,
  type VoiceOption,
} from '../lib/speech.ts'
import { useDaemon } from '../lib/store.ts'
import { t, tn, tx } from '../lib/i18n/index.ts'

const ALERT_ROWS: { key: keyof AlertPrefs; label: string; detail: string }[] = [
  { key: 'replies', label: t('Replies'), detail: t('One per reply, one per group message.') },
  { key: 'asks', label: t('Questions and approvals'), detail: t('Plus one reminder if it waits five minutes.') },
  { key: 'errors', label: t('Problems'), detail: t('A session ended or hit a limit.') },
  { key: 'routines', label: t('Routines'), detail: t('A routine finished, or could not run.') },
  { key: 'notes', label: t('Heads-ups from mates'), detail: t('Time-sensitive notes while they keep working.') },
  { key: 'sound', label: t('Sound'), detail: t('A soft pop, a chime when something needs you.') },
]

/** "Supabase, Tauri\nLIN-42" → one entry per word or phrase. */
export function splitWords(text: string): string[] {
  return text
    .split(/[,\n]/)
    .map((w) => w.trim())
    .filter(Boolean)
}

export function VoiceSettings({ bridge }: { bridge: Bridge }) {
  const state = useDaemon(bridge)
  const [speech, setSpeech] = useState<SpeechPrefs | null>(null)
  const [alerts, setAlerts] = useState<AlertPrefs | null>(null)
  const [voices, setVoices] = useState<VoiceOption[]>([])
  const [assigned, setAssigned] = useState<Map<string, string | null>>(new Map())
  const [keys, setKeys] = useState<Record<string, boolean>>({})
  const [keyDraft, setKeyDraft] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const [words, setWords] = useState('')

  const fail = (e: unknown) => setError(String((e as Error).message ?? e))

  useEffect(() => {
    bridge.speechPrefs().then(setSpeech).catch(() => setSpeech(DEFAULT_SPEECH))
    bridge.alertPrefs().then(setAlerts).catch(() => setAlerts(DEFAULT_ALERTS))
    bridge.speechKeys().then(setKeys).catch(() => {})
    bridge.voiceWords().then((w) => setWords(w.join(', '))).catch(() => {})
    return bridge.onSpeech((ev) => {
      if (ev.kind === 'prefs') setSpeech(ev.prefs)
      if (ev.kind === 'error') setError(ev.message)
    })
  }, [bridge])

  const provider = speech?.provider
  useEffect(() => {
    if (!provider) return
    setVoices([])
    bridge.speechVoices().then(setVoices).catch(fail)
  }, [bridge, provider, keys[provider ?? ''] ?? false])

  const ids = state.mates.map((c) => `${c.id}:${c.name}`).join(',')
  useEffect(() => {
    bridge
      .speechAssigned()
      .then((a) => setAssigned(new Map(a)))
      .catch(() => {})
  }, [bridge, ids, speech])

  if (!speech || !alerts) return <div className="manage-body" />

  const saveSpeech = (next: SpeechPrefs) => {
    setError(null)
    setSpeech(next)
    bridge.speechSetPrefs(next).catch(fail)
  }
  const saveAlerts = (next: AlertPrefs) => {
    setError(null)
    setAlerts(next)
    bridge.alertSetPrefs(next).catch(fail)
  }
  const cloud = PROVIDERS.find((p) => p.id === speech.provider)?.cloud ?? false
  const needsKey = speech.provider !== 'system' && !keys[speech.provider]
  const nameOf = (id: string) => voices.find((v) => v.id === id)?.name ?? id

  return (
    <div className="manage-body voice-settings">
      <section>
        <h3>{t('Speak replies')}</h3>
        <div className="seg wide" role="radiogroup" aria-label={t('When mates speak')}>
          {SPEAK_MODES.map((m) => (
            <button
              key={m.mode}
              role="radio"
              aria-checked={speech.mode === m.mode}
              className={speech.mode === m.mode ? 'on' : ''}
              onClick={() => saveSpeech({ ...speech, mode: m.mode })}
            >
              {m.label}
            </button>
          ))}
        </div>
        <small className="dim">{SPEAK_MODES.find((m) => m.mode === speech.mode)?.detail}</small>
      </section>

      <section>
        <h3>{t('Voices')}</h3>
        <div className="voice-row">
          <div className="seg" role="radiogroup" aria-label={t('Voice provider')}>
            {PROVIDERS.map((p) => (
              <button
                key={p.id}
                role="radio"
                aria-checked={speech.provider === p.id}
                className={speech.provider === p.id ? 'on' : ''}
                onClick={() => saveSpeech({ ...speech, provider: p.id })}
              >
                {p.label}
              </button>
            ))}
          </div>
          {speech.provider === 'system' && (
            <label className="rate">
              <span className="dim">{t('Speed')}</span>
              <input
                type="range"
                min={120}
                max={320}
                step={5}
                value={speech.rate}
                onChange={(e) => setSpeech({ ...speech, rate: Number(e.target.value) })}
                onPointerUp={() => saveSpeech(speech)}
                onKeyUp={() => saveSpeech(speech)}
                aria-label={t('Speaking speed, words per minute')}
              />
            </label>
          )}
        </div>
        {speech.provider === 'system' ? (
          <small className="dim">
            {t('Spoken on this Mac; nothing leaves it. For better voices, download a Premium or Enhanced voice in System Settings › Accessibility › Spoken Content, and ttyl picks it up.')}
          </small>
        ) : (
          <>
            <small className="key-hint">
              {tx('Replies that are read aloud are sent to {provider} to make the audio. If it fails, a Mac voice reads it instead.', {
                provider: PROVIDERS.find((p) => p.id === speech.provider)?.label,
              })}
            </small>
            <form
              className="key-row"
              onSubmit={(e) => {
                e.preventDefault()
                const p = speech.provider as 'openai' | 'elevenlabs'
                bridge
                  .speechSetKey(p, keyDraft)
                  .then(() => {
                    setKeyDraft('')
                    setKeys({ ...keys, [p]: keyDraft.trim().length > 0 })
                    setNote(keyDraft.trim() ? t('Key saved in your Keychain.') : t('Key removed.'))
                  })
                  .catch(fail)
              }}
            >
              <input
                type="password"
                value={keyDraft}
                onChange={(e) => setKeyDraft(e.target.value)}
                placeholder={keys[speech.provider] ? t('Key saved in Keychain. Paste to replace') : t('Paste an API key')}
                aria-label={t('API key')}
                autoComplete="off"
              />
              <button className="btn" type="submit">
                {keyDraft.trim() || !keys[speech.provider] ? t('Save key') : t('Remove key')}
              </button>
            </form>
          </>
        )}
        {needsKey ? null : (
          <ul className="voice-list">
            {state.mates.length === 0 && <li className="dim">{t('Open a mate to pick its voice.')}</li>}
            {state.mates.map((c) => {
              const key = voiceKey(c.name, c.slot)
              const chosen = chosenVoice(speech, key)
              const current = chosen ?? assigned.get(c.id) ?? null
              return (
                <li key={c.id}>
                  <Glyph slot={c.slot} size={18} />
                  <span className="who">{c.name ?? `#${c.number}`}</span>
                  <select
                    value={chosen ?? ''}
                    onChange={(e) => saveSpeech(withVoice(speech, key, e.target.value || null))}
                    aria-label={t('Voice for {name}', { name: c.name ?? `#${c.number}` })}
                  >
                    <option value="">{current ? t('Default ({voice})', { voice: nameOf(current) }) : t('Default')}</option>
                    {voices.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.name}
                      </option>
                    ))}
                  </select>
                  <button
                    className="btn"
                    title={t('Hear it')}
                    onClick={() => bridge.speechPreview(current, sampleLine(c.name, c.number)).catch(fail)}
                  >
                    ▶
                  </button>
                </li>
              )
            })}
          </ul>
        )}
        <small className="dim">
          {t('Push-to-talk, or Stop speaking in the menu bar, cuts a mate off. Open mic ignores the speakers while one talks.')}
        </small>
      </section>

      <section>
        <h3>{t('Words to listen for')}</h3>
        <textarea
          className="voice-words"
          rows={3}
          value={words}
          placeholder="Supabase, Tauri, LIN-42"
          aria-label={t('Words to listen for, separated by commas')}
          onChange={(e) => setWords(e.target.value)}
          onBlur={() =>
            bridge
              .voiceSetWords(splitWords(words))
              .then((w) => (setWords(w.join(', ')), setNote(w.length ? tn(w.length, 'Listening for {n} word.', 'Listening for {n} words.') : null)))
              .catch(fail)
          }
        />
        <small className="dim">
          {t("Names and terms speech recognition should spell your way, separated by commas. Your mates' names are always included, so saying \"pam, …\" reaches pam. Everything stays on this Mac.")}
        </small>
      </section>

      <section>
        <div className="alerts-head">
          <h3>{t('Notifications')}</h3>
          <label className="switch" title={alerts.enabled ? t('On') : t('Off')}>
            <input
              type="checkbox"
              checked={alerts.enabled}
              onChange={(e) => saveAlerts({ ...alerts, enabled: e.target.checked })}
              aria-label={t('Notifications')}
            />
            <span />
          </label>
        </div>
        <small className="dim">{t("Never while that mate's box is on screen. Click one to open the box.")}</small>
        <ul className="alert-list">
          {ALERT_ROWS.map((r) => (
            <li key={r.key} className={alerts.enabled ? '' : 'off'}>
              <div className="main">
                <span>{r.label}</span>
                <small className="dim">{r.detail}</small>
              </div>
              <label className="switch">
                <input
                  type="checkbox"
                  disabled={!alerts.enabled}
                  checked={alerts[r.key]}
                  onChange={(e) => saveAlerts({ ...alerts, [r.key]: e.target.checked })}
                  aria-label={r.label}
                />
                <span />
              </label>
            </li>
          ))}
        </ul>
        <footer>
          {note && <span className="dim note">{note}</span>}
          <button
            className="btn"
            disabled={!alerts.enabled}
            onClick={() =>
              bridge
                .alertTest()
                .then(() => setNote(t('Sent. If nothing showed up, allow ttyl in System Settings › Notifications.')))
                .catch(fail)
            }
          >
            {t('Send a test')}
          </button>
        </footer>
      </section>
      {error && <div className="manage-error">{error}</div>}
    </div>
  )
}
