// The call (docs/DESKTOP-REDESIGN.md, C2): `@call` turns the workspace into
// a call, shown in place of the boxes. One seat per mate of the workspace
// plus you, and the dithered voice wave on the seat that is talking. You
// talk on open mic, routed as open mic routes (lib/voice.ts); mates answer
// one at a time through the shell's speech queue. Leave (or Esc) puts the
// boxes back, and the mic back off if the call turned it on.

import { useEffect, useRef, useState } from 'react'
import { Mic, MicOff, PhoneOff, User } from 'lucide-react'
import type { Bridge } from '../lib/bridge.ts'
import { t, tn } from '../lib/i18n/index.ts'
import { statusLabel } from '../lib/status.ts'
import { label } from '../lib/store.ts'
import type { MateView } from '../lib/types.ts'
import { meter, type VoiceMode } from '../lib/voice.ts'
import { Tile } from '../components/Tile.tsx'
import { VoiceWave } from '../components/VoiceWave.tsx'

/** Your level (lib/voice.ts `meter`) that counts as talking rather than the room. */
const TALK_LEVEL = 0.3
/** Your seat keeps the wave this long after your voice drops, so it holds between words. */
export const TALK_HOLD_MS = 600
/** Mate speech carries no level, so a mate's wave runs at this one. */
const MATE_LEVEL = { current: 0.6 }

/** A transcript line: what you said, or a mate's reply (`mate`). */
interface Line {
  id: string
  mate: MateView | null
  text: string
}

interface Props {
  bridge: Bridge
  /** The workspace's roster, in Mod-key order. */
  mates: MateView[]
  workspace: number
  /** The workspace's name, for the header. */
  name: string
  style: React.CSSProperties
}

