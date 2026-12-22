// Crew steering (docs/CREW-STEERING.md, canvas page Steering, S1–S6): a
// mate's permission, provider, model and effort from one control. The knob,
// a small gauge, sits right of the model chip; pressed, a small fan of four
// rings opens upward from it, in a layer over the whole window. Angle picks
// an option, distance a ring. Names show only as you steer.
// The geometry is lib/steer.ts; this file draws it and takes input.

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { agentOf, agentView, type AgentView } from '../lib/agents.ts'
import { EFFORTS, MODES } from '../lib/commands-builtin.ts'
import { t } from '../lib/i18n/index.ts'
import { hint, keyLabel, matches, modDown } from '../lib/keys.ts'
import { steerSound } from '../lib/sound.ts'
import {
  arc,
  band,
  DOT,
  edge,
  EFFORT_RING,
  f,
  FUTURE,
  FUTURE_INSET,
  GLYPH,
  HUB,
  hit,
  marks,
  mid,
  modelsOf,
  moveEnd,
  nearerEnd,
  nearOf,
  OPEN_BOUNDS,
  PAD,
  PERMISSIONS,
  placeNames,
  placeOf,
  plateOf,
  point,
  polar,
  providersOf,
  RADII,
  rangesOf,
  readoutAt,
  readoutBox,
  rimAllowed,
  RINGS,
  ringMatches,
  scaleFor,
  sectorAt,
  step,
  svgBaseline,
  SWING,
  tiersOf,
  wedge,
  widthOf,
  type Bounds,
  type Box,
  type Provider,
  type Ring,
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

/**
 * The steer mark, wherever steering is meant: a small gauge, its arc open at
 * the bottom and its needle up and right, in the one ink. `dot` marks a mate
 * the Captain last changed.
 */
export function SteerGlyph({ size = 14, dot = false }: { size?: number; dot?: boolean }) {
  return (
    <svg className="steer-glyph" width={size} height={size} viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth={14 / size} strokeLinecap="round" aria-hidden>
      <path d={GLYPH.arc} />
      <path d={GLYPH.needle} />
      <circle cx={GLYPH.pivot.x} cy={GLYPH.pivot.y} r={GLYPH.pivot.r} fill="currentColor" stroke="none" />
      {dot && <circle className="steer-captain-dot" cx={12.2} cy={1.8} r={1.8} stroke="none" />}
    </svg>
  )
}

/** Whether a closed knob reads as steered: by anyone. */
export const knobFill = (steer?: { by: string } | null) => (steer?.by ? 1 : 0)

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
 * its line. `fill` says whether it is steered; `captain` marks a mate the
 * Captain last changed.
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
      className={`steer-knob${open ? ' open' : ''}${fill > 0 ? ' steered' : ''}`}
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
      <SteerGlyph size={14} dot={captain} />
    </button>
  )
}

// ---- the wheel ----

/** The word each ring reads by. */
const ringWord = (i: Ring) => [t('permission'), t('provider'), t('model'), t('effort')][i]!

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

/** One run of the readout: `dim` for the rest, `live` for the ring in play. */
type Part = { text: string; tone: 'dim' | 'live' }

/** The readout's runs, in ring order, a `›` between each. */
const chain = (runs: readonly Part[]): Part[] => runs.flatMap((x, i) => (i ? [{ text: '›', tone: 'dim' as const }, x] : [x]))

/** The readout's least margin from the window's edge. */
const EDGE = 20

