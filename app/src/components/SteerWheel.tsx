// Crew steering (docs/CREW-STEERING.md, canvas page Steering, S1–S6): a
// mate's permission, effort and model from one control. The knob sits right
// of the model chip; pressed, a fan of three rings opens upward from it, in
// a layer over the whole window. Angle picks an option, distance a ring.
// The geometry is lib/steer.ts; this file draws it and takes input.

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { agentOf, agentView, type AgentView } from '../lib/agents.ts'
import { EFFORTS, MODES } from '../lib/commands-builtin.ts'
import { t } from '../lib/i18n/index.ts'
import { hint, keyLabel, matches, modDown } from '../lib/keys.ts'
import { steerSound } from '../lib/sound.ts'
import {
  anchor,
  arc,
  BACKDROP_PAD,
  BACKDROP_SWING,
  EFFORT_RING,
  edge,
  f,
  FUTURE_INSET,
  groupsOf,
  hit,
  LABEL_GAP,
  mid,
  modelsOf,
  moveEnd,
  nameBox,
  nearerEnd,
  OPEN_BOUNDS,
  NUMBER_ANGLE,
  PERMISSIONS,
  point,
  providersOf,
  RADII,
  rangesOf,
  rimAllowed,
  rimMatches,
  rimOf,
  SECTOR_GAP,
  SET_GAP,
  scaleFor,
  step,
  SWING,
  type Bounds,
  type Ring,
  type RimModel,
  type Settings,
} from '../lib/steer.ts'
import './steer.css'

/**
 * Opens the wheel of a panel's line: its detail is the line's data-composer
 * id, as Mod+; in the line asks, or `{id, crew}` to open the Captain's on the
 * crew (`crew` the bounds to start from, or true for the current ones).
 */
export const STEER_EVENT = 'ttyl:steer'
export type SteerAsk = string | { id: string; crew: Bounds | true }

/** Puts the caret back in a panel's line (its data-composer id) once the wheel closes; false when there is none. */
export function focusLine(id: string): boolean {
  const line = [...document.querySelectorAll<HTMLElement>('[data-composer]')].find((el) => el.dataset.composer === id)?.querySelector('textarea')
  line?.focus()
  return !!line
}

// ---- the knob ----

/** The steer mark for lines and tags (S4): a gauge with its needle. */
export function SteerGlyph({ size = 14 }: { size?: number }) {
  return (
    <svg className="steer-glyph" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M3.5 17a8.5 8.5 0 0 1 17 0M12 17l4.5-6.5M12 17h.01" />
    </svg>
  )
}

/** How full a closed knob is: steered, by anyone, fills it. */
export const knobFill = (steer?: { by: string } | null) => (steer?.by ? 1 : 0)

/**
 * The closed knob: a 16 px circle with four reticle ticks, filled a third
 * per ring set. A dot at its top right says the Captain last changed it.
 */
export function KnobMark({ fill, r = 8, tick = 2, size = 34, dot = false, ticks = true }: { fill: number; r?: number; tick?: number; size?: number; dot?: boolean; ticks?: boolean }) {
  const h = size / 2
  return (
    <svg className="steer-knob-mark" width={size} height={size} viewBox={`${-h} ${-h} ${size} ${size}`} aria-hidden>
      <circle className="steer-hub" r={r} />
      <Fill r={r} fill={fill} />
      {ticks && [0, 90, 180, 270].map((a) => {
        const p = point(0, 0, a, r + tick)
        const q = point(0, 0, a, r + tick + 4)
        return <path key={a} className="steer-ink-line" d={`M${f(p.x)} ${f(p.y)}L${f(q.x)} ${f(q.y)}`} />
      })}
      {dot && <circle className="steer-captain-dot" cx={h - 4.5} cy={-h + 4.5} r={3.5} />}
    </svg>
  )
}

/** The knob's conic fill: a share of the circle from the top, clockwise. */
function Fill({ r, fill, cx = 0, cy = 0 }: { r: number; fill: number; cx?: number; cy?: number }) {
  if (fill <= 0) return null
  if (fill >= 1) return <circle className="steer-fill" cx={cx} cy={cy} r={r} />
  const end = point(cx, cy, fill * 360, r)
  return <path className="steer-fill" d={`M${cx} ${cy}L${cx} ${cy - r}A${r} ${r} 0 ${fill > 0.5 ? 1 : 0} 1 ${f(end.x)} ${f(end.y)}Z`} />
}

/** Matches the sweep in steer.css. */
const SWEEP_MS = 700

/** A knob's change on its way: `busy` while the request is out, `set` for the sweep once it lands. */
export type KnobState = 'busy' | 'set' | null

/** Shows `track`ed requests on the knob: a spinner while one is out, a sweep when it lands. */
export function useKnobState(): [KnobState, (p: Promise<unknown>) => void] {
  const [state, setState] = useState<KnobState>(null)
  const timer = useRef(0)
  useEffect(() => () => clearTimeout(timer.current), [])
  const track = useCallback((p: Promise<unknown>) => {
    clearTimeout(timer.current)
    setState('busy')
    p.then(
      (ok) => {
        setState(ok === false ? null : 'set')
        timer.current = window.setTimeout(() => setState(null), SWEEP_MS)
      },
      () => setState(null),
    )
  }, [])
  return [state, track]
}
/**
 * How near the pointer is to each closed knob, 0 to 1, as its `--near`:
 * its halo grows in as the hand comes, and it ticks once when the hand
 * arrives. One listener serves every knob on screen.
 */
