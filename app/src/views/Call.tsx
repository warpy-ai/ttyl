// The call (docs/DESKTOP-REDESIGN.md): `@call` turns the workspace into
// a call, shown in place of the boxes. One seat per mate of the workspace
// plus you, and the dithered voice wave on the seat that is talking. You
// talk on open mic, routed as open mic routes (lib/voice.ts); mates answer
// one at a time through the shell's speech queue. Leave (or Esc) puts the
// boxes back, and the mic back off if the call turned it on.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { MicOff, User, UserPlus } from 'lucide-react'
import type { Bridge } from '../lib/bridge.ts'
import { callTone, type CallMode } from '../lib/call.ts'
import { tintVar } from '../lib/glyphs.tsx'
import { t, tn } from '../lib/i18n/index.ts'
import { label } from '../lib/store.ts'
import type { CallPointer, CallView, GithubView, MateView } from '../lib/types.ts'
import { callFrames, useCallRoom, useFeedFrames, useSaveLines } from '../lib/useCall.ts'
import { meter, type VoiceMode } from '../lib/voice.ts'
import { CallBoard } from '../components/CallBoard.tsx'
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
  /** A switch of the call's mode, `@unhinged`, set in mono. */
  mode?: boolean
}

/** What fills the stage: everyone's seats, the whiteboard, or the screen you share. */
type Stage = 'grid' | 'whiteboard' | 'screen'

/** Who is talking: you (your level is up), a mate (the speech queue reads it), or nobody. */
type Talker = { kind: 'you' } | { kind: 'mate'; id: string } | null

interface Props {
  bridge: Bridge
  /** The workspace's roster, in Mod-key order. */
  mates: MateView[]
  workspace: number
  /** The workspace's name, for the header. */
  name: string
  /** `@call`, or `@unhinged` where the mates roast you (lib/call.ts). */
  mode?: CallMode
  style: React.CSSProperties
}