/** The wheel, its readout and its hints, over the window. */
export function SteerWheel(p: WheelProps) {
  const { at, agents, current } = p
  const tiers = useMemo(() => tiersOf(agents, current.model), [agents, current.model])
  const start = useMemo(() => placeOf(tiers, current.model), [tiers, current.model])
  // Permission, provider, effort; the model is the provider's pick.
  const [cand, setCand] = useState<[number, number, number]>(() => [
    Math.max(0, PERMISSIONS.findIndex((x) => x.id === current.mode)),
    start.p,
    Math.max(0, EFFORT_RING.findIndex((x) => x.id === (current.effort ?? null))),
  ])
  // The model picked on each provider: its current one, or its default until one is picked.
  const [picks, setPicks] = useState<number[]>(() => tiers.map((_, i) => (i === start.p ? start.m : 0)))
  const modeOff = !!p.fixed?.mode
  const [ring, setRing] = useState<Ring>(() => (p.crew?.start === 'crew' || !modeOff ? 0 : 1))
  const [set, setSet] = useState<boolean[]>([false, false, false, false])
  const [typed, setTyped] = useState('')
  const [phase, setPhase] = useState<Phase>('opening')
  const [crewMode, setCrewMode] = useState(p.crew?.start === 'crew')
  const crew = useCrew(p.crew?.bounds ?? null, tiers, agents, at.x)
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

  const scale = scaleFor(at.y - 8)
  const R = RADII.map((r) => r * scale)
  // The knob doesn't move. Where the window can't hold a side of the fan and its names, its hub slides in just enough.
  const side = R[3]! * Math.sin((SWING * Math.PI) / 180) + 90
  const cx = Math.min(Math.max(at.x, side + 8), Math.max(side + 8, view.w - side - 8))
  const cy = at.y

  const provider = tiers[cand[1]]
  const pick = picks[cand[1]] ?? 0
  const model = provider?.models[pick]
  // Effort comes last: it waits, drawn but skipped, where it doesn't reach the chosen provider.
  const effortOff = !!p.fixed?.effort || !agentView(provider?.agent ?? agentOf(current.model).id)?.effort
  const off = (i: number) => (i === 0 ? modeOff : i === 3 ? effortOff : false)
  /** The candidate on ring `r`. */
  const kOf = (r: Ring) => [cand[0], cand[1], pick, cand[2]][r]!
  const names = [PERMISSIONS.map((x) => x.short), tiers.map((x) => x.name), provider?.models.map((m) => m.short) ?? [], EFFORT_RING.map((x) => x.short)]
  const counts = names.map((x) => x.length)
  // Typing filters the provider or the model ring while it is in play.
  const wordsOf = (r: Ring) => (r === 1 ? tiers.map((x) => [x.name, x.label, x.agent]) : r === 2 ? (provider?.models.map((m) => [m.short, m.label, m.id ?? '']) ?? []) : names[r]!.map((x) => [x]))
  // What the wheel may land on: this Mac has it, and the current login will
  // take it. A held model keeps its sector, drawn and named, and refuses.
  const installedOn = (r: Ring) => (r === 1 ? tiers.map((x) => x.installed && !x.held) : r === 2 ? (provider?.models.map((m) => m.installed && !m.held) ?? []) : names[r]!.map(() => true))
  const okOn = (r: Ring, q = typed): boolean[] => {
    const lit = r === ring ? ringMatches(wordsOf(r), q) : names[r]!.map(() => true)
    return installedOn(r).map((v, k) => v && lit[k]!)
  }

  const settings = (): Settings => ({
    mode: modeOff ? current.mode : PERMISSIONS[cand[0]]!.id,
    effort: effortOff ? current.effort : EFFORT_RING[cand[2]]!.id,
    model: model?.id ?? current.model,
  })

  // Every change of state goes through these: a ring change, an option crossed, a set, a leave.
  const close = useCallback((after?: () => void) => {
    setPhase('closing')
    window.setTimeout(() => (after?.(), p.onClose()), matchMedia('(prefers-reduced-motion: reduce)').matches ? 100 : 140)
  }, [p])
  const leave = () => (steerSound('remove', at.x), close())
  const commit = () => {
    if (crewMode && p.crew) return (steerSound('pin', at.x), close(() => p.crew!.onSet(crew.bounds)))
    const next = settings()
    // The catalog can turn a model down while the wheel is open, under a
    // candidate already parked on it. A model this login now holds is a
    // sector the wheel never landed on: the mate keeps the model it runs,
    // and the rest of the change still takes. The model it already runs is
    // not a change, so a held one never blocks a mode or an effort.
    const denied = (next.model ?? null) !== (current.model ?? null) && !!model?.held
    if (denied) next.model = current.model
    // Opening and pressing ↵ changes nothing.
    const same = next.mode === current.mode && (next.effort ?? null) === (current.effort ?? null) && (next.model ?? null) === (current.model ?? null)
    steerSound(denied ? 'disabled' : same ? 'remove' : 'take', at.x)
    close(same ? undefined : () => p.onCommit(next))
  }

  // A ring changed or an option was crossed: its click, never on opening. A new provider is one cross, though its model changes too.
  const heard = useRef({ ring, cand, pick })
  useEffect(() => {
    const was = heard.current
    heard.current = { ring, cand, pick }
    if (ring !== was.ring) return steerSound('ring', at.x)
    const k = cand.findIndex((v, i) => v !== was.cand[i])
    if (k >= 0) return steerSound('cross', at.x, cand[k])
    if (pick !== was.pick) steerSound('cross', at.x, pick)
  }, [ring, cand, pick, at.x])
  // ↑ sets the ring you leave; a ring that can't be taken is skipped.
  const go = (to: number) => {
    const dir = to > ring ? 1 : -1
    let r = Math.max(0, Math.min(3, to))
    while (off(r) && r + dir >= 0 && r + dir <= 3) r += dir
    if (off(r) || r === ring) return
    if (r > ring) setSet((s) => s.map((v, i) => v || (i >= ring && i < r && !off(i))))
    setTyped('')
    setRing(r as Ring)
  }
  const choose = (r: Ring, k: number) => {
    if (r === 2) return setPicks((ps) => (ps[cand[1]] === k ? ps : ps.map((v, i) => (i === cand[1] ? k : v))))
    const i = r === 3 ? 2 : r
    setCand((c) => (c[i] === k ? c : (c.map((v, j) => (j === i ? k : v)) as [number, number, number])))
  }

  // The pointer: its angle picks the sector, its distance the ring. Out through a ring sets it.
  const track = (x: number, y: number, down = false) => {
    const h = hit(x - cx, y - cy, counts, scale)
    if (!h) return
    if (crewMode) {
      const r = grab.current ?? h.ring
      const where = `${r}:${h.sector}`
      if (crew.refuses(r, h.sector) && landed.current !== where) steerSound('disabled', at.x)
      landed.current = where
      // A drag keeps to the ring it grabbed.
      if (down) grab.current = h.ring
      return crew.point(r, h.sector, down)
    }
    // Past the model ring, a waiting effort ring is the model ring's still.
    const r: Ring = h.ring === 3 && effortOff ? 2 : h.ring
    const sector = r === h.ring ? h.sector : sectorAt(polar(x - cx, y - cy).deg, counts[r]!)
    const refused = off(r) || !okOn(r)[sector]
    const where = `${r}:${cand[1]}:${sector}`
    if (refused && landed.current !== where) steerSound('disabled', at.x)
    landed.current = where
    go(r)
    if (!refused) choose(r, sector)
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
      if (d && moved.current) track(e.clientX, e.clientY)
    }
    const up = (e: PointerEvent) => {
      const d = dragging.current
      if (!d) return
      dragging.current = null
      grab.current = null
      setHeld(false)
      steerSound('release', at.x)
      // A click on the knob only opens it; a drag commits where it lets go, and leaves when let go outside. Crew mode waits for ↵.
      if (moved.current && !crewMode) release(e.clientX, e.clientY)
      moved.current = false
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    return () => (window.removeEventListener('pointermove', move), window.removeEventListener('pointerup', up))
  })

  const onKey = (e: React.KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return
    const stop = () => (e.preventDefault(), e.stopPropagation())
    if (matches(e, 'wheel-leave')) return (stop(), leave())
    if (matches(e, 'wheel-set')) return (stop(), commit())
    if (crewMode) {
      if (p.crew && matches(e, 'wheel-crew')) return (e.preventDefault(), setRing(modeOff ? 1 : 0), setCrewMode(false))
      if (crew.key(e, ring, (r) => setRing(r))) e.preventDefault()
      else if (e.key === 'Tab') e.preventDefault()
      return
    }
    if (p.crew && matches(e, 'wheel-crew')) return (e.preventDefault(), setRing(0), setCrewMode(true))
    const ringStep = keyIndexOf(e, 'wheel-ring')
    if (ringStep >= 0) return (e.preventDefault(), go(ring + (ringStep === 0 ? 1 : -1)))
    const opt = keyIndexOf(e, 'wheel-option')
    if (opt >= 0) {
      e.preventDefault()
      if (!off(ring)) choose(ring, step(okOn(ring), kOf(ring), opt === 0 ? -1 : 1))
      return
    }
    // Typing filters the provider or the model ring in play; the candidate moves to the first that matches.
    if ((ring === 1 || ring === 2) && (e.key === 'Backspace' || (e.key.length === 1 && !modDown(e) && !e.ctrlKey && !e.altKey && e.key !== ' '))) {
      e.preventDefault()
      const next = e.key === 'Backspace' ? typed.slice(0, -1) : typed + e.key
      setTyped(next)
      const ok = okOn(ring, next)
      if (!ok[kOf(ring)] && ok.includes(true)) choose(ring, ok.indexOf(true))
      return
    }
    // The keyboard stays in the wheel: tab and the rest go nowhere else.
    if (e.key === 'Tab') e.preventDefault()
  }

  const s = settings()
  const live = RINGS.filter((i) => !off(i))
  const parts: Part[] = crewMode ? crew.readout(ring) : chain(live.map((i) => ({ text: names[i]![kOf(i)] ?? '', tone: i === ring ? 'live' : 'dim' })))
  const text = parts.map((x) => x.text).join(' ')
  const said = crewMode
    ? crew.said(ring)
    : `${ringWord(ring)}: ${names[ring]![kOf(ring)] ?? ''} · ${[modeOff ? null : MODES.find((m) => m.id === s.mode)?.label, model?.label, effortOff ? null : EFFORTS.find((x) => x.id === (s.effort ?? null))?.label].filter(Boolean).join(', ')}`
  const fill = crewMode ? 1 : set.filter((v, i) => v && !off(i)).length / live.length
  const label = crewMode ? t('Crew bounds') : t('Steer {name}', { name: p.name })
  // The readout sits on the axis beyond the outer ring, where no name reaches; a long one slides along its line to stay in the window.
  const at0 = readoutAt(cx, cy, R[3]!)
  const half = widthOf(text) / 2
  const ro = { ...at0, x: Math.min(Math.max(at0.x, half + EDGE), Math.max(half + EDGE, view.w - half - EDGE)) }
  // Names give way to the readout and to the window's edge.
  const blocked = [readoutBox(ro.x, ro.y, text)]

  // Hints sit right of the knob, or left of it where the window ends.
  const keys = { set: hint('wheel-set') ?? '' }
  const hints = crewMode
    ? [t('drag a handle'), t('{key} ring', { key: '↑↓' }), t('{key} allow or drop', { key: keyLabel('Space').toLowerCase() }), t('{key} set bounds', { key: keys.set }), t('{key} leave', { key: 'esc' })]
    : [t('{key} ring', { key: '↑↓' }), t('{key} choose', { key: '←→' }), t('{key} set all four', { key: keys.set }), t('{key} leave', { key: 'esc' })]
  const room = view.w - cx > 360

  return createPortal(
    <div
      className={`steer-layer ${phase}`}
      onPointerDown={(e) => {
        // Pressing in the fan starts a drag that commits where it lets go; pressing outside leaves.
        if (!hit(e.clientX - cx, e.clientY - cy, counts, scale)) return leave()
        dragging.current = { x: e.clientX, y: e.clientY, pointerId: e.pointerId }
        moved.current = true
        setHeld(true)
        steerSound('grab', at.x)
        track(e.clientX, e.clientY, true)
      }}
    >
      <div ref={dialog} className="steer-dialog" role="dialog" aria-modal="true" aria-label={label} tabIndex={-1} onKeyDown={onKey}>
        <svg className="steer-fan" width={view.w} height={view.h} aria-hidden style={{ '--cx': `${cx}px`, '--cy': `${cy}px` } as CSSProperties}>
          {crewMode ? (
            crew.draw(cx, cy, R, ring, blocked, view)
          ) : (
            <Face cx={cx} cy={cy} R={R} ring={ring} set={set} off={RINGS.map(off)} cand={RINGS.map(kOf)} names={names} choosable={RINGS.map((i) => okOn(i))} fill={fill} blocked={blocked} bounds={view} />
          )}
          {cx !== at.x && <path className="steer-tether" d={`M${f(at.x)} ${f(at.y)}L${f(cx)} ${f(cy)}`} />}
          <Hub cx={cx} cy={cy} held={held} />
          {(() => {
            const g = readoutBox(ro.x, ro.y, text)
            return <rect className="steer-readout-ground" x={f(g.x)} y={f(g.y)} width={f(g.width)} height={f(g.height)} />
          })()}
          <text className="steer-readout" x={f(ro.x)} y={f(ro.y)} textAnchor="middle" dominantBaseline="middle">
            {parts.map((x, i) => (
              <tspan key={i} data-tone={x.tone}>
                {i ? ` ${x.text}` : x.text}
              </tspan>
            ))}
          </text>
        </svg>
        <p className="steer-sr" aria-live="polite">
          {said}
        </p>
        {p.crew && (
          <p className="steer-switch" role="radiogroup" aria-label={t('What the wheel steers')} style={{ left: cx, top: ro.y - 30 }}>
            <span role="radio" aria-checked={!crewMode} className={crewMode ? '' : 'on'}>
              {t('this chat')}
            </span>
            <span role="radio" aria-checked={crewMode} className={crewMode ? 'on' : ''}>
              {t('the crew')}
            </span>
            <span className="steer-switch-key">{keyLabel('Tab').toLowerCase() === '⇥' ? 'tab' : keyLabel('Tab').toLowerCase()}</span>
          </p>
        )}
        <p className={`steer-hints${room ? '' : ' left'}`} style={room ? { left: cx + 22, top: cy } : { right: view.w - cx + 22, top: cy }}>
          {hints.map((h) => (
            <span key={h}>{h}</span>
          ))}
        </p>
        {crewMode ? (
          crew.choices()
        ) : (
          <Choices ring={ring} cand={RINGS.map(kOf)} tiers={tiers} off={RINGS.map(off)} onPick={(r, k) => (go(r), choose(r, k))} />
        )}
      </div>
    </div>,
    document.body,
  )
}

