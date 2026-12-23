// Settings → Voice & alerts: which notifications reach you, their sound,
// when mates speak and in which voices, and the words dictation listens for
// (docs/DESIGN.md, "Voice output" and "Notifications").

import { useEffect, useState } from 'react'
import type { Bridge } from '../lib/bridge.ts'
import type { VoiceMode } from '../lib/voice.ts'
import { Glyph, tintVar } from '../lib/glyphs.tsx'
import {
  alertOn,
  chosenVoice,
  DEFAULT_ALERTS,
  DEFAULT_SPEECH,
  PROVIDERS,
  sampleLine,
  SPEAK_MODES,
  voiceKey,
  withAlert,
  withVoice,
  type AlertKey,
  type AlertPrefs,
  type SpeechPrefs,
  type SpeechProvider,
  type VoiceOption,
} from '../lib/speech.ts'
import { useDaemon } from '../lib/store.ts'
import { Card, Menu, Page, Row, Section, Seg, Switch } from '../components/SettingsKit.tsx'
import { t, tn } from '../lib/i18n/index.ts'

const ALERT_ROWS: { key: Exclude<AlertKey, 'sound'>; label: string; detail: string }[] = [
  { key: 'replies', label: t('Replies'), detail: t('One per reply, one per group message.') },
  { key: 'asks', label: t('Questions and approvals'), detail: t('Plus one reminder if it waits five minutes.') },
  { key: 'errors', label: t('Problems'), detail: t('A session ended or hit a limit.') },
  { key: 'routines', label: t('Routines'), detail: t('A routine finished, or could not run.') },
  { key: 'notes', label: t('Heads-ups from mates'), detail: t('Time-sensitive notes while they keep working.') },
]

/**
 * What the mic in a panel's corner and the push-to-talk hotkey do. The mic's
 * own tooltip sends the owner here, so this is where it has to be (#1047).
 */
const DICTATION_MODES: { mode: VoiceMode; label: string }[] = [
  { mode: 'off', label: t('Off') },
  { mode: 'push_to_talk', label: t('Push to talk') },
  { mode: 'open_mic', label: t('Open mic') },
]