export function Call({ bridge, mates, workspace, name, style }: Props) {
  const [since] = useState(Date.now)
  const [speaking, setSpeaking] = useState<string | null>(null)
  const [live, setLive] = useState(false)
  const [talking, setTalking] = useState(false)
  const level = useRef(0)
  const [partial, setPartial] = useState('')
  const [lines, setLines] = useState<Line[]>([])
  const [error, setError] = useState<string | null>(null)
  const roster = useRef(mates)
  roster.current = mates

  // Joining turns the mic on. Leaving puts back the mode from before, only
  // if joining turned the mic on and once that has landed: a mic you muted
  // in the call stays off.
  useEffect(() => {
    let left = false
    const restore = bridge.voiceState().then(
      async (s): Promise<VoiceMode | null> => {
        if (left) return null
        setLive(s.live)
        if (s.mode === 'open_mic') return null
        try {
          await bridge.voiceSetMode('open_mic')
          return s.mode
        } catch (e) {
          setError(String(e))
          return null
        }
      },
      () => null,
    )
    return () => {
      left = true
      void restore.then((mode) => mode && bridge.voiceSetMode(mode)).catch(() => {})
    }
  }, [bridge])

  useEffect(() => {
    let hold: ReturnType<typeof setTimeout> | undefined
    const off = bridge.onVoice((ev) => {
      if (ev.kind === 'state') {
        setLive(ev.live)
        if (ev.live) setError(null)
      } else if (ev.kind === 'level') {
        level.current = meter([ev.level], 1)[0]!
        if (level.current < TALK_LEVEL) return
        setTalking(true)
        clearTimeout(hold)
        hold = setTimeout(() => setTalking(false), TALK_HOLD_MS)
      } else if (ev.kind === 'partial') {
        setPartial(ev.text)
      } else if (ev.kind === 'final') {
        setPartial('')
        const text = ev.text.trim()
        if (text) setLines((ls) => [...ls, { id: `you:${ls.length}`, mate: null, text }])
      }
    })
    return () => (off(), clearTimeout(hold))
  }, [bridge])

  useEffect(
    () =>
      bridge.onSpeech((ev) => {
        if (ev.kind === 'speaking') setSpeaking(ev.mate_id)
        else if (ev.kind === 'idle') setSpeaking(null)
      }),
    [bridge],
  )

  // Each reply a mate of the call sends while it is on, in its spoken words when it has them.
  useEffect(
    () =>
      bridge.onEvent((ev) => {
        if (ev.type !== 'message') return
        const m = ev.message
        const mate = roster.current.find((c) => c.id === m.mate_id)
        if (!mate || m.role !== 'mate' || m.wrap_up || m.search || m.artifact || m.created_at < since) return
        const text = (m.speak ?? m.text).trim()
        if (!text) return
        setLines((ls) => (ls.some((l) => l.id === m.id) ? ls.map((l) => (l.id === m.id ? { ...l, text } : l)) : [...ls, { id: m.id, mate, text }]))
      }),
    [bridge, since],
  )

  const scroller = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = scroller.current
    if (el) el.scrollTop = el.scrollHeight
  }, [lines, partial])

  const toggleMic = () => void bridge.voiceSetMode(live ? 'push_to_talk' : 'open_mic').catch((e) => setError(String(e)))
  const leave = () => void bridge.hideCall().then(() => bridge.focusBar())
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key !== 'Escape') return
    e.preventDefault()
    leave()
  }

  return (
    <div className="call" style={style} onKeyDown={onKey}>
      <section className="call-stage" aria-label={t('Call')}>
        <header className="call-head">
          <span className="mono">@call</span>
          <span className="dim">{tn(mates.length, '{name} · you and {n} mate', '{name} · you and {n} mates', { name })}</span>
          <Elapsed since={since} />
        </header>
        <div className="call-seats">
          <div className="call-seat" data-seat="you">
            {!speaking && live && talking && (
              <span className="call-wave">
                <VoiceWave level={level} />
              </span>
            )}
            <span className="call-you" aria-hidden>
              <User size={28} />
            </span>
            <span className="call-who">
              {t('You')}
              {!live && <MicOff size={14} aria-label={t('Muted')} />}
            </span>
          </div>
          {mates.map((c) => (
            <div key={c.id} className="call-seat" data-seat={c.id}>
              {speaking === c.id && (
                <span className="call-wave">
                  <VoiceWave slot={c.slot} level={MATE_LEVEL} />
                </span>
              )}
              <Tile mate={c} n={workspace} emoji={false} shimmer={4} />
              <span className="call-who">{c.name ?? label(c)}</span>
              <span className="call-say">{statusLabel(c.status)}</span>
            </div>
          ))}
        </div>
        <div className="call-dock">
          <button type="button" className={`call-ctl${live ? '' : ' off'}`} aria-label={t('Mute')} title={t('Mute')} aria-pressed={!live} onClick={toggleMic}>
            {live ? <Mic size={18} /> : <MicOff size={18} />}
          </button>
          <button type="button" className="call-leave" onClick={leave}>
            <PhoneOff size={16} />
            {t('Leave')}
          </button>
        </div>
        {error && (
          <div className="call-error" role="alert">
            {error}
          </div>
        )}
      </section>
      <aside className="call-transcript" aria-label={t('Transcript')}>
        <h2>{t('Transcript')}</h2>
        <div className="call-lines" ref={scroller} aria-live="polite">
          {lines.map((l) => (
            <Said key={l.id} line={l} />
          ))}
          {partial && <Said line={{ id: 'partial', mate: null, text: partial }} dim />}
          {!lines.length && !partial && <p className="dim">{t("Say a mate's name, then what you need.")}</p>}
        </div>
      </aside>
    </div>
  )
}

function Said({ line, dim }: { line: Line; dim?: boolean }) {
  return (
    <p className={`call-line${dim ? ' dim' : ''}`}>
      {line.mate ? (
        <Tile mate={line.mate} emoji={false} />
      ) : (
        <span className="call-you" aria-hidden>
          <User size={12} />
        </span>
      )}
      <span>
        <b>{line.mate ? (line.mate.name ?? label(line.mate)) : t('You')}</b>
        <span className="call-text">{line.text}</span>
      </span>
    </p>
  )
}

/** How long the call has been on, `4:12`. */
function Elapsed({ since }: { since: number }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const tick = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(tick)
  }, [])
  const s = Math.max(0, Math.floor((now - since) / 1000))
  return <span className="mono dim call-time">{`${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`}</span>
}