const keyIndexOf = (e: React.KeyboardEvent, id: 'wheel-ring' | 'wheel-option') => (matches(e, id) ? (e.key === 'ArrowUp' || e.key === 'ArrowLeft' ? 0 : 1) : -1)

/** The open wheel's hub: the 14 px knob with its pip, and reticle ticks while dragged. */
function Hub({ cx, cy, held }: { cx: number; cy: number; held: boolean }) {
  return (
    <g className={`steer-hub-group${held ? ' held' : ''}`}>
      <circle className="steer-hub" cx={f(cx)} cy={f(cy)} r={HUB} />
      <circle className="steer-pip" cx={f(cx)} cy={f(cy)} r={1} />
      {/* The drag reticle: four 5 px ticks beyond the hub, shown while a press drags. */}
      <path
        className="steer-reticle"
        d={[0, 90, 180, 270]
          .map((a) => {
            const q = point(cx, cy, a, HUB + 2)
            const w = point(cx, cy, a, HUB + 7)
            return `M${f(q.x)} ${f(q.y)}L${f(w.x)} ${f(w.y)}`
          })
          .join('')}
      />
    </g>
  )
}

/**
 * The wheel for one mate, as the frames draw it: a backdrop band behind the
 * rings, rings not reached yet faint and dashed and unnamed, set rings with a
 * dot and their one word, the ring in play with its marks, its candidate 3 px
 * and plated with a faint neighbour each side, and the dashed link out to the
 * future knob. Pure: the design frames render it too.
 */