/** Words per minute a Mac voice can speak at. */
const RATE = { min: 120, max: 320 }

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
  const [rate, setRate] = useState('')
  const [dictation, setDictation] = useState<VoiceMode | null>(null)
  const [choosing, setChoosing] = useState(false)

  const fail = (e: unknown) => setError(String((e as Error).message ?? e))

  useEffect(() => {
    bridge.speechPrefs().then(setSpeech).catch(() => setSpeech(DEFAULT_SPEECH))
    bridge.alertPrefs().then(setAlerts).catch(() => setAlerts(DEFAULT_ALERTS))
    bridge.speechKeys().then(setKeys).catch(() => {})
    bridge.voiceWords().then((w) => setWords(w.join(', '))).catch(() => {})
    bridge.voiceState().then((v) => setDictation(v.mode)).catch(() => {})
    const offSpeech = bridge.onSpeech((ev) => {
      if (ev.kind === 'prefs') setSpeech(ev.prefs)
      if (ev.kind === 'error') setError(ev.message)
    })
    // The menu bar's Voice submenu and the open-mic shortcut set the same mode,
    // so follow the shell rather than letting this row go stale.
    const offVoice = bridge.onVoice((ev) => {
      if (ev.kind === 'state') setDictation(ev.mode)
      if (ev.kind === 'error') setError(ev.message)
    })
    return () => (offSpeech(), offVoice())
  }, [bridge])

  const provider = speech?.provider
  useEffect(() => {
    if (!provider) return
    setVoices([])
    bridge.speechVoices().then(setVoices).catch(fail)
  }, [bridge, provider, keys[provider ?? ''] ?? false])

  useEffect(() => {
    if (speech) setRate(String(speech.rate))
  }, [speech?.rate])

  const ids = state.mates.map((c) => `${c.id}:${c.name}`).join(',')
  useEffect(() => {
    bridge
      .speechAssigned()
      .then((a) => setAssigned(new Map(a)))
      .catch(() => {})
  }, [bridge, ids, speech])

  if (!speech || !alerts) return <Page title={t('Voice & alerts')}>{null}</Page>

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
  const saveRate = () => {
    const n = Math.round(Number(rate))
    if (!Number.isFinite(n) || rate.trim() === '') return setRate(String(speech.rate))
    const clamped = Math.min(RATE.max, Math.max(RATE.min, n))
    setRate(String(clamped))
    if (clamped !== speech.rate) saveSpeech({ ...speech, rate: clamped })
  }
  const cloud = PROVIDERS.find((p) => p.id === speech.provider)
  const needsKey = speech.provider !== 'system' && !keys[speech.provider]
  const nameOf = (id: string) => voices.find((v) => v.id === id)?.name ?? id

  return (
    <Page
      title={t('Voice & alerts')}
      actions={
        <button
          type="button"
          className="btn"
          onClick={() =>
            bridge
              .alertTest()
              .then(() => setNote(t('Sent. If nothing showed up, allow ttyl in System Settings › Notifications.')))
              .catch(fail)
          }
        >
          {t('Send a test')}
        </button>
      }
    >
      {error && <p className="set-error">{error}</p>}
      {note && (
        <p className="set-note" role="status">
          {note}
        </p>
      )}
      <Section title={t('Notifications')}>
        <Card>
          {ALERT_ROWS.map((r) => (
            <Row key={r.key} title={r.label} hint={r.detail}>
              <Switch on={alertOn(alerts, r.key)} onChange={(on) => saveAlerts(withAlert(alerts, r.key, on))} label={r.label} />
            </Row>
          ))}
        </Card>
      </Section>

      <Section title={t('Sound')}>
        <Card>
          <Row title={t('Sound')} hint={t('A soft pop, a chime when something needs you.')}>
            <Switch on={alertOn(alerts, 'sound')} onChange={(on) => saveAlerts(withAlert(alerts, 'sound', on))} label={t('Sound')} />
          </Row>
        </Card>
      </Section>

      <Section title={t('Voice')}>
        <Card>
          <Row title={t('Speak replies')} hint={t('When mates speak')}>
            <Seg
              value={speech.mode}
              label={t('When mates speak')}
              options={SPEAK_MODES.map((m) => ({ value: m.mode, label: m.label }))}
              onChange={(mode) => saveSpeech({ ...speech, mode })}
            />
          </Row>
          <Row
            title={t('Voice provider')}
            className="set-voice-provider"
            hint={
              cloud?.cloud
                ? t('Replies that are read aloud are sent to {provider} to make the audio. If it fails, a Mac voice reads it instead.', {
                    provider: cloud.label,
                  })
                : t('Spoken on this Mac; nothing leaves it.')
            }
          >
            <Menu
              value={speech.provider}
              label={t('Voice provider')}
              options={PROVIDERS.map((p) => ({ value: p.id, label: p.label }))}
              onChange={(p: SpeechProvider) => saveSpeech({ ...speech, provider: p })}
            />
          </Row>
          {speech.provider !== 'system' && (
            <Row title={t('API key')} hint={keys[speech.provider] ? t('Key saved in your Keychain.') : t('Paste an API key')}>
              <form
                className="set-voice-key"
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
            </Row>
          )}
          {speech.provider === 'system' && (
            <Row title={t('Speed')} hint={t('Speaking speed, words per minute')}>
              <input
                className="mono set-voice-rate"
                type="number"
                inputMode="numeric"
                min={RATE.min}
                max={RATE.max}
                step={5}
                value={rate}
                onChange={(e) => setRate(e.target.value)}
                onBlur={saveRate}
                onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
                aria-label={t('Speaking speed, words per minute')}
              />
            </Row>
          )}
          <Row title={t('Voices')} hint={t('Each mate can have its own.')}>
            <button type="button" className="btn" aria-expanded={choosing} disabled={needsKey} onClick={() => setChoosing(!choosing)}>
              {choosing ? t('Hide') : t('Choose…')}
            </button>
          </Row>
          {choosing && !needsKey && (
            <>
              {state.mates.length === 0 && <Row hint={t('Open a mate to pick its voice.')} />}
              {state.mates.map((c) => {
                const key = voiceKey(c.name, c.slot)
                const chosen = chosenVoice(speech, key)
                const current = chosen ?? assigned.get(c.id) ?? null
                const name = c.name ?? `#${c.number}`
                return (
                  <div key={c.id} className="set-row set-voice-mate">
                    <span className="mate-tile" style={{ '--t': tintVar(c.slot) } as React.CSSProperties} aria-hidden>
                      <Glyph slot={c.slot} />
                    </span>
                    <span className="set-l">
                      <b>{name}</b>
                    </span>
                    <Menu
                      value={chosen ?? ''}
                      label={t('Voice for {name}', { name })}
                      options={[
                        { value: '', label: current ? t('Default ({voice})', { voice: nameOf(current) }) : t('Default') },
                        ...voices.map((v) => ({ value: v.id, label: v.name })),
                      ]}
                      onChange={(v) => saveSpeech(withVoice(speech, key, v || null))}
                    />
                    <button
                      type="button"
                      className="btn"
                      title={t('Hear it')}
                      aria-label={t('Hear it')}
                      onClick={() => bridge.speechPreview(current, sampleLine(c.name, c.number)).catch(fail)}
                    >
                      ▶
                    </button>
                  </div>
                )
              })}
              {speech.provider === 'system' && (
                <Row hint={t('For better voices, download a Premium or Enhanced voice in System Settings › Accessibility › Spoken Content, and ttyl picks it up.')} />
              )}
            </>
          )}
          <Row
            title={t('Dictation')}
            className="set-voice-dictation"
            hint={t('What the mic in a panel\u2019s corner and the hold-to-talk shortcut do. Off records nothing, anywhere. Speech stays on this Mac.')}
          >
            <Seg
              value={dictation ?? 'off'}
              label={t('Dictation')}
              options={DICTATION_MODES.map((m) => ({ value: m.mode, label: m.label }))}
              onChange={(mode) => {
                // Show the choice at once; the shell's own state event corrects
                // it if the model cannot load.
                setDictation(mode)
                bridge.voiceSetMode(mode).catch(fail)
              }}
            />
          </Row>
          <Row
            title={t('Words to listen for')}
            hint={t("Names and terms speech recognition should spell your way, separated by commas. Your mates' names are always included, so saying \"pam, …\" reaches pam. Everything stays on this Mac.")}
            className="set-voice-words"
          >
            <input
              type="text"
              value={words}
              placeholder="Supabase, Tauri, LIN-42"
              aria-label={t('Words to listen for, separated by commas')}
              spellCheck={false}
              onChange={(e) => setWords(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
              onBlur={() =>
                bridge
                  .voiceSetWords(splitWords(words))
                  .then((w) => (setWords(w.join(', ')), setNote(w.length ? tn(w.length, 'Listening for {n} word.', 'Listening for {n} words.') : null)))
                  .catch(fail)
              }
            />
          </Row>
        </Card>
      </Section>
    </Page>
  )
}