export function Call({ bridge, mates, workspace, name, mode = 'call', style }: Props) {
  const [since] = useState(Date.now)
  const [speaking, setSpeaking] = useState<string | null>(null)
  const [live, setLive] = useState(false)
  const [talking, setTalking] = useState(false)
  const level = useRef(0)
  const [partial, setPartial] = useState('')
  const [lines, setLines] = useState<Line[]>([])
  const [error, setError] = useState<string | null>(null)
  const initial = useInitial(bridge)
  const [stage, setStage] = useState<Stage>('grid')
  const [share, setShare] = useState<MediaStream | null>(null)
  const [cam, setCam] = useState<MediaStream | null>(null)
  const [room, setRoomState] = useCallRoom(bridge, workspace)
  const setRoom = useCallback((v: CallView) => setRoomState(v), [setRoomState])
  const roster = useRef(mates)
  roster.current = mates

  // "Speak replies: In a call" reads aloud the replies of this call's mates while it is open.
  const ids = mates.map((c) => c.id).join(',')
  useEffect(() => {
    void bridge.speechSetCall(ids ? ids.split(',') : []).catch(() => {})
    return () => void bridge.speechSetCall([]).catch(() => {})
  }, [bridge, ids])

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

  // Switching between `@call` and `@unhinged` mid-call shows in the transcript as yours.
  const joinedAs = useRef(mode)
  useEffect(() => {
    if (mode === joinedAs.current) return
    joinedAs.current = mode
    setLines((ls) => [...ls, { id: `mode:${ls.length}`, mate: null, text: `@${mode}`, mode: true }])
  }, [mode])

  // ttyld saves the transcript in the project's folder as it grows.
  const saving = useMemo(() => lines.map((l) => ({ id: l.id, mateId: l.mate?.id, text: l.text })), [lines])
  useSaveLines(bridge, workspace, saving, setRoom)

  const asks = mates.filter((c) => c.status === 'ask')
  const scroller = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = scroller.current
    if (el) el.scrollTop = el.scrollHeight
  }, [lines, partial, asks.length])

  // Your screen, shared until you stop it, the picker's own Stop, or the call ends.
  useEffect(() => {
    if (!share) return
    const track = share.getVideoTracks()[0]
    const ended = () => (setShare(null), setStage((s) => (s === 'screen' ? 'grid' : s)))
    track?.addEventListener('ended', ended)
    return () => {
      track?.removeEventListener('ended', ended)
      share.getTracks().forEach((t) => t.stop())
    }
  }, [share])
  const surface = share?.getVideoTracks()[0]?.getSettings().displaySurface
  const sharing = surface === 'window' ? t('a window') : surface === 'browser' ? t('a browser tab') : t('your screen')
  useFeedFrames(bridge, workspace, 'screen', share, SCREEN_WIDTH, setRoom, sharing)
  const stopShare = () => (setShare(null), setStage((s) => (s === 'screen' ? 'grid' : s)))

  // Your camera, on your seat and sent to the mates like the screen, until you turn it off or the call ends.
  useEffect(() => {
    if (!cam) return
    const track = cam.getVideoTracks()[0]
    const ended = () => setCam(null)
    track?.addEventListener('ended', ended)
    return () => {
      track?.removeEventListener('ended', ended)
      cam.getTracks().forEach((t) => t.stop())
    }
  }, [cam])
  useFeedFrames(bridge, workspace, 'camera', cam, CAMERA_WIDTH, setRoom)

  // The OS asks before it hands over the camera or the screen. A stream it
  // hands over after you left is stopped there, and one ask at a time runs.
  const mounted = useRef(false)
  useEffect(() => {
    mounted.current = true
    return () => void (mounted.current = false)
  }, [])
  const asking = useRef(new Set<'camera' | 'screen'>())
  const ask = (what: 'camera' | 'screen', get: () => Promise<MediaStream>, take: (s: MediaStream) => void, fail: (e: Error) => void) => {
    if (asking.current.has(what)) return
    asking.current.add(what)
    get().then(
      (s) => {
        asking.current.delete(what)
        if (mounted.current) take(s)
        else s.getTracks().forEach((t) => t.stop())
      },
      (e: Error) => {
        asking.current.delete(what)
        if (mounted.current) fail(e)
      },
    )
  }
  const toggleCam = () => {
    if (cam) return setCam(null)
    ask('camera', () => navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 1280 } }, audio: false }), setCam, (e) =>
      setError(e.name === 'NotAllowedError' ? t('ttyl may not use the camera. Allow it in System Settings, Privacy & Security, Camera.') : e.message),
    )
  }
  // While you share, the button stops it, whatever is on the stage.
  const pickScreen = () => {
    if (share) return stopShare()
    ask(
      'screen',
      () => navigator.mediaDevices.getDisplayMedia({ video: true, audio: false }),
      (s) => (setShare(s), setStage('screen')),
      (e) => e.name !== 'NotAllowedError' && e.name !== 'AbortError' && setError(e.message),
    )
  }
  const pickBoard = () => setStage((s) => (s === 'whiteboard' ? 'grid' : 'whiteboard'))

  const talker: Talker = speaking ? { kind: 'mate', id: speaking } : live && talking ? { kind: 'you' } : null
  const toggleMic = () => void bridge.voiceSetMode(live ? 'push_to_talk' : 'open_mic').catch((e) => setError(String(e)))
  const leave = () => void bridge.hideCall().then(() => bridge.focusBar())
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key !== 'Escape') return
    e.preventDefault()
    leave()
  }
  const youTalk = talker?.kind === 'you'

  return (
    <div className="call" style={style} onKeyDown={onKey}>
      <section className="call-stage" aria-label={t('Call')}>
        <header className="call-head">
          <span className="mono call-mode-tag">@{mode}</span>
          <span className="dim call-sub">{tn(mates.length, '{name} · you and {n} mate', '{name} · you and {n} mates', { name })}</span>
          {share && stage !== 'screen' && (
            <button type="button" className="call-sharing" title={t('Your screen')} onClick={() => setStage('screen')}>
              <span className="call-screen-dot" aria-hidden />
              {t('You are sharing {what}.', { what: sharing })}
            </button>
          )}
          <span className="dim call-stage-label">{stage === 'whiteboard' ? t('Whiteboard') : stage === 'screen' ? t('Your screen') : t('Everyone')}</span>
          <Elapsed since={since} />
        </header>
        <div className="call-body">
          {stage === 'whiteboard' && <CallBoard bridge={bridge} workspace={workspace} marks={room?.marks ?? []} pointers={room?.pointers.filter((p) => p.on === 'board') ?? []} mates={mates} onRoom={setRoom} />}
          {stage === 'screen' && share && <Screen share={share} what={sharing} seen={room?.feeds.includes('screen') ? mates.length : null} pointers={room?.pointers.filter((p) => p.on === 'screen') ?? []} mates={mates} onStop={stopShare} />}
          {stage !== 'grid' && (
            <div className="call-strips">
              <div className={`call-strip${youTalk ? ' talking' : ''}`} data-seat="you">
                {cam ? <Camera stream={cam} /> : <You initial={initial} size={28} />}
                <span className="call-strip-name">{t('You')}</span>
              </div>
              {mates.map((c) => (
                <div key={c.id} className={`call-strip${talker?.kind === 'mate' && talker.id === c.id ? ' talking' : ''}`} data-seat={c.id}>
                  <Tile mate={c} emoji={false} />
                  <span className="call-strip-name">{c.name ?? label(c)}</span>
                </div>
              ))}
            </div>
          )}
          <div className="call-seats" hidden={stage !== 'grid'}>
            <div className={`call-seat${youTalk ? ' talking' : ''}${cam ? ' camera' : ''}`} data-seat="you">
              {cam && <Camera stream={cam} />}
              {youTalk && (
                <span className="call-wave">
                  <VoiceWave level={level} />
                </span>
              )}
              {!cam && <You initial={initial} size={64} />}
              <span className="call-who">
                {t('You')}
                {youTalk && <Bars />}
                {!live && <MicOff size={13} aria-label={t('Muted')} />}
              </span>
              <span className={`call-say${youTalk ? ' talking' : live ? '' : ' muted'}`}>{youTalk ? t('Speaking') : live ? t('Mic on') : t('Muted')}</span>
            </div>
            {mates.map((c) => {
              const on = talker?.kind === 'mate' && talker.id === c.id
              const say = seatSay(c, on)
              return (
                <div key={c.id} className={`call-seat${on ? ' talking' : ''}`} data-seat={c.id}>
                  {on && (
                    <span className="call-wave">
                      <VoiceWave slot={c.slot} level={MATE_LEVEL} />
                    </span>
                  )}
                  <Tile mate={c} n={workspace} emoji={false} shimmer={4}>
                    <Face mood={mode === 'unhinged' ? 'roasting' : moodOf(c, on)} />
                  </Tile>
                  <span className="call-who">
                    {c.name ?? label(c)}
                    {on && <Bars />}
                  </span>
                  <span className={`call-say ${say.tone}`}>{say.text}</span>
                </div>
              )
            })}
            <div className="call-seat call-invite" data-seat="invite">
              <UserPlus size={22} strokeWidth={1.8} aria-hidden />
              <span className="call-invite-head">{t('Invite people')}</span>
              <span>{t('Coming later: bring teammates into the call.')}</span>
            </div>
          </div>
          <div className="call-dock-row">
            <div className="call-dock">
              <button type="button" className={`call-ctl${live ? ' on' : ''}`} aria-label={live ? t('Microphone, on') : t('Microphone, off')} title={live ? t('Microphone, on') : t('Microphone, off')} aria-pressed={live} onClick={toggleMic}>
                <MicIcon />
              </button>
              {canCamera() && (
                <button type="button" className={`call-ctl${cam ? ' on' : ''}`} aria-label={cam ? t('Camera, on') : t('Camera, off')} title={cam ? t('Camera, on') : t('Camera, off')} aria-pressed={!!cam} onClick={toggleCam}>
                  <svg viewBox="0 0 24 24" aria-hidden>
                    <rect x="3" y="6" width="13" height="12" rx="2" />
                    <path d="M16 10l5-3v10l-5-3" />
                    {!cam && <path d="M3 3l18 18" />}
                  </svg>
                </button>
              )}
              {canShare() && (
                <button type="button" className={`call-ctl${share ? ' pressed' : ''}`} aria-label={share ? t('Stop sharing') : t('Share screen')} title={share ? t('Stop sharing') : t('Share screen')} aria-pressed={!!share} onClick={pickScreen}>
                  <svg viewBox="0 0 24 24" aria-hidden>
                    <rect x="3" y="4" width="18" height="12" rx="2" />
                    <path d="M8 20h8M12 13V8M9.5 10.5L12 8l2.5 2.5" />
                  </svg>
                </button>
              )}
              <button type="button" className={`call-ctl${stage === 'whiteboard' ? ' pressed' : ''}`} aria-label={t('Whiteboard')} title={t('Whiteboard')} aria-pressed={stage === 'whiteboard'} onClick={pickBoard}>
                <svg viewBox="0 0 24 24" aria-hidden>
                  <path d="M4 20l4-1L19 8l-3-3L5 16l-1 4z" />
                </svg>
              </button>
              <button type="button" className="call-leave" onClick={leave}>
                {t('Leave')}
              </button>
            </div>
          </div>
          {error && (
            <div className="call-error" role="alert">
              {error}
            </div>
          )}
        </div>
      </section>
      <aside className="call-transcript" aria-label={t('Transcript')}>
        <header className="call-transcript-head">
          <h2>{t('Transcript')}</h2>
          {room?.saved && (
            <span className="dim call-saved" title={room.saved}>
              {t('Saved to the workspace')}
            </span>
          )}
        </header>
        <div className="call-lines" ref={scroller} aria-live="polite">
          {lines.map((l) => (
            <Said key={l.id} line={l} initial={initial} talking={l.mate != null && talker?.kind === 'mate' && talker.id === l.mate.id && l === lastOf(lines, l.mate.id)} />
          ))}
          {partial && <Said line={{ id: 'partial', mate: null, text: partial }} initial={initial} dim />}
          {asks.map((c) => (
            <div key={`ask:${c.id}`} className="call-line call-ask">
              <Tile mate={c} emoji={false} />
              <div>
                <p>
                  <b>{c.name ?? label(c)}</b>
                  <span className="call-text">{c.status_note ?? t('Needs your answer')}</span>
                </p>
                <button type="button" className="call-review" onClick={() => void bridge.openBox(c.id, { focus: true })}>
                  {t('Review the ask')}
                </button>
              </div>
            </div>
          ))}
          {!lines.length && !partial && !asks.length && <p className="dim">{t("Say a mate's name, then what you need.")}</p>}
          {mode === 'unhinged' && <p className="dim call-roast-note">{t('Roasts stay in this call. Type @call to make them behave again.')}</p>}
        </div>
        <Composer bridge={bridge} mates={mates} workspace={workspace} mode={mode} onError={setError} />
      </aside>
    </div>
  )
}