export function Face({ cx, cy, R, ring, set, off, cand, names, choosable, fill, blocked = [], bounds }: { cx: number; cy: number; R: readonly number[]; ring: Ring; set: readonly boolean[]; off: readonly boolean[]; cand: readonly number[]; names: readonly (readonly string[])[]; choosable: readonly (readonly boolean[])[]; fill: number; blocked?: readonly Box[]; bounds?: { w: number; h: number } }) {
  const counts = names.map((x) => x.length)
  const stateOf = (i: Ring) => (i === ring ? 'active' : off[i] || !set[i] ? 'pending' : 'set')
  // Names give way to the future knob too.
  const fut = futureOf(cx, cy, R, ring, cand, counts)
  const knob = { x: fut.x - FUTURE - PAD, y: fut.y - FUTURE - PAD, width: 2 * (FUTURE + PAD), height: 2 * (FUTURE + PAD) }
  const placed = placeNames(
    RINGS.flatMap((i) => {
      const k = cand[i]!
      const g = { ring: i, names: names[i]!, r: R[i]!, selected: k }
      return stateOf(i) === 'active' ? [{ ...g, only: nearOf(counts[i]!, k) }] : stateOf(i) === 'set' ? [{ ...g, only: [k], set: true }] : []
    }),
    ring,
    cx,
    cy,
    [...blocked, knob],
    bounds,
  )
  return (
    <>
      <path className="steer-backdrop" d={band(cx, cy, R[3]!, R[0]!)} />
      {RINGS.map((i) => {
        const state = stateOf(i)
        const r = R[i]!
        const n = counts[i]!
        const k = cand[i]!
        return (
          <g key={i} className={`steer-ring ${state}`} data-ring={i} style={{ animationDelay: `${i * 30}ms` }}>
            <path className={`steer-arc ${state}`} d={arc(cx, cy, r, -SWING, SWING)} />
            {state === 'set' &&
              (() => {
                const d = point(cx, cy, mid(n, k), r)
                return <circle className="steer-dot" cx={f(d.x)} cy={f(d.y)} r={DOT} />
              })()}
            {state === 'active' && <path className="steer-marks" d={marks(cx, cy, r, n)} />}
            {state === 'active' && k >= 0 && k < n && <path className="steer-sector" d={arc(cx, cy, r, edge(n, k), edge(n, k + 1))} />}
          </g>
        )
      })}
      <Link cx={cx} cy={cy} R={R} ring={ring} set={set} off={off} cand={cand} counts={counts} fill={fill} />
      {/* The names last, over every arc, dot and the link. */}
      {RINGS.map((i) => {
        const state = stateOf(i)
        const k = cand[i]!
        return (
          <g key={i} className={`steer-names ${state}`} data-ring={i} style={{ animationDelay: `${i * 30}ms` }}>
            {placed
              .filter((l) => l.ring === i)
              .map((l) => {
                const box = state === 'active' && l.k === k ? plateOf(l.x, l.y, names[i]![l.k]!, l.at) : null
                const tone = l.set ? ' steer-set-word' : box ? ' plated' : ' faint'
                return (
                  <g key={l.k}>
                    {box && <rect className="steer-plate" x={f(box.x)} y={f(box.y)} width={f(box.width)} height={f(box.height)} />}
                    <text className={`steer-name${tone}`} data-off={!l.set && !box && !choosable[i]![l.k] ? '' : undefined} x={f(l.x)} y={f(l.y)} textAnchor={l.at.anchor} dominantBaseline={svgBaseline(l.at.baseline)}>
                      {names[i]![l.k]}
                    </text>
                  </g>
                )
              })}
          </g>
        )
      })}
    </>
  )
}