const NEAR_PX = 72
const knobs = new Set<HTMLElement>()
let nearAt: { x: number; y: number } | null = null
const onNearMove = (e: PointerEvent) => {
  if (!nearAt) requestAnimationFrame(nearFrame)
  nearAt = { x: e.clientX, y: e.clientY }
}
function nearFrame() {
  const at = nearAt
  nearAt = null
  if (!at) return
  for (const el of knobs) {
    // An open knob is under its wheel's hub, which has its own marks.
    if (el.classList.contains('open')) continue
    const r = el.getBoundingClientRect()
    const x = r.left + r.width / 2
    const near = Math.max(0, Math.min(1, 1 - (Math.hypot(at.x - x, at.y - r.top - r.height / 2) - r.width / 2) / NEAR_PX))
    el.style.setProperty('--near', near.toFixed(2))
    if (near > 0.6 && !el.dataset.near) {
      el.dataset.near = ''
      steerSound('near', x)
    } else if (near === 0) delete el.dataset.near
  }
}
function trackNear(el: HTMLElement) {
  knobs.add(el)
  if (knobs.size === 1) window.addEventListener('pointermove', onNearMove, { passive: true })
  return () => {
    knobs.delete(el)
    if (!knobs.size) window.removeEventListener('pointermove', onNearMove)
  }
}

/**
 * The steer button. Click it, press and drag up from it, or press Mod+; in
 * its line. `fill` is how much of it the owner set; `captain` marks a
 * mate the Captain last changed; `state` a change on its way.
 */
export function SteerKnob({ id, fill, captain = false, open, onOpen, label, state = null }: { id: string; fill: number; captain?: boolean; open: boolean; onOpen(at: { x: number; y: number }, drag: { x: number; y: number; pointerId: number } | null, crew?: Bounds | true): void; label: string; state?: KnobState }) {
  const ref = useRef<HTMLButtonElement>(null)
  useEffect(() => trackNear(ref.current!), [])
  const centre = () => {
    const r = ref.current!.getBoundingClientRect()
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
  }
  useEffect(() => {
    const on = (e: Event) => {
      const ask = (e as CustomEvent<SteerAsk>).detail
      if (!ref.current) return
      if (ask === id) onOpen(centre(), null)
      else if (typeof ask === 'object' && ask.id === id) onOpen(centre(), null, ask.crew)
    }
    window.addEventListener(STEER_EVENT, on)
    return () => window.removeEventListener(STEER_EVENT, on)
  })
  return (
    <button
      ref={ref}
      type="button"
      className={`steer-knob${open ? ' open' : ''}`}
      data-steer={id}
      data-state={state ?? undefined}
      aria-label={label}
      aria-haspopup="dialog"
      aria-expanded={open}
      title={t('steer · {key}', { key: hint('steer-open') ?? '' })}
      // The line keeps the caret until the wheel takes the keyboard.
      onMouseDown={(e) => e.preventDefault()}
      onPointerDown={(e) => {
        if (e.button !== 0 || open) return
        e.preventDefault()
        steerSound('grab', centre().x)
        onOpen(centre(), { x: e.clientX, y: e.clientY, pointerId: e.pointerId })
      }}
      // Space or Enter on the focused knob.
      onClick={(e) => e.detail === 0 && !open && onOpen(centre(), null)}
    >
      <KnobMark fill={fill} dot={captain} />
    </button>
  )
}

// ---- the wheel ----

/** The word each ring reads by in the readout. */
const ringWord = (i: Ring) => [t('permission'), t('effort'), t('model')][i]!

/** Who the wheel steers. A mate, or (crew mode, the Captain's tab) the crew's bounds. */
export interface WheelProps {
  /** The knob's centre, in the window. */
  at: { x: number; y: number }
  /** For the dialog's label: `Steer eng`. */
  name: string
  agents: readonly AgentView[]
  current: Settings
  /** Set when the wheel opened by pressing on the knob: a release commits. */
  drag: { x: number; y: number; pointerId: number } | null
  onCommit(next: Settings): void
  onClose(): void
  /** The Captain's wheel: tab switches between its own chat and the crew. */
  crew?: CrewProps
  /** Rings this one can't take (the Captain's chat runs on a model alone): drawn, disabled, skipped. */
  fixed?: { mode?: boolean; effort?: boolean }
}

export interface CrewProps {
  /** The bounds the wheel opens on: the current ones, or a starting point. */
  bounds: Bounds
  /** Which the wheel steers when it opens. */
  start: 'chat' | 'crew'
  onSet(b: Bounds): void
}

type Phase = 'opening' | 'open' | 'closing'