/**
 * The line at the foot of the transcript: what you type goes to every mate in
 * the call, in the call's tone, with a frame of what you share. Enter sends,
 * Shift+Enter breaks the line.
 */
function Composer({ bridge, mates, workspace, mode, onError }: { bridge: Bridge; mates: MateView[]; workspace: number; mode: CallMode; onError(e: string | null): void }) {
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const send = async () => {
    const body = text.trim()
    if (!body || busy || !mates.length) return
    setBusy(true)
    onError(null)
    try {
      const frames = await callFrames(bridge, workspace, 0)
      await bridge.api('POST', '/v1/messages', {
        targets: { all: false, ids: mates.map((c) => c.id), names: [] },
        text: body,
        new_name: null,
        new_workspace: null,
        attachments: frames.map((path) => ({ path })),
        tone: callTone(mode),
      })
      setText('')
    } catch (e) {
      onError(String((e as Error).message ?? e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="call-compose">
      <textarea
        rows={1}
        value={text}
        placeholder={t('Type to everyone in the call…')}
        aria-label={t('Type to everyone in the call…')}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return
          e.preventDefault()
          void send()
        }}
      />
      <div className="call-compose-foot">
        <span className="dim">{tn(mates.length, 'The mate hears and reads this', 'All {n} mates hear and read this')}</span>
        <span className="mono call-compose-tag">@{mode}</span>
      </div>
    </div>
  )
}

const canShare = () => typeof navigator !== 'undefined' && typeof navigator.mediaDevices?.getDisplayMedia === 'function'
const canCamera = () => typeof navigator !== 'undefined' && typeof navigator.mediaDevices?.getUserMedia === 'function'

/** How wide the frames the mates see are: the screen's, and the camera's. */
const SCREEN_WIDTH = 1280
const CAMERA_WIDTH = 640

function Camera({ stream }: { stream: MediaStream }) {
  return <video className="call-cam" autoPlay muted playsInline aria-label={t('Your camera')} ref={(v) => void (v && v.srcObject !== stream && (v.srcObject = stream))} />
}

/**
 * The screen you share, live, with what it is and Stop sharing. `seen` is
 * how many mates get its frames, once ttyld has one; a mate's call_point
 * shows where it points, in its colour.
 */
function Screen({ share, what, seen, pointers, mates, onStop }: { share: MediaStream; what: string; seen: number | null; pointers: CallPointer[]; mates: MateView[]; onStop(): void }) {
  const video = useRef<HTMLVideoElement | null>(null)
  const [box, setBox] = useState<{ x: number; y: number; w: number; h: number } | null>(null)
  // Where the picture sits inside the video element (object-fit: contain), so a pointer lands on its spot.
  useEffect(() => {
    const v = video.current
    if (!v) return
    const fit = () => {
      if (!v.videoWidth) return
      const cs = getComputedStyle(v)
      const pl = parseFloat(cs.paddingLeft), pt = parseFloat(cs.paddingTop)
      const cw = v.clientWidth - pl - parseFloat(cs.paddingRight), ch = v.clientHeight - pt - parseFloat(cs.paddingBottom)
      const k = Math.min(cw / v.videoWidth, ch / v.videoHeight)
      const w = v.videoWidth * k, h = v.videoHeight * k
      setBox({ x: v.offsetLeft + pl + (cw - w) / 2, y: v.offsetTop + pt + (ch - h) / 2, w, h })
    }
    const ro = new ResizeObserver(fit)
    ro.observe(v)
    v.addEventListener('loadedmetadata', fit)
    v.addEventListener('resize', fit)
    return () => (ro.disconnect(), v.removeEventListener('loadedmetadata', fit), v.removeEventListener('resize', fit))
  }, [])
  return (
    <div className="call-screen">
      <p className="call-screen-bar">
        <span className="call-screen-dot" aria-hidden />
        <span>
          {t('You are sharing {what}.', { what })}
          {seen != null && ` ${tn(seen, 'The mate can see it.', 'All {n} mates can see it.')}`}
        </span>
        <button type="button" onClick={onStop}>
          {t('Stop sharing')}
        </button>
      </p>
      <video
        autoPlay
        muted
        playsInline
        ref={(v) => {
          video.current = v
          if (v && v.srcObject !== share) v.srcObject = share
        }}
      />
      {box &&
        pointers.map((p) => {
          const mate = mates.find((c) => c.id === p.mate_id)
          if (!mate) return null
          const name = mate.name ?? label(mate)
          return (
            <span key={p.mate_id} className="call-pointing" style={{ left: box.x + p.at.x * box.w, top: box.y + p.at.y * box.h, '--t': tintVar(mate.slot) } as React.CSSProperties}>
              {p.label ? t('{name} is pointing at {what}', { name, what: p.label }) : t('{name} is pointing here', { name })}
            </span>
          )
        })}
    </div>
  )
}

/** How a mate on a seat looks: what it is doing, in eyes, brows and mouth. */
type Mood = 'talking' | 'asking' | 'working' | 'stuck' | 'listening' | 'roasting'

const EYES = 'M8.5 9.5v2M15.5 9.5v2'
const FACES: Record<Mood, { eyes: string; brows?: string; mouth: string }> = {
  talking: { eyes: EYES, mouth: 'M9.5 15.5a2.5 2.2 0 0 0 5 0a2.5 2.2 0 0 0-5 0z' },
  asking: { eyes: EYES, brows: 'M14 6.5l3.5-1', mouth: 'M9.5 16.5c1.5-.8 3.5-.8 5 .2' },
  working: { eyes: 'M7.5 11h2.5M14 11h2.5', mouth: 'M10.5 16h3' },
  stuck: { eyes: EYES, mouth: 'M9.5 17c1.5-1.4 3.5-1.4 5 0' },
  listening: { eyes: EYES, mouth: 'M9 15c1.5 2 4.5 2 6 0' },
  roasting: { eyes: EYES, brows: 'M6.5 6.5l3.5 1.5M17.5 6.5L14 8', mouth: 'M8.5 15.5c2 2.2 5 1.6 7-1' },
}

function moodOf(c: MateView, talking: boolean): Mood {
  if (talking) return 'talking'
  if (c.status === 'ask') return 'asking'
  if (c.status === 'running') return 'working'
  if (c.status === 'error') return 'stuck'
  return 'listening'
}

/** The face over a seat's glyph: the one place a glyph has one (lib/glyphs.tsx, rule 7's exception). */
function Face({ mood }: { mood: Mood }) {
  const f = FACES[mood]
  return (
    <span className="call-face" data-mood={mood} aria-hidden>
      <svg viewBox="0 0 24 24">
        <path d={f.eyes} />
        {f.brows && <path d={f.brows} />}
        <path d={f.mouth} />
      </svg>
    </span>
  )
}

/** What a mate's seat says at its foot, and in which colour. */
function seatSay(c: MateView, talking: boolean): { text: string; tone: string } {
  if (talking) return { text: t('Speaking'), tone: 'talking' }
  switch (c.status) {
    case 'ask':
      return { text: c.status_note ?? t('Needs your answer'), tone: 'ask' }
    case 'running':
      return { text: t('Working · listening'), tone: 'working' }
    case 'error':
      return { text: t('Hit an error'), tone: 'error' }
    default:
      return { text: t('Listening'), tone: '' }
  }
}

function lastOf(lines: Line[], mateId: string): Line | undefined {
  for (let i = lines.length - 1; i >= 0; i--) if (lines[i]!.mate?.id === mateId) return lines[i]
  return undefined
}

/** Your initial from your GitHub sign-in, or null for the person mark. */
function useInitial(bridge: Bridge): string | null {
  const [initial, setInitial] = useState<string | null>(null)
  useEffect(() => {
    let on = true
    bridge.api<GithubView>('GET', '/v1/github').then(
      (g) => on && setInitial(g.login ? g.login[0]!.toUpperCase() : null),
      () => {},
    )
    return () => void (on = false)
  }, [bridge])
  return initial
}

function You({ initial, size }: { initial: string | null; size: number }) {
  return (
    <span className="call-you" style={{ width: size, height: size, fontSize: Math.round(size * 0.4) }} aria-hidden>
      {initial ?? <User size={Math.round(size * 0.45)} />}
    </span>
  )
}

/** The three bars beside the name of whoever is talking. */
function Bars() {
  return (
    <span className="call-bars" aria-hidden>
      <i style={{ height: 5 }} />
      <i style={{ height: 12 }} />
      <i style={{ height: 8 }} />
    </span>
  )
}

function MicIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden>
      <rect x="9" y="3" width="6" height="11" rx="3" />
      <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
    </svg>
  )
}

function Said({ line, initial, dim, talking }: { line: Line; initial: string | null; dim?: boolean; talking?: boolean }) {
  return (
    <p className={`call-line${dim ? ' dim' : ''}`}>
      {line.mate ? <Tile mate={line.mate} emoji={false} /> : <You initial={initial} size={20} />}
      <span>
        <b>
          {line.mate ? (line.mate.name ?? label(line.mate)) : t('You')}
          {talking && <Bars />}
        </b>
        <span className={`call-text${line.mode ? ' mono' : ''}`}>{line.text}</span>
      </span>
    </p>
  )
}

/** How long the call has been on, `04:12`. */
function Elapsed({ since }: { since: number }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const tick = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(tick)
  }, [])
  const s = Math.max(0, Math.floor((now - since) / 1000))
  return <span className="mono dim call-time">{`${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`}</span>
}