/** The future knob's centre: inside the ring in play, on its candidate. */
const futureOf = (cx: number, cy: number, R: readonly number[], ring: Ring, cand: readonly number[], counts: readonly number[]) => point(cx, cy, mid(counts[ring]!, Math.max(0, cand[ring]!)), R[ring]! - FUTURE_INSET)

/** The link: solid from the knob through each set ring's dot, dashed to the candidate, ending in the 12 px future knob. */
function Link({ cx, cy, R, ring, set, off, cand, counts, fill }: { cx: number; cy: number; R: readonly number[]; ring: Ring; set: readonly boolean[]; off: readonly boolean[]; cand: readonly number[]; counts: readonly number[]; fill: number }) {
  const pts = [{ x: cx, y: cy }]
  for (let i = 0; i < ring; i++) if (set[i] && !off[i]) pts.push(point(cx, cy, mid(counts[i]!, cand[i]!), R[i]!))
  const fut = futureOf(cx, cy, R, ring, cand, counts)
  const last = pts.at(-1)!
  const solid = pts.length > 1 ? pts.map((q, j) => `${j ? 'L' : 'M'}${f(q.x)} ${f(q.y)}`).join('') : ''
  return (
    <g className="steer-link">
      {solid && <path className="steer-link-solid" d={solid} />}
      <path className="steer-link-dash" d={`M${f(last.x)} ${f(last.y)}L${f(fut.x)} ${f(fut.y)}`} />
      <circle className="steer-future" cx={f(fut.x)} cy={f(fut.y)} r={FUTURE} />
      {fill > 0 && <path className="steer-fill" d={wedge(fut.x, fut.y, FUTURE - 1.5, fill)} />}
    </g>
  )
}