/** The wheel, its readout and its hints, over a scrim of the window's own background. */
export function SteerWheel(p: WheelProps) {
  const { at, agents, current } = p
  const rim = useMemo(() => rimOf(agents, current.model), [agents, current.model])
  const initial = (): [number, number, number] => [
    Math.max(0, PERMISSIONS.findIndex((x) => x.id === current.mode)),
    Math.max(0, EFFORT_RING.findIndex((x) => x.id === (current.effort ?? null))),
    Math.max(0, rim.findIndex((m) => m.id === (current.model ?? null))),
  ]
  const [cand, setCand] = useState<[number, number, number]>(initial)
  const modeOff = !!p.fixed?.mode
  // The first ring this one can take; crew mode starts on ring 1, whose ranges every agent takes.
  const firstRing = (): Ring => (!modeOff ? 0 : p.fixed?.effort || !agentView(agentOf(current.model).id)?.effort ? 2 : 1)
  const [ring, setRing] = useState<Ring>(() => (p.crew?.start === 'crew' ? 0 : firstRing()))
  const [set, setSet] = useState<[boolean, boolean, boolean]>([false, false, false])
  const [typed, setTyped] = useState('')
  const [phase, setPhase] = useState<Phase>('opening')
  const [crewMode, setCrewMode] = useState(p.crew?.start === 'crew')
  const crew = useCrew(p.crew?.bounds ?? null, rim, agents, at.x)
  const dragging = useRef(p.drag)
  // Held: the hub shows its reticle while a press drags.
  const [held, setHeld] = useState(!!p.drag)
  // Where the pointer last landed, so a refused option sounds once, not on every move.
  const landed = useRef('')
  const moved = useRef(false)
  const grab = useRef<Ring | null>(null)
  const dialog = useRef<HTMLDivElement>(null)
  const [view, setView] = useState(() => ({ w: window.innerWidth, h: window.innerHeight }))
  useLayoutEffect(() => {
    const on = () => setView({ w: window.innerWidth, h: window.innerHeight })
    window.addEventListener('resize', on)
    return () => window.removeEventListener('resize', on)
  }, [])

  // The fan wants 300 px above the knob; a short window shrinks the radii together.
  const scale = scaleFor(at.y - 8)
  const R = RADII.map((r) => r * scale) as unknown as [number, number, number]
  // The knob doesn't move. Where the window can't hold a side of the fan, its hub slides in just enough.
  const reach = (RADII[2] + BACKDROP_PAD) * scale * Math.sin((BACKDROP_SWING * Math.PI) / 180)
  const cx = Math.min(Math.max(at.x, reach + 8), Math.max(reach + 8, view.w - reach - 8))
  const cy = at.y

  const model = rim[cand[2]]
  const effortOff = !!p.fixed?.effort || !agentView(model?.agent ?? agentOf(current.model).id)?.effort
  const off = (i: number) => (i === 0 ? modeOff : i === 1 ? effortOff : false)
  const lit = useMemo(() => rimMatches(rim, typed), [rim, typed])
  const choosable = useMemo(() => rim.map((m, i) => m.installed && lit[i]!), [rim, lit])
  const counts = [PERMISSIONS.length, EFFORT_RING.length, rim.length]
  const okOn = (r: Ring): boolean[] => (r === 2 ? choosable : new Array(counts[r]).fill(true))

  const settings = (): Settings => ({
    mode: modeOff ? current.mode : PERMISSIONS[cand[0]]!.id,
    effort: effortOff ? current.effort : EFFORT_RING[cand[1]]!.id,
    model: rim[cand[2]]?.id ?? current.model,
  })

  const close = useCallback((after?: () => void) => {
    setPhase('closing')
    window.setTimeout(() => (after?.(), p.onClose()), matchMedia('(prefers-reduced-motion: reduce)').matches ? 100 : 140)
  }, [p])
  const leave = () => (steerSound('remove', at.x), close())
  const commit = () => {
    if (crewMode && p.crew) return (steerSound('pin', at.x), close(() => p.crew!.onSet(crew.bounds)))
    const next = settings()
    // Opening and pressing ↵ changes nothing.
    const same = next.mode === current.mode && (next.effort ?? null) === (current.effort ?? null) && (next.model ?? null) === (current.model ?? null)
    steerSound(same ? 'remove' : 'take', at.x)
    close(same ? undefined : () => p.onCommit(next))
  }

  // A ring or an option changed, by key or by pointer: its click, never on opening.
  const heard = useRef({ ring, cand })
  useEffect(() => {
    const was = heard.current
    heard.current = { ring, cand }
    if (ring !== was.ring) steerSound('ring', at.x)
    const k = cand.findIndex((v, i) => v !== was.cand[i])
    if (k >= 0) steerSound('cross', at.x, cand[k])
  }, [ring, cand, at.x])

  // ↑ sets the ring you leave; effort is skipped where it doesn't reach the agent.
  const go = (to: number) => {
    const dir = to > ring ? 1 : -1
    let r = Math.max(0, Math.min(2, to))
    while (off(r) && r + dir >= 0 && r + dir <= 2) r += dir
    if (off(r) || r === ring) return
    if (r > ring) setSet((s) => s.map((v, i) => v || (i >= ring && i < r && !off(i))) as [boolean, boolean, boolean])
    setRing(r as Ring)
  }
  const choose = (r: Ring, k: number) => setCand((c) => (c[r] === k ? c : (c.map((v, i) => (i === r ? k : v)) as [number, number, number])))

  // The pointer: its angle picks the sector, its distance the ring. Out through a ring sets it.
  const track = (x: number, y: number, down = false) => {
    const h = hit(x - cx, y - cy, counts, scale)
    if (!h) return
    const r = crewMode ? (grab.current ?? h.ring) : h.ring
    const refused = crewMode ? crew.refuses(r, h.sector) : off(r) || !okOn(r)[h.sector]
    const where = `${r}:${h.sector}`
    if (refused && landed.current !== where) steerSound('disabled', at.x)
    landed.current = where
    if (crewMode) {
      // A drag keeps to the ring it grabbed.
      if (down) grab.current = h.ring
      return crew.point(grab.current ?? h.ring, h.sector, down)
    }
    go(h.ring)
    if (!refused) choose(h.ring, h.sector)
  }
  const release = (x: number, y: number) => {
    if (!hit(x - cx, y - cy, counts, scale)) return leave()
    commit()
  }

  useEffect(() => {
    const id = requestAnimationFrame(() => setPhase('open'))
    dialog.current?.focus()
    return () => cancelAnimationFrame(id)
  }, [])
  useEffect(() => {
    const move = (e: PointerEvent) => {
      const d = dragging.current
      if (d && Math.hypot(e.clientX - d.x, e.clientY - d.y) > 6) moved.current = true
      if (!d || moved.current) track(e.clientX, e.clientY)
    }
    const up = (e: PointerEvent) => {
      const d = dragging.current
      if (!d) return
      dragging.current = null
      grab.current = null
      setHeld(false)
      steerSound('release', at.x)
      // A click on the knob only opens it; a drag commits where it lets go. Crew mode waits for ↵.
      if (moved.current && !crewMode) release(e.clientX, e.clientY)
      moved.current = false
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    return () => (window.removeEventListener('pointermove', move), window.removeEventListener('pointerup', up))
  })

  const onKey = (e: React.KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return
    if (matches(e, 'wheel-leave')) return (e.preventDefault(), e.stopPropagation(), leave())
    if (matches(e, 'wheel-set')) return (e.preventDefault(), e.stopPropagation(), commit())
    if (p.crew && matches(e, 'wheel-crew')) return (e.preventDefault(), setRing(crewMode ? firstRing() : 0), setCrewMode(!crewMode))
    if (crewMode) {
      if (crew.key(e, ring, (r) => setRing(r))) e.preventDefault()
      return
    }
    const ringStep = keyIndexOf(e, 'wheel-ring')
    if (ringStep >= 0) return (e.preventDefault(), go(ring + (ringStep === 0 ? 1 : -1)))
    const opt = keyIndexOf(e, 'wheel-option')
    if (opt >= 0) {
      e.preventDefault()
      if (off(ring)) return
      return choose(ring, step(okOn(ring), cand[ring], opt === 0 ? -1 : 1))
    }
    // Typing on the rim filters it; ← → then move among the matches.
    if (ring === 2 && (e.key === 'Backspace' || (e.key.length === 1 && !modDown(e) && !e.ctrlKey && !e.altKey && e.key !== ' '))) {
      e.preventDefault()
      const next = e.key === 'Backspace' ? typed.slice(0, -1) : typed + e.key
      setTyped(next)
      const ok = rim.map((m, i) => m.installed && rimMatches(rim, next)[i]!)
      if (!ok[cand[2]] && ok.includes(true)) choose(2, ok.indexOf(true))
      return
    }
    // The keyboard stays in the wheel: tab and the rest go nowhere else.
    if (e.key === 'Tab') e.preventDefault()
  }

  const s = settings()
  const modeHint = MODES.find((m) => m.id === s.mode)?.hint ?? ''
  const effortHint = EFFORTS.find((x) => x.id === (s.effort ?? null))?.hint ?? ''
  const readout = crewMode
    ? crew.readout
    : {
        ring: ringWord(ring),
        to: [PERMISSIONS[cand[0]]!.short, EFFORT_RING[cand[1]]!.short, model?.short ?? ''][ring]!,
        hint: [modeHint, effortHint, model?.agent ?? ''][ring]!,
        all: [modeOff ? null : PERMISSIONS[cand[0]]!.short, effortOff ? null : EFFORT_RING[cand[1]]!.short, model?.short].filter(Boolean).join(' · '),
      }
  const fill = crewMode ? 1 : set.filter(Boolean).length / 3
  const label = crewMode ? t('Crew bounds') : t('Steer {name}', { name: p.name })

  // Hints sit right of the knob, or left of it where the window ends.
  const hints = crewMode
    ? [t('drag a handle'), t('{key} drop a provider', { key: keyLabel('Space').toLowerCase() }), t('{key} set bounds', { key: hint('wheel-set') ?? '' }), t('{key} leave', { key: 'esc' })]
    : [t('{key} ring', { key: '↑↓' }), t('{key} choose', { key: '←→' }), t('{key} set all three', { key: hint('wheel-set') ?? '' }), t('{key} leave', { key: 'esc' })]
  const room = view.w - cx > 380

  return createPortal(
    <div className={`steer-layer ${phase}`} onPointerDown={(e) => {
      // Pressing in the fan starts a drag that commits where it lets go; pressing outside leaves.
      if (!hit(e.clientX - cx, e.clientY - cy, counts, scale)) return leave()
      dragging.current = { x: e.clientX, y: e.clientY, pointerId: e.pointerId }
      moved.current = true
      setHeld(true)
      steerSound('grab', at.x)
      track(e.clientX, e.clientY, true)
    }}>
      <div className="steer-scrim" aria-hidden />
      <div ref={dialog} className="steer-dialog" role="dialog" aria-modal="true" aria-label={label} tabIndex={-1} onKeyDown={onKey}>
        <svg className="steer-fan" width={view.w} height={view.h} aria-hidden style={{ '--cx': `${cx}px`, '--cy': `${cy}px` } as CSSProperties}>
          <path className="steer-backdrop" d={wedge(cx, cy, (RADII[2] + BACKDROP_PAD) * scale)} />
          {crewMode ? crew.draw(cx, cy, R, ring) : RINGS3.map((i) => <RingDraw key={i} i={i} cx={cx} cy={cy} r={R[i]} state={i === ring ? 'active' : off(i) ? 'pending' : set[i] ? 'set' : 'pending'} k={cand[i]} rim={rim} lit={lit} />)}
          {!crewMode && <Link cx={cx} cy={cy} R={R} ring={ring} set={set} cand={cand} counts={counts} off={[modeOff, effortOff, false]} />}
          {cx !== at.x && <path className="steer-tether" d={`M${f(at.x)} ${f(at.y)}L${f(cx)} ${f(cy)}`} />}
          <g className={`steer-hub-group${held ? ' held' : ''}`}>
            <circle className="steer-hub" cx={cx} cy={cy} r={8} />
            <Fill cx={cx} cy={cy} r={8} fill={fill} />
            {[0, 90, 180, 270].map((a) => {
              const q = point(cx, cy, a, 10)
              const w = point(cx, cy, a, 14)
              return <path key={a} className="steer-ink-line" d={`M${f(q.x)} ${f(q.y)}L${f(w.x)} ${f(w.y)}`} />
            })}
            {/* The drag reticle: crosshair ticks beyond the ring while a press drags. */}
            <path className="steer-reticle" d={[0, 90, 180, 270].map((a) => {
              const q = point(cx, cy, a, 17)
              const w = point(cx, cy, a, 22)
              return `M${f(q.x)} ${f(q.y)}L${f(w.x)} ${f(w.y)}`
            }).join('')} />
          </g>
        </svg>
        <div className={`steer-readout${p.crew ? ' captain' : ''}`} style={{ left: cx, top: cy - (p.crew ? 322 : 338) * scale }}>
          {p.crew && (
            <p className="steer-switch" role="radiogroup" aria-label={t('What the wheel steers')}>
              <span role="radio" aria-checked={!crewMode} className={crewMode ? '' : 'on'}>{t('this chat')}</span>
              <span role="radio" aria-checked={crewMode} className={crewMode ? 'on' : ''}>{t('the crew')}</span>
              <span className="steer-switch-key">{keyLabel('Tab').toLowerCase() === '⇥' ? 'tab' : keyLabel('Tab').toLowerCase()}</span>
            </p>
          )}
          <p className="steer-line1" aria-live="polite">
            {readout.ring} <span className="steer-to">→ {readout.to}</span> <span className="steer-hint">{readout.hint}</span>
          </p>
          {!crewMode && <p className="steer-line2">{readout.all}</p>}
        </div>
        <p className={`steer-hints${room ? '' : ' left'}`} style={room ? { left: cx + 30, top: cy } : { right: view.w - cx + 30, top: cy }}>
          {hints.map((h) => (
            <span key={h}>{h}</span>
          ))}
        </p>
        {crewMode ? crew.choices() : <Choices ring={ring} cand={cand} rim={rim} choosable={choosable} off={[modeOff, effortOff, false]} onPick={(r, k) => (go(r), choose(r, k))} />}
      </div>
    </div>,
    document.body,
  )
}

const RINGS3: readonly Ring[] = [0, 1, 2]

const keyIndexOf = (e: React.KeyboardEvent, id: 'wheel-ring' | 'wheel-option') => (matches(e, id) ? (e.key === 'ArrowUp' || e.key === 'ArrowLeft' ? 0 : 1) : -1)

/** The backdrop: a wedge filled with the window's own background, the swing plus 8°. */
function wedge(cx: number, cy: number, r: number): string {
  const a = point(cx, cy, -BACKDROP_SWING, r)
  const b = point(cx, cy, BACKDROP_SWING, r)
  return `M${cx} ${cy}L${f(a.x)} ${f(a.y)}A${r} ${r} 0 0 1 ${f(b.x)} ${f(b.y)}Z`
}

type RingState = 'pending' | 'active' | 'set'

const optionNames = (i: Ring, rim: readonly RimModel[]) => (i === 0 ? PERMISSIONS.map((x) => x.short) : i === 1 ? EFFORT_RING.map((x) => x.short) : rim.map((m) => m.short))

/** One ring in one of its states (spec "States"). */
function RingDraw({ i, cx, cy, r, state, k, rim, lit }: { i: Ring; cx: number; cy: number; r: number; state: RingState; k: number; rim: readonly RimModel[]; lit: readonly boolean[] }) {
  const names = optionNames(i, rim)
  const n = names.length
  const num = point(cx, cy, NUMBER_ANGLE, r)
  const body: ReactNode[] = []
  if (state === 'active') {
    body.push(<path key="ticks" className="steer-ink-line" d={ticks(cx, cy, r, n)} />)
    body.push(<path key="cand" className="steer-sector" d={arc(cx, cy, r, edge(n, k), edge(n, k + 1))} />)
    names.forEach((name, j) => {
      const a = mid(n, j)
      const at = anchor(a)
      const q = point(cx, cy, a, r + LABEL_GAP)
      const faint = i === 2 && (!rim[j]!.installed || !lit[j])
      if (j === k) {
        body.push(<rect key={`b${j}`} className="steer-name-box" {...boxOf(nameBox(q.x, q.y, name, at))} />)
      }
      body.push(
        <text key={j} className={`steer-name${j === k ? ' inverted' : faint ? ' faint' : ''}`} x={f(q.x)} y={f(q.y)} textAnchor={at.anchor} dominantBaseline={at.baseline}>
          {name}
        </text>,
      )
    })
    if (i === 2) body.push(<Groups key="groups" cx={cx} cy={cy} r={r} rim={rim} />)
  } else if (state === 'set') {
    const a = mid(n, k)
    const d = point(cx, cy, a, r)
    const at = anchor(a)
    const q = point(cx, cy, a, r + SET_GAP)
    body.push(<circle key="dot" className="steer-dot" cx={f(d.x)} cy={f(d.y)} r={3} />)
    body.push(
      <text key="word" className="steer-set-word" x={f(q.x)} y={f(q.y)} textAnchor={at.anchor} dominantBaseline={at.baseline}>
        {names[k]}
      </text>,
    )
  }
  return (
    <g className={`steer-ring ${state}`} data-ring={i} style={{ animationDelay: `${i * 30}ms` }}>
      <path className="steer-arc" d={arc(cx, cy, r, -SWING, SWING)} />
      <text className="steer-num" x={f(num.x)} y={f(num.y)} textAnchor="end" dominantBaseline="central">
        {i + 1}
      </text>
      {body}
    </g>
  )
}

/** Major ticks across each sector edge, from r + 4 to r − 8. */
function ticks(cx: number, cy: number, r: number, n: number): string {
  return Array.from({ length: n + 1 }, (_, k) => {
    const a = edge(n, k)
    const p = point(cx, cy, a, r + 4)
    const q = point(cx, cy, a, r - 8)
    return `M${f(p.x)} ${f(p.y)}L${f(q.x)} ${f(q.y)}`
  }).join('')
}

/** The rim's group names inside it, rotated to each group's middle, with a longer tick at each group edge. */
function Groups({ cx, cy, r, rim }: { cx: number; cy: number; r: number; rim: readonly RimModel[] }) {
  const n = rim.length
  return (
    <g className="steer-groups">
      {groupsOf(rim).map((g) => {
        const a = (edge(n, g.from) + edge(n, g.to)) / 2
        const q = point(cx, cy, a, r - 30)
        const tick = (e: number) => {
          const u = point(cx, cy, e, r - 12)
          const v = point(cx, cy, e, r - 22)
          return `M${f(u.x)} ${f(u.y)}L${f(v.x)} ${f(v.y)}`
        }
        return (
          <g key={`${g.name}${g.from}`}>
            <path className="steer-group-tick" d={tick(edge(n, g.from)) + tick(edge(n, g.to))} />
            <text className="steer-group" x={f(q.x)} y={f(q.y)} textAnchor="middle" dominantBaseline="central" transform={`rotate(${f(a)} ${f(q.x)} ${f(q.y)})`}>
              {g.name}
            </text>
          </g>
        )
      })}
    </g>
  )
}

/** The link: solid from the knob through each set ring's dot, dashed to the candidate, ending in the future knob. */
function Link({ cx, cy, R, ring, set, cand, counts, off }: { cx: number; cy: number; R: readonly number[]; ring: Ring; set: readonly boolean[]; cand: readonly number[]; counts: readonly number[]; off: readonly boolean[] }) {
  const pts = [{ x: cx, y: cy }]
  for (let i = 0; i < ring; i++) if (set[i] && !off[i]) pts.push(point(cx, cy, mid(counts[i]!, cand[i]!), R[i]!))
  const a = mid(counts[ring]!, cand[ring]!)
  const fut = point(cx, cy, a, R[ring]! - FUTURE_INSET)
  const last = pts.at(-1)!
  const solid = pts.length > 1 ? pts.map((q, j) => `${j ? 'L' : 'M'}${f(q.x)} ${f(q.y)}`).join('') : ''
  return (
    <g className="steer-link">
      {solid && <path className="steer-link-solid" d={solid} />}
      <path className="steer-link-dash" d={`M${f(last.x)} ${f(last.y)}L${f(fut.x)} ${f(fut.y)}`} />
      <circle className="steer-hub" cx={f(fut.x)} cy={f(fut.y)} r={6.5} />
      <path className="steer-fill" d={`M${f(fut.x)} ${f(fut.y - 6.5)}A6.5 6.5 0 0 0 ${f(fut.x)} ${f(fut.y + 6.5)}Z`} />
    </g>
  )
}

/**
 * The same choices as a visually hidden list (spec "Accessibility"): each
 * ring a radiogroup of its options by their full names.
 */
function Choices({ ring, cand, rim, choosable, off, onPick }: { ring: Ring; cand: readonly number[]; rim: readonly RimModel[]; choosable: readonly boolean[]; off: readonly boolean[]; onPick(r: Ring, k: number): void }) {
  const full: string[][] = [PERMISSIONS.map((x) => MODES.find((m) => m.id === x.id)!.label), EFFORTS.map((e) => e.label), rim.map((m) => m.label)]
  return (
    <div className="steer-sr">
      {RINGS3.map((i) => (
        <div key={i} role="radiogroup" aria-label={ringWord(i)} aria-disabled={off[i] || undefined} data-active={i === ring || undefined}>
          {full[i]!.map((name, k) => (
            <button key={k} type="button" role="radio" aria-checked={cand[i] === k} disabled={(i === 2 && !choosable[k]) || off[i]} tabIndex={-1} onClick={() => onPick(i, k)}>
              {name}
            </button>
          ))}
        </div>
      ))}
    </div>
  )
}

// ---- crew mode (S6): each arc a range or a set ----

/**
 * Crew mode's state: ranges on rings 1 and 2, a set on the rim. All three
 * rings are live at once, so there is no link; the knob is full.
 */
function useCrew(start: Bounds | null, rim: readonly RimModel[], agents: readonly AgentView[], x: number) {
  const from = start ?? OPEN_BOUNDS
  const r0 = rangesOf(from)
  // With "ask me before auto" on, auto stays outside the bounds: its sector is drawn but can't be reached.
  const topMode = from.rules.ask_before_auto ? PERMISSIONS.findIndex((x) => x.id === 'auto') - 1 : PERMISSIONS.length - 1
  const [modeHi, setModeHiRaw] = useState(Math.min(r0.modeHi, topMode))
  const setModeHi = (v: number | ((m: number) => number)) => setModeHiRaw((m) => Math.max(0, Math.min(topMode, typeof v === 'function' ? v(m) : v)))
  const [eff, setEff] = useState<[number, number]>([r0.effLo, r0.effHi])
  const [end, setEnd] = useState<'lo' | 'hi'>('hi')
  // No bounds yet: every model the Mac has starts allowed.
  const [allowed, setAllowed] = useState<boolean[]>(() => (from.models.length ? rimAllowed(rim, from.models) : rim.map((m) => m.installed)))
  const [focus, setFocus] = useState(() => Math.max(0, rim.findIndex((m) => m.installed)))
  const [focusShown, setFocusShown] = useState(false)
  // A range end moved, or a model was allowed or dropped: its sound, never on opening.
  const heard = useRef({ modeHi, eff, allowed })
  useEffect(() => {
    const was = heard.current
    heard.current = { modeHi, eff, allowed }
    if (modeHi !== was.modeHi) steerSound('ruler', x, modeHi, topMode)
    const end = eff.findIndex((v, i) => v !== was.eff[i])
    if (end >= 0) steerSound('ruler', x, eff[end]! - 1, EFFORT_RING.length - 2)
    if (allowed !== was.allowed) steerSound('toggle', x)
  }, [modeHi, eff, allowed, topMode, x])

  const models = modelsOf(rim, allowed)
  const bounds: Bounds = { ...from, max_mode: PERMISSIONS[modeHi]!.id, effort_min: EFFORT_RING[eff[0]]!.id!, effort_max: EFFORT_RING[eff[1]]!.id!, models }
  const moveEff = (which: 'lo' | 'hi', to: number) => setEff(([lo, hi]) => moveEnd(lo, hi, which, to, 1, EFFORT_RING.length - 1))
  const toggle = (k: number, group: boolean) => {
    if (!rim[k]?.installed) return
    setAllowed((a) => {
      const mine = rim.map((m, i) => (group ? m.agent === rim[k]!.agent && m.installed : i === k))
      const on = !rim.every((_, i) => !mine[i] || a[i])
      const next = a.map((v, i) => (mine[i] ? on : v))
      // The set is never empty: the last allowed model stays.
      return next.includes(true) ? next : a
    })
  }
  const providers = providersOf(models, agents)
    .filter((x) => x.allowed)
    .map((x) => x.name)
    .join(' ')

  return {
    bounds,
    /** What the pointer can't take: auto past "ask me before auto", a model this Mac lacks. */
    refuses: (r: Ring, k: number) => (r === 0 ? k > topMode : r === 2 && !rim[k]?.installed),
    readout: {
      ring: t('crew'),
      to: `${t('up to {mode}', { mode: PERMISSIONS[modeHi]!.short })} · ${EFFORT_RING[eff[0]]!.short}–${EFFORT_RING[eff[1]]!.short}`,
      hint: providers,
      all: '',
    },
    /** The pointer on a ring: `down` grabs the nearer handle, or toggles a model on the rim. */
    point(r: Ring, k: number, down: boolean) {
      if (r === 0) setModeHi(k)
      else if (r === 1) {
        const which = down ? nearerEnd(eff[0], eff[1], k) : end
        if (down) setEnd(which)
        moveEff(which, k)
      } else if (down) {
        setFocus(k)
        toggle(k, false)
      }
    },
    key(e: React.KeyboardEvent, ring: Ring, setRing: (r: Ring) => void): boolean {
      const ringStep = keyIndexOf(e, 'wheel-ring')
      if (ringStep >= 0) return (setRing(Math.max(0, Math.min(2, ring + (ringStep === 0 ? 1 : -1))) as Ring), true)
      const far = matches(e, 'wheel-far-end')
      if (far || matches(e, 'wheel-option')) {
        const dir = e.key === 'ArrowLeft' ? -1 : 1
        if (ring === 0) setModeHi((m) => m + dir)
        else if (ring === 1) {
          const which = far ? (end === 'lo' ? 'hi' : 'lo') : end
          moveEff(which, eff[which === 'lo' ? 0 : 1] + dir)
        } else {
          setFocusShown(true)
          setFocus((k) => step(rim.map((m) => m.installed), k, dir))
        }
        return true
      }
      if (ring === 2 && matches(e, 'wheel-toggle')) return (setFocusShown(true), toggle(focus, e.shiftKey), true)
      return false
    },
    draw(cx: number, cy: number, R: readonly number[], ring: Ring): ReactNode {
      const ranges: [number, number][] = [
        [0, modeHi],
        [eff[0], eff[1]],
      ]
      return RINGS3.map((i) => {
        const names = optionNames(i, rim)
        const n = names.length
        const on = (k: number) => (i === 2 ? allowed[k]! : k >= ranges[i]![0] && k <= ranges[i]![1])
        const r = R[i]!
        const num = point(cx, cy, NUMBER_ANGLE, r)
        const ends = i === 2 ? [] : [ranges[i]![0], ranges[i]![1]]
        const shownNames = i === 2 ? names.map((_, k) => k) : [...new Set(ends)]
        return (
          <g key={i} className={`steer-ring range${i === ring ? ' focused' : ''}`} data-ring={i} style={{ animationDelay: `${i * 30}ms` }}>
            <path className="steer-arc" d={arc(cx, cy, r, -SWING, SWING)} />
            <text className="steer-num" x={f(num.x)} y={f(num.y)} textAnchor="end" dominantBaseline="central">
              {i + 1}
            </text>
            <path className="steer-ink-line" d={ticks(cx, cy, r, n)} />
            {names.map((_, k) => on(k) && <path key={`s${k}`} className="steer-sector" d={arc(cx, cy, r, edge(n, k) + SECTOR_GAP, edge(n, k + 1) - SECTOR_GAP)} />)}
            {i < 2 &&
              [edge(n, ranges[i]![0]), edge(n, ranges[i]![1] + 1)].map((a, j) => {
                const q = point(cx, cy, a, r)
                return <circle key={`h${j}`} className="steer-handle" cx={f(q.x)} cy={f(q.y)} r={4.5} />
              })}
            {shownNames.map((k) => {
              const a = mid(n, k)
              const at = anchor(a)
              const q = point(cx, cy, a, r + LABEL_GAP)
              const focused = i === 2 && focusShown && k === focus
              const out = i === 0 && k > topMode
              return (
                <g key={`n${k}`}>
                  {focused && <rect className="steer-name-box" {...boxOf(nameBox(q.x, q.y, names[k]!, at))} />}
                  <text className={`steer-name${focused ? ' inverted' : on(k) && !out ? '' : ' faint'}`} x={f(q.x)} y={f(q.y)} textAnchor={at.anchor} dominantBaseline={at.baseline}>
                    {names[k]}
                  </text>
                </g>
              )
            })}
          </g>
        )
      })
    },
    /** The same choices for a screen reader: the ranges' ends as radios, the rim as checkboxes. */
    choices(): ReactNode {
      return (
        <div className="steer-sr">
          <div role="radiogroup" aria-label={t('Highest permission')}>
            {PERMISSIONS.map((x, k) => (
              <button key={x.id} type="button" role="radio" aria-checked={k === modeHi} disabled={k > topMode} tabIndex={-1} onClick={() => setModeHi(k)}>
                {MODES.find((m) => m.id === x.id)!.label}
              </button>
            ))}
          </div>
          {(['lo', 'hi'] as const).map((which) => (
            <div key={which} role="radiogroup" aria-label={which === 'lo' ? t('Lowest effort') : t('Highest effort')}>
              {EFFORT_RING.slice(1).map((x, j) => (
                <button key={x.id} type="button" role="radio" aria-checked={eff[which === 'lo' ? 0 : 1] === j + 1} tabIndex={-1} onClick={() => moveEff(which, j + 1)}>
                  {EFFORTS.find((e) => e.id === x.id)?.label ?? x.short}
                </button>
              ))}
            </div>
          ))}
          <div role="group" aria-label={t('Allowed models')}>
            {rim.map((m, k) => (
              <button key={k} type="button" role="checkbox" aria-checked={allowed[k]} disabled={!m.installed} tabIndex={-1} onClick={() => toggle(k, false)}>
                {m.label}
              </button>
            ))}
          </div>
        </div>
      )
    },
  }
}

const boxOf = (b: { x: number; y: number; width: number; height: number }) => ({ x: f(b.x), y: f(b.y), width: f(b.width), height: b.height })
