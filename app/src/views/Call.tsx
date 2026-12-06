// The call (docs/DESKTOP-REDESIGN.md, C2): `@call` turns the workspace into
// a call, shown in place of the boxes. One seat per mate of the workspace
// plus you, and the dithered voice wave on the seat that is talking. You
// talk on open mic, routed as open mic routes (lib/voice.ts); mates answer
// one at a time through the shell's speech queue. Leave puts the boxes back
// and the mic as it was.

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
const TALK_HOLD_MS = 600
/** Mate speech carries no level, so a mate's wave runs at this one. */
const MATE_LEVEL = 0.6

export type Seat = { kind: 'you' } | { kind: 'mate'; id: string }

/** The seat with the wave: the mate reading aloud, else you while your voice is up. */
export function talker(speaking: string | null, live: boolean, loudAt: number | null, now: number): Seat | null {
  if (speaking) return { kind: 'mate', id: speaking }
  return live && loudAt != null && now - loudAt < TALK_HOLD_MS ? { kind: 'you' } : null
}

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
  const [level, setLevel] = useState(0)
  const [loudAt, setLoudAt] = useState<number | null>(null)
  const [partial, setPartial] = useState('')
  const [lines, setLines] = useState<Line[]>([])
  const [error, setError] = useState<string | null>(null)
  const mode = useRef<VoiceMode | null>(null)
  const roster = useRef(mates)
  roster.current = mates

  // Joining turns the mic on; leaving puts it back as it was.
  useEffect(() => {
    let before: VoiceMode | null = null
    let left = false
    bridge.voiceState().then((s) => {
      if (left) return
      before = s.mode
      mode.current = s.mode
      setLive(s.live)
      if (s.mode !== 'open_mic') bridge.voiceSetMode('open_mic').catch((e) => setError(String(e)))
    }, () => {})
    return () => {
      left = true
      if (before && mode.current !== before) void bridge.voiceSetMode(before).catch(() => {})
    }
  }, [bridge])

  useEffect(
    () =>
      bridge.onVoice((ev) => {
        if (ev.kind === 'state') {
          mode.current = ev.mode
          setLive(ev.live)
          if (ev.live) setError(null)
        } else if (ev.kind === 'level') {
          const l = meter([ev.level], 1)[0]!
          setLevel(l)
          if (l >= TALK_LEVEL) setLoudAt(Date.now())
        } else if (ev.kind === 'partial') {
          setPartial(ev.text)
        } else if (ev.kind === 'final') {
          setPartial('')
          const text = ev.text.trim()
          if (text) setLines((ls) => [...ls, { id: `you:${ls.length}`, mate: null, text }])
        }
      }),
    [bridge],
  )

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

  const on = talker(speaking, live, loudAt, Date.now())
  const toggleMic = () => void bridge.voiceSetMode(live ? 'push_to_talk' : 'open_mic').catch((e) => setError(String(e)))

  return (
    <div className="call" style={style}>
      <section className="call-stage" aria-label={t('Call')}>
        <header className="call-head">
          <span className="mono">@call</span>
          <span className="dim">{tn(mates.length, '{name} · you and {n} mate', '{name} · you and {n} mates', { name })}</span>
          <Elapsed since={since} />
        </header>
        <div className="call-seats">
          <div className="call-seat" data-seat="you">
            {on?.kind === 'you' && (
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
              {on?.kind === 'mate' && on.id === c.id && (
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
          <button className={`call-ctl${live ? '' : ' off'}`} aria-label={t('Mute')} title={t('Mute')} aria-pressed={!live} onClick={toggleMic}>
            {live ? <Mic size={18} /> : <MicOff size={18} />}
          </button>
          <button className="call-leave" onClick={() => void bridge.hideCall().then(() => bridge.focusBar())}>
            <PhoneOff size={16} />
            {t('Leave')}
          </button>
        </div>
        {error && <div className="call-error">{error}</div>}
      </section>
      <aside className="call-transcript" aria-label={t('Transcript')}>
        <h2>{t('Transcript')}</h2>
        <div className="call-lines" ref={scroller}>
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