/**
 * The same choices as a visually hidden list (spec "Accessibility"): each
 * ring a radiogroup of every option by its full name, whatever the wheel
 * names on screen; the model ring offers the chosen provider's models.
 */
function Choices({ ring, cand, tiers, off, onPick }: { ring: Ring; cand: readonly number[]; tiers: readonly Provider[]; off: readonly boolean[]; onPick(r: Ring, k: number): void }) {
  const prov = tiers[cand[1]!]
  const groups: { ring: Ring; items: { key: string; label: string; disabled: boolean }[] }[] = [
    { ring: 0, items: PERMISSIONS.map((x) => ({ key: x.id, label: MODES.find((m) => m.id === x.id)!.label, disabled: off[0]! })) },
    { ring: 1, items: tiers.map((x) => ({ key: x.agent, label: x.label, disabled: !x.installed || !!x.held })) },
    { ring: 2, items: prov?.models.map((m, k) => ({ key: String(k), label: m.label, disabled: !m.installed || !!m.held })) ?? [] },
    { ring: 3, items: EFFORTS.map((e, k) => ({ key: String(k), label: e.label, disabled: off[3]! })) },
  ]
  return (
    <div className="steer-sr">
      {groups.map((g) => (
        <div key={g.ring} role="radiogroup" aria-label={ringWord(g.ring)} aria-disabled={(g.ring === 0 || g.ring === 3) && off[g.ring] ? true : undefined} data-active={ring === g.ring || undefined}>
          {g.items.map((x, k) => (
            <button key={x.key} type="button" role="radio" aria-checked={cand[g.ring] === k} disabled={x.disabled} tabIndex={-1} onClick={() => onPick(g.ring, k)}>
              {x.label}
            </button>
          ))}
        </div>
      ))}
    </div>
  )
}

// ---- crew mode (S6): the same four rings, ranges and allow-sets ----

/**
 * Crew mode's state: the highest permission, which providers and which of
 * each provider's models the crew may use, and the effort range.
 */
function useCrew(start: Bounds | null, tiers: readonly Provider[], agents: readonly AgentView[], x: number) {
  const from = start ?? OPEN_BOUNDS
  const rim = useMemo(() => tiers.flatMap((x) => x.models), [tiers])
  const offset = (pi: number) => tiers.slice(0, pi).reduce((n, x) => n + x.models.length, 0)
  const r0 = rangesOf(from)
  // With "ask me before auto" on, auto stays outside the bounds: its sector is drawn but can't be reached.
  const topMode = from.rules.ask_before_auto ? PERMISSIONS.findIndex((x) => x.id === 'auto') - 1 : PERMISSIONS.length - 1
  const [modeHi, setModeHiRaw] = useState(Math.min(r0.modeHi, topMode))
  const setModeHi = (v: number | ((m: number) => number)) => setModeHiRaw((m) => Math.max(0, Math.min(topMode, typeof v === 'function' ? v(m) : v)))
  const [eff, setEff] = useState<[number, number]>([r0.effLo, r0.effHi])
  const [end, setEnd] = useState<'lo' | 'hi'>('hi')
  // No bounds yet: every model the Mac has starts allowed.
  const [allowed, setAllowed] = useState<boolean[]>(() => (from.models.length ? rimAllowed(rim, from.models) : rim.map((m) => m.installed)))
  const [prov, setProv] = useState(() => Math.max(0, tiers.findIndex((x) => x.installed)))
  const [focus, setFocus] = useState(0)
  // A range end moved, a provider or model allowed or dropped, an option crossed: its sound, never on opening.
  const heard = useRef({ modeHi, eff, allowed, prov, focus })
  useEffect(() => {
    const was = heard.current
    heard.current = { modeHi, eff, allowed, prov, focus }
    if (modeHi !== was.modeHi) steerSound('ruler', x, modeHi, topMode)
    const end = eff.findIndex((v, i) => v !== was.eff[i])
    if (end >= 0) steerSound('ruler', x, eff[end]! - 1, EFFORT_RING.length - 2)
    if (allowed !== was.allowed) steerSound('toggle', x)
    if (prov !== was.prov) steerSound('cross', x, prov)
    else if (focus !== was.focus) steerSound('cross', x, focus)
  }, [modeHi, eff, allowed, prov, focus, topMode, x])

  const models = modelsOf(rim, allowed)
  const bounds: Bounds = { ...from, max_mode: PERMISSIONS[modeHi]!.id, effort_min: EFFORT_RING[eff[0]]!.id!, effort_max: EFFORT_RING[eff[1]]!.id!, models }
  const moveEff = (which: 'lo' | 'hi', to: number) => setEff(([lo, hi]) => moveEnd(lo, hi, which, to, 1, EFFORT_RING.length - 1))
  /** Allows or drops the models `mine` picks; the set is never empty, so the last allowed model stays. */
  const toggleWhere = (mine: (i: number) => boolean) =>
    setAllowed((a) => {
      const on = !rim.every((m, i) => !mine(i) || !m.installed || a[i])
      const next = a.map((v, i) => (mine(i) && rim[i]!.installed ? on : v))
      return next.includes(true) ? next : a
    })
  const toggleProvider = (pi: number) => toggleWhere((i) => rim[i]!.agent === tiers[pi]?.agent)
  const toggleModel = (pi: number, k: number) => toggleWhere((i) => i === offset(pi) + k)
  const shareOf = (pi: number) => {
    const own = tiers[pi]!.models.map((_, k) => allowed[offset(pi) + k]!)
    return own.every(Boolean) ? 'all' : own.some(Boolean) ? 'some' : 'none'
  }
  const toProvider = (k: number) => (setProv(k), setFocus(0))
  const providers = providersOf(models, agents)
    .filter((x) => x.allowed)
    .map((x) => x.name)
    .join(' ')
  // The readout's short form of the set: every model, a few providers and a count, or, while the model ring is in play, its provider's share.
  const inSet = tiers.map((_, i) => shareOf(i))
  const own = tiers[prov]?.models.filter((_, k) => allowed[offset(prov) + k]).length ?? 0
  const summary = (ring: Ring) =>
    ring === 2
      ? t('{provider}: {n} of {of}', { provider: tiers[prov]?.name ?? '', n: String(own), of: String(tiers[prov]?.models.length ?? 0) })
      : inSet.every((v, i) => v === 'all' || !tiers[i]!.installed)
        ? t('all models')
        : (() => {
            const on = tiers.filter((_, i) => inSet[i] !== 'none').map((x) => x.name)
            return on.length <= 2 ? on.join(' ') : `${on.slice(0, 2).join(' ')} +${on.length - 2}`
          })()
  const mode = t('up to {mode}', { mode: PERMISSIONS[modeHi]!.short })
  const range = `${EFFORT_RING[eff[0]]!.short}–${EFFORT_RING[eff[1]]!.short}`

  return {
    bounds,
    /** What the pointer can't take: auto past "ask me before auto", a provider or a model this Mac lacks. */
    refuses: (r: Ring, k: number) => (r === 0 ? k > topMode : r === 1 ? !tiers[k]?.installed : r === 2 && !tiers[prov]?.models[k]?.installed),
    readout: (ring: Ring): Part[] => [
      { text: t('crew'), tone: 'dim' },
      ...chain([
        { text: mode, tone: ring === 0 ? 'live' : 'dim' },
        { text: summary(ring), tone: ring === 1 || ring === 2 ? 'live' : 'dim' },
        { text: range, tone: ring === 3 ? 'live' : 'dim' },
      ]),
    ],
    /** The screen reader's copy, with every allowed provider named. */
    said: (ring: Ring) => `${t('crew')} ${mode} › ${ring === 2 ? `${summary(ring)} · ` : ''}${providers} › ${range}`,
    /** The pointer on a ring: `down` grabs the nearer handle, or allows or drops a provider or a model. */
    point(r: Ring, k: number, down: boolean) {
      if (r === 0) setModeHi(k)
      else if (r === 3) {
        const which = down ? nearerEnd(eff[0], eff[1], k) : end
        if (down) setEnd(which)
        moveEff(which, k)
      } else if (r === 1) {
        if (k !== prov) toProvider(k)
        if (down) toggleProvider(k)
      } else {
        setFocus(k)
        if (down) toggleModel(prov, k)
      }
    },
    key(e: React.KeyboardEvent, ring: Ring, setRing: (r: Ring) => void): boolean {
      const ringStep = keyIndexOf(e, 'wheel-ring')
      if (ringStep >= 0) return (setRing(Math.max(0, Math.min(3, ring + (ringStep === 0 ? 1 : -1))) as Ring), true)
      const far = matches(e, 'wheel-far-end')
      if (far || matches(e, 'wheel-option')) {
        const dir = e.key === 'ArrowLeft' ? -1 : 1
        if (ring === 0) setModeHi((m) => m + dir)
        else if (ring === 3) {
          const which = far ? (end === 'lo' ? 'hi' : 'lo') : end
          moveEff(which, eff[which === 'lo' ? 0 : 1] + dir)
        } else if (ring === 1) {
          const to = step(tiers.map((x) => x.installed), prov, dir)
          if (to !== prov) toProvider(to)
        } else setFocus((k) => step(tiers[prov]!.models.map((m) => m.installed), k, dir))
        return true
      }
      if ((ring === 1 || ring === 2) && matches(e, 'wheel-toggle')) {
        if (ring === 1 || e.shiftKey) toggleProvider(prov)
        else toggleModel(prov, focus)
        return true
      }
      return false
    },
    draw(cx: number, cy: number, R: readonly number[], ring: Ring, blocked: readonly Box[], bounds: { w: number; h: number }): ReactNode {
      const names = [PERMISSIONS.map((x) => x.short), tiers.map((x) => x.name), tiers[prov]?.models.map((m) => m.short) ?? [], EFFORT_RING.map((x) => x.short)]
      const ranges: Partial<Record<Ring, [number, number]>> = { 0: [0, modeHi], 3: [eff[0], eff[1]] }
      const focusOf = (i: Ring) => [modeHi, prov, focus, eff[end === 'lo' ? 0 : 1]][i]!
      const share = (i: Ring, k: number): 'all' | 'some' | 'none' =>
        i === 1 ? shareOf(k) : i === 2 ? (allowed[offset(prov) + k] ? 'all' : 'none') : k >= ranges[i]![0] && k <= ranges[i]![1] ? 'all' : 'none'
      // Only the ring in play names anything: a range its two ends, a set its candidate and a neighbour each side.
      const placed = placeNames([{ ring, names: names[ring]!, r: R[ring]!, selected: focusOf(ring), only: ranges[ring] ? [...new Set(ranges[ring])] : nearOf(names[ring]!.length, focusOf(ring)) }], ring, cx, cy, blocked, bounds)
      return (
        <>
          <path className="steer-backdrop" d={band(cx, cy, R[3]!, R[0]!)} />
          {RINGS.map((i) => {
            const n = names[i]!.length
            const r = R[i]!
            const range = ranges[i]
            return (
              <g key={i} className={`steer-ring range${i === ring ? ' focused' : ''}`} data-ring={i} style={{ animationDelay: `${i * 30}ms` }}>
                <path className={`steer-arc ${i === ring ? 'active' : 'range'}`} d={arc(cx, cy, r, -SWING, SWING)} />
                <path className={`steer-marks${i === ring ? '' : ' dim'}`} d={marks(cx, cy, r, n)} />
                {names[i]!.map((_, k) => share(i, k) !== 'none' && <path key={`s${k}`} className={`steer-sector${share(i, k) === 'some' ? ' some' : ''}${i === ring ? '' : ' dim'}`} d={arc(cx, cy, r, edge(n, k) + 0.7, edge(n, k + 1) - 0.7)} />)}
                {range &&
                  [edge(n, range[0]), edge(n, range[1] + 1)].map((a, j) => {
                    const q = point(cx, cy, a, r)
                    return <circle key={`h${j}`} className="steer-handle" cx={f(q.x)} cy={f(q.y)} r={3} />
                  })}
              </g>
            )
          })}
          {/* The names last, over every arc and handle: the ring in play's alone. */}
          <g className="steer-names focused" data-ring={ring}>
            {placed.map((l) => {
              const box = l.k === focusOf(ring) ? plateOf(l.x, l.y, names[ring]![l.k]!, l.at) : null
              // A range's other end reads plainly; a set's neighbours are faint.
              const tone = box ? ' plated' : ranges[ring] && !(ring === 0 && l.k > topMode) ? '' : ' faint'
              return (
                <g key={l.k}>
                  {box && <rect className="steer-plate" x={f(box.x)} y={f(box.y)} width={f(box.width)} height={f(box.height)} />}
                  <text className={`steer-name${tone}`} x={f(l.x)} y={f(l.y)} textAnchor={l.at.anchor} dominantBaseline={svgBaseline(l.at.baseline)}>
                    {names[ring]![l.k]}
                  </text>
                </g>
              )
            })}
          </g>
        </>
      )
    },
    /** The same choices for a screen reader: the ranges' ends as radios, every provider's models as checkboxes. */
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
          {tiers.map((x, pi) => (
            <div key={x.agent} role="group" aria-label={t('Allowed models: {provider}', { provider: x.label })}>
              {x.models.map((m, k) => (
                <button key={k} type="button" role="checkbox" aria-checked={allowed[offset(pi) + k]} disabled={!m.installed} tabIndex={-1} onClick={() => toggleModel(pi, k)}>
                  {m.label}
                </button>
              ))}
            </div>
          ))}
          {(['lo', 'hi'] as const).map((which) => (
            <div key={which} role="radiogroup" aria-label={which === 'lo' ? t('Lowest effort') : t('Highest effort')}>
              {EFFORT_RING.slice(1).map((x, j) => (
                <button key={x.id} type="button" role="radio" aria-checked={eff[which === 'lo' ? 0 : 1] === j + 1} tabIndex={-1} onClick={() => moveEff(which, j + 1)}>
                  {EFFORTS.find((e) => e.id === x.id)?.label ?? x.short}
                </button>
              ))}
            </div>
          ))}
        </div>
      )
    },
  }
}
