// Crew steering (docs/CREW-STEERING.md, canvas page Steering, S1–S6): a
// mate's permission, effort and model from one control. The knob, a small
// gauge, sits right of the model chip; pressed, a small fan of three rings
// opens upward from it, in a layer over the whole window. Angle picks an
// option, distance a ring. The rim first offers the providers, dashed;
// carrying the knob through one opens its models on a solid rim.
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
  placeNames,
  readoutBox,
  marks,
  mid,
  modelsOf,
  moveEnd,
  nearerEnd,
  OPEN_BOUNDS,
  PERMISSIONS,
  placeOf,
  plateOf,
  point,
  providersOf,
  RADII,
  rangesOf,
  readoutAt,
  rimAllowed,
  scaleFor,
  step,
  svgBaseline,
  SWING,
  tierMatches,
  tiersOf,
  wedge,
  widthOf,
  type Bounds,
  type Box,
  type Provider,
  type Ring,
  type Settings,
  type Tier,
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

/** The word each ring reads by in the readout. */
const ringWord = (i: Ring) => [t('permission'), t('effort'), t('provider')][i]!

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

/** One run of the readout: `dim` for where you are, `live` for what you would get. */
type Part = { text: string; tone: 'dim' | 'live' }

/** The readout's least margin from the window's edge. */
const EDGE = 20

/** The wheel, its readout and its hints, over the window. */
export function SteerWheel(p: WheelProps) {
  const { at, agents, current } = p
  const tiers = useMemo(() => tiersOf(agents, current.model), [agents, current.model])
  const start = useMemo(() => placeOf(tiers, current.model), [tiers, current.model])
  const [cand, setCand] = useState<[number, number, number]>(() => [
    Math.max(0, PERMISSIONS.findIndex((x) => x.id === current.mode)),
    Math.max(0, EFFORT_RING.findIndex((x) => x.id === (current.effort ?? null))),
    start.p,
  ])
  // The model picked on each provider's tier; a provider not yet opened offers its default.
  const [picks, setPicks] = useState<number[]>(() => tiers.map((_, i) => (i === start.p ? start.m : 0)))
  const [tier, setTier] = useState<Tier>('providers')
  const modeOff = !!p.fixed?.mode
  // The first ring this one can take; crew mode starts on ring 1, whose ranges every agent takes.
  const firstRing = (): Ring => (!modeOff ? 0 : p.fixed?.effort || !agentView(agentOf(current.model).id)?.effort ? 2 : 1)
  const [ring, setRing] = useState<Ring>(() => (p.crew?.start === 'crew' ? 0 : firstRing()))
  const [set, setSet] = useState<[boolean, boolean, boolean]>([false, false, false])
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
  const [reach, setReach] = useState(0)
  const dialog = useRef<HTMLDivElement>(null)
  const [view, setView] = useState(() => ({ w: window.innerWidth, h: window.innerHeight }))
  useLayoutEffect(() => {
    const on = () => setView({ w: window.innerWidth, h: window.innerHeight })
    window.addEventListener('resize', on)
    return () => window.removeEventListener('resize', on)
  }, [])

  const scale = scaleFor(at.y - 8)
  const R = RADII.map((r) => r * scale) as unknown as [number, number, number]
  // The knob doesn't move. Where the window can't hold a side of the fan and its names, its hub slides in just enough.
  const side = R[2] * Math.sin((SWING * Math.PI) / 180) + 90
  const cx = Math.min(Math.max(at.x, side + 8), Math.max(side + 8, view.w - side - 8))
  const cy = at.y

  const provider = tiers[cand[2]]
  const model = provider?.models[picks[cand[2]] ?? 0]
  const effortOff = !!p.fixed?.effort || !agentView(provider?.agent ?? agentOf(current.model).id)?.effort
  const off = (i: number) => (i === 0 ? modeOff : i === 1 ? effortOff : false)
  // The rim's sectors on the tier it shows, and which are lit by what was typed.
  const rimNames = tier === 'providers' ? tiers.map((x) => x.name) : (provider?.models.map((m) => m.short) ?? [])
  const lit = useMemo(
    () => tierMatches(tier === 'providers' ? tiers.map((x) => [x.name, x.label, x.agent]) : (provider?.models.map((m) => [m.short, m.label, m.id ?? '']) ?? []), typed),
    [tier, tiers, provider, typed],
  )
  const choosable = tier === 'providers' ? tiers.map((x, i) => x.installed && lit[i]!) : (provider?.models.map((m, i) => m.installed && lit[i]!) ?? [])
  const rimAt = tier === 'providers' ? cand[2] : (picks[cand[2]] ?? 0)
  const counts = [PERMISSIONS.length, EFFORT_RING.length, rimNames.length]
  const okOn = (r: Ring): boolean[] => (r === 2 ? choosable : new Array(counts[r]).fill(true))
  const at3 = (r: Ring) => (r === 2 ? rimAt : cand[r])

  const settings = (): Settings => ({
    mode: modeOff ? current.mode : PERMISSIONS[cand[0]]!.id,
    effort: effortOff ? current.effort : EFFORT_RING[cand[1]]!.id,
    model: model?.id ?? current.model,
  })

  // Every change of state goes through these: a ring change, an option crossed, a tier entered or left, a set, a leave.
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

  // A ring changed, the rim went from providers to models or back, or an option was crossed: its click, never on opening.
  const pick = picks[cand[2]] ?? 0
  const heard = useRef({ ring, cand, tier, pick })
  useEffect(() => {
    const was = heard.current
    heard.current = { ring, cand, tier, pick }
    if (ring !== was.ring || tier !== was.tier) return steerSound('ring', at.x)
    const k = cand.findIndex((v, i) => v !== was.cand[i])
    if (k >= 0) return steerSound('cross', at.x, cand[k])
    if (pick !== was.pick) steerSound('cross', at.x, pick)
  }, [ring, cand, tier, pick, at.x])
  // ↑ sets the ring you leave; effort is skipped where it doesn't reach the agent. Leaving the rim shows its providers again.
  const go = (to: number) => {
    const dir = to > ring ? 1 : -1
    let r = Math.max(0, Math.min(2, to))
    while (off(r) && r + dir >= 0 && r + dir <= 2) r += dir
    if (off(r) || r === ring) return
    if (r > ring) setSet((s) => s.map((v, i) => v || (i >= ring && i < r && !off(i))) as [boolean, boolean, boolean])
    if (r < 2) (setTier('providers'), setTyped(''))
    setRing(r as Ring)
  }
  const choose = (r: Ring, k: number) => {
    if (r === 2 && tier === 'models') return setPicks((ps) => (ps[cand[2]] === k ? ps : ps.map((v, i) => (i === cand[2] ? k : v))))
    setCand((c) => (c[r] === k ? c : (c.map((v, i) => (i === r ? k : v)) as [number, number, number])))
  }
  /** Opens the candidate provider's models. */
  const enter = () => {
    if (!provider?.installed) return
    setTier('models')
    setTyped('')
  }
  const back = () => (setTier('providers'), setTyped(''))

  // The pointer: its angle picks the sector, its distance the ring. Out through a ring sets it; out through the rim opens a provider.
  const track = (x: number, y: number, down = false) => {
    const h = hit(x - cx, y - cy, counts, scale)
    if (!h) return
    const r = crewMode ? (grab.current ?? h.ring) : h.ring
    const refused = crewMode ? crew.refuses(r, h.sector) : off(r) || !okOn(r)[h.sector]
    const where = `${r}:${crewMode ? crew.tier : tier}:${h.sector}`
    if (refused && landed.current !== where) steerSound('disabled', at.x)
    landed.current = where
    if (crewMode) {
      // A drag keeps to the ring it grabbed.
      if (down) grab.current = h.ring
      return crew.point(grab.current ?? h.ring, h.sector, down, h.through)
    }
    go(h.ring)
    if (off(h.ring)) return
    if (!refused) choose(h.ring, h.sector)
    if (h.ring === 2 && tier === 'providers') {
      const r = Math.hypot(x - cx, y - cy)
      setReach(Math.max(0, Math.min(1, (r - R[1]) / (R[2] - R[1]))))
      if (h.through && okOn(2)[h.sector] && tiers[h.sector]?.installed) (setCand((c) => [c[0], c[1], h.sector]), setTier('models'), setTyped(''))
    }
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
      setReach(0)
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
    const onModels = ring === 2 && tier === 'models'
    const onProviders = ring === 2 && tier === 'providers'
    if (crewMode) {
      if (matches(e, 'wheel-leave')) return (stop(), crew.tier === 'models' && ring === 2 ? crew.back() : leave())
      if (matches(e, 'wheel-set')) return (stop(), commit())
      if (p.crew && matches(e, 'wheel-crew')) return (e.preventDefault(), setRing(firstRing()), setCrewMode(false))
      if (crew.key(e, ring, (r) => setRing(r))) e.preventDefault()
      else if (e.key === 'Tab') e.preventDefault()
      return
    }
    if (matches(e, 'wheel-leave')) return (stop(), onModels ? back() : leave())
    if (matches(e, 'wheel-set')) return (stop(), onProviders ? enter() : commit())
    if (p.crew && matches(e, 'wheel-crew')) return (e.preventDefault(), setRing(0), setCrewMode(true))
    const ringStep = keyIndexOf(e, 'wheel-ring')
    if (ringStep >= 0) {
      e.preventDefault()
      if (ringStep === 0 && onProviders) return enter()
      return go(ring + (ringStep === 0 ? 1 : -1))
    }
    const opt = keyIndexOf(e, 'wheel-option')
    if (opt >= 0) {
      e.preventDefault()
      if (off(ring)) return
      const from = at3(ring)
      const to = step(okOn(ring), from, opt === 0 ? -1 : 1)
      // ← past the first model goes back to the providers.
      if (onModels && opt === 0 && to === from) return back()
      return choose(ring, to)
    }
    // Typing on the rim filters the tier it shows; backspace on nothing typed goes back to the providers.
    if (ring === 2 && (e.key === 'Backspace' || (e.key.length === 1 && !modDown(e) && !e.ctrlKey && !e.altKey && e.key !== ' '))) {
      e.preventDefault()
      if (e.key === 'Backspace' && !typed && onModels) return back()
      const next = e.key === 'Backspace' ? typed.slice(0, -1) : typed + e.key
      setTyped(next)
      const words = tier === 'providers' ? tiers.map((x) => [x.name, x.label, x.agent]) : (provider?.models.map((m) => [m.short, m.label, m.id ?? '']) ?? [])
      const installed = tier === 'providers' ? tiers.map((x) => x.installed) : (provider?.models.map((m) => m.installed) ?? [])
      const ok = tierMatches(words, next).map((v, i) => v && installed[i]!)
      if (!ok[rimAt] && ok.includes(true)) choose(2, ok.indexOf(true))
      return
    }
    // The keyboard stays in the wheel: tab and the rest go nowhere else.
    if (e.key === 'Tab') e.preventDefault()
  }

  const s = settings()
  const crumbs = [modeOff || ring === 0 ? null : PERMISSIONS[cand[0]]!.short, effortOff || ring < 2 ? null : EFFORT_RING[cand[1]]!.short].filter(Boolean).join(' · ')
  const live = [PERMISSIONS[cand[0]]!.short, EFFORT_RING[cand[1]]!.short, (tier === 'providers' ? provider?.name : model?.short) ?? ''][ring]!
  const parts: Part[] = crewMode
    ? crew.readout
    : [
        ...(crumbs ? [{ text: `${crumbs} ›`, tone: 'dim' as const }] : []),
        { text: ring === 2 && tier === 'models' ? `${provider?.name ?? ''} ›` : ringWord(ring), tone: 'dim' },
        { text: live, tone: 'live' },
      ]
  const said = crewMode ? crew.said : `${parts.map((x) => x.text).join(' ')} · ${[modeOff ? null : MODES.find((m) => m.id === s.mode)?.label, effortOff ? null : EFFORTS.find((x) => x.id === (s.effort ?? null))?.label, model?.label].filter(Boolean).join(', ')}`
  const fill = crewMode ? 1 : tier === 'providers' && ring === 2 && reach > 0 ? reach : set.filter(Boolean).length / 3
  const label = crewMode ? t('Crew bounds') : t('Steer {name}', { name: p.name })
  const activeR = R[ring]
  // Crew mode has every ring live at once, so its readout sits beyond the rim.
  const at0 = readoutAt(cx, cy, crewMode ? R[2] : activeR)
  // A long readout slides along its line to stay in the window, as the hub does.
  const half = widthOf(parts.map((x) => x.text).join(' ')) / 2
  const ro = { ...at0, x: Math.min(Math.max(at0.x, half + EDGE), Math.max(half + EDGE, view.w - half - EDGE)) }
  // Names give way to the readout and to the window's edge.
  const blocked = [readoutBox(ro.x, ro.y, parts.map((x) => x.text).join(' '))]

  // Hints sit right of the knob, or left of it where the window ends.
  const keys = { set: hint('wheel-set') ?? '' }
  const hints = crewMode
    ? [t('drag a handle'), t('{key} open a provider', { key: '↑' }), t('{key} allow or drop', { key: keyLabel('Space').toLowerCase() }), t('{key} set bounds', { key: keys.set }), t('{key} leave', { key: 'esc' })]
    : ring === 2 && tier === 'providers'
      ? [t('{key} choose', { key: '←→' }), t('{key} open', { key: `↑ ${keys.set}` }), t('{key} leave', { key: 'esc' })]
      : ring === 2
        ? [t('{key} choose', { key: '←→' }), t('{key} set all three', { key: keys.set }), t('{key} providers', { key: 'esc' })]
        : [t('{key} ring', { key: '↑↓' }), t('{key} choose', { key: '←→' }), t('{key} set all three', { key: keys.set }), t('{key} leave', { key: 'esc' })]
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
            <Face cx={cx} cy={cy} R={R} ring={ring} tier={tier} set={set} off={[modeOff, effortOff, false]} cand={[cand[0], cand[1], rimAt]} rim={rimNames} choosable={choosable} setDots={[cand[0], cand[1]]} fill={fill} dashed={tier === 'providers'} blocked={blocked} bounds={view} />
          )}
          {cx !== at.x && <path className="steer-tether" d={`M${f(at.x)} ${f(at.y)}L${f(cx)} ${f(cy)}`} />}
          <Hub cx={cx} cy={cy} held={held} />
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
        {crewMode ? crew.choices() : <Choices ring={ring} cand={cand} picks={picks} tiers={tiers} tier={tier} off={[modeOff, effortOff, false]} onPick={(r, k) => (go(r), choose(r, k))} onProvider={(k) => (go(2), setCand((c) => [c[0], c[1], k]), setTier('models'))} />}
      </div>
    </div>,
    document.body,
  )
}

const keyIndexOf = (e: React.KeyboardEvent, id: 'wheel-ring' | 'wheel-option') => (matches(e, id) ? (e.key === 'ArrowUp' || e.key === 'ArrowLeft' ? 0 : 1) : -1)

const optionNames = (i: Ring, rim: readonly string[]) => (i === 0 ? PERMISSIONS.map((x) => x.short) : i === 1 ? EFFORT_RING.map((x) => x.short) : rim)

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
 * active ring, rings not reached yet faint and dashed, set rings with a dot,
 * the active ring with its marks, its candidate 3 px and plated, and the
 * dashed link out to the future knob. Pure: the design frames render it too.
 */
export function Face({ cx, cy, R, ring, tier, set, off, cand, rim, choosable, setDots, fill, dashed, blocked = [], bounds }: { cx: number; cy: number; R: readonly number[]; ring: Ring; tier: Tier; set: readonly boolean[]; off: readonly boolean[]; cand: readonly number[]; rim: readonly string[]; choosable: readonly boolean[]; setDots: readonly number[]; fill: number; dashed: boolean; blocked?: readonly Box[]; bounds?: { w: number; h: number } }) {
  const counts = [PERMISSIONS.length, EFFORT_RING.length, rim.length]
  return (
    <>
      <path className="steer-backdrop" d={band(cx, cy, R[ring]!, R[0]!)} />
      {([0, 1, 2] as const).map((i) => {
        const state = i === ring ? 'active' : off[i] || !set[i] ? 'pending' : 'set'
        const r = R[i]!
        return (
          <g key={i} className={`steer-ring ${state}`} data-ring={i} data-tier={i === 2 ? tier : undefined} style={{ animationDelay: `${i * 30}ms` }}>
            <path className={`steer-arc ${state}${i === 2 && dashed && state === 'active' ? ' dashed' : ''}`} d={arc(cx, cy, r, -SWING, SWING)} />
            {state === 'set' && i < 2 && (() => {
              const d = point(cx, cy, mid(counts[i]!, setDots[i]!), r)
              return <circle className="steer-dot" cx={f(d.x)} cy={f(d.y)} r={DOT} />
            })()}
            {state === 'active' && <Active ring={i} cx={cx} cy={cy} r={r} names={optionNames(i, rim)} k={cand[i]!} choosable={i === 2 ? choosable : null} blocked={blocked} bounds={bounds} />}
          </g>
        )
      })}
      <Link cx={cx} cy={cy} R={R} ring={ring} set={set} off={off} cand={cand} counts={counts} fill={fill} dashed={ring === 2 && dashed} />
    </>
  )
}

/** The active ring's marks, its candidate sector, and the names that fit, the candidate's on a plate. */
function Active({ ring, cx, cy, r, names, k, choosable, blocked, bounds }: { ring: Ring; cx: number; cy: number; r: number; names: readonly string[]; k: number; choosable: readonly boolean[] | null; blocked: readonly Box[]; bounds?: { w: number; h: number } }) {
  const n = names.length
  return (
    <>
      <path className="steer-marks" d={marks(cx, cy, r, n)} />
      {k >= 0 && k < n && <path className="steer-sector" d={arc(cx, cy, r, edge(n, k), edge(n, k + 1))} />}
      {placeNames([{ ring, names, r, selected: k }], ring, cx, cy, blocked, bounds).map((l) => {
        const faint = choosable !== null && !choosable[l.k]
        const box = l.k === k ? plateOf(l.x, l.y, names[l.k]!, l.at) : null
        return (
          <g key={l.k}>
            {box && <rect className="steer-plate" x={f(box.x)} y={f(box.y)} width={f(box.width)} height={f(box.height)} />}
            <text className={`steer-name${box ? ' plated' : faint ? ' faint' : ''}`} x={f(l.x)} y={f(l.y)} textAnchor={l.at.anchor} dominantBaseline={svgBaseline(l.at.baseline)}>
              {names[l.k]}
            </text>
          </g>
        )
      })}
    </>
  )
}

/** The link: solid from the knob through each set ring's dot, dashed to the candidate, ending in the 12 px future knob. */
function Link({ cx, cy, R, ring, set, off, cand, counts, fill, dashed }: { cx: number; cy: number; R: readonly number[]; ring: Ring; set: readonly boolean[]; off: readonly boolean[]; cand: readonly number[]; counts: readonly number[]; fill: number; dashed: boolean }) {
  const pts = [{ x: cx, y: cy }]
  for (let i = 0; i < ring; i++) if (set[i] && !off[i]) pts.push(point(cx, cy, mid(counts[i]!, cand[i]!), R[i]!))
  const k = Math.max(0, cand[ring]!)
  const fut = point(cx, cy, mid(counts[ring]!, k), R[ring]! - FUTURE_INSET)
  const last = pts.at(-1)!
  const solid = pts.length > 1 ? pts.map((q, j) => `${j ? 'L' : 'M'}${f(q.x)} ${f(q.y)}`).join('') : ''
  return (
    <g className="steer-link">
      {solid && <path className="steer-link-solid" d={solid} />}
      <path className="steer-link-dash" d={`M${f(last.x)} ${f(last.y)}L${f(fut.x)} ${f(fut.y)}`} />
      <circle className={`steer-future${dashed ? ' dashed' : ''}`} cx={f(fut.x)} cy={f(fut.y)} r={FUTURE} />
      {fill > 0 && <path className="steer-fill" d={wedge(fut.x, fut.y, FUTURE - 1.5, fill)} />}
    </g>
  )
}

/**
 * The same choices as a visually hidden list (spec "Accessibility"): each
 * ring a radiogroup of its options by their full names; the rim's providers,
 * then the open provider's models.
 */
function Choices({ ring, cand, picks, tiers, tier, off, onPick, onProvider }: { ring: Ring; cand: readonly number[]; picks: readonly number[]; tiers: readonly Provider[]; tier: Tier; off: readonly boolean[]; onPick(r: Ring, k: number): void; onProvider(k: number): void }) {
  const prov = tiers[cand[2]!]
  return (
    <div className="steer-sr">
      <div role="radiogroup" aria-label={ringWord(0)} aria-disabled={off[0] || undefined} data-active={ring === 0 || undefined}>
        {PERMISSIONS.map((x, k) => (
          <button key={x.id} type="button" role="radio" aria-checked={cand[0] === k} disabled={off[0]} tabIndex={-1} onClick={() => onPick(0, k)}>
            {MODES.find((m) => m.id === x.id)!.label}
          </button>
        ))}
      </div>
      <div role="radiogroup" aria-label={ringWord(1)} aria-disabled={off[1] || undefined} data-active={ring === 1 || undefined}>
        {EFFORTS.map((e, k) => (
          <button key={k} type="button" role="radio" aria-checked={cand[1] === k} disabled={off[1]} tabIndex={-1} onClick={() => onPick(1, k)}>
            {e.label}
          </button>
        ))}
      </div>
      <div role="radiogroup" aria-label={t('provider')} data-active={(ring === 2 && tier === 'providers') || undefined}>
        {tiers.map((x, k) => (
          <button key={x.agent} type="button" role="radio" aria-checked={cand[2] === k} disabled={!x.installed} tabIndex={-1} onClick={() => onProvider(k)}>
            {x.label}
          </button>
        ))}
      </div>
      <div role="radiogroup" aria-label={t('model')} data-active={(ring === 2 && tier === 'models') || undefined}>
        {prov?.models.map((m, k) => (
          <button key={k} type="button" role="radio" aria-checked={picks[cand[2]!] === k} disabled={!m.installed} tabIndex={-1} onClick={() => (onProvider(cand[2]!), onPick(2, k))}>
            {m.label}
          </button>
        ))}
      </div>
    </div>
  )
}

// ---- crew mode (S6): each ring a range, the rim a set per provider ----

/**
 * Crew mode's state: ranges on rings 1 and 2; on the rim, which models each
 * provider may use, its providers dashed, then one provider's models.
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
  const [tier, setTier] = useState<Tier>('providers')
  const [prov, setProv] = useState(() => Math.max(0, tiers.findIndex((x) => x.installed)))
  const [focus, setFocus] = useState(0)
  // A range end moved, a provider or model allowed or dropped, the rim's tier changed, an option crossed: its sound, never on opening.
  const heard = useRef({ modeHi, eff, allowed, tier, prov, focus })
  useEffect(() => {
    const was = heard.current
    heard.current = { modeHi, eff, allowed, tier, prov, focus }
    if (modeHi !== was.modeHi) steerSound('ruler', x, modeHi, topMode)
    const end = eff.findIndex((v, i) => v !== was.eff[i])
    if (end >= 0) steerSound('ruler', x, eff[end]! - 1, EFFORT_RING.length - 2)
    if (allowed !== was.allowed) steerSound('toggle', x)
    if (tier !== was.tier) steerSound('ring', x)
    else if (prov !== was.prov) steerSound('cross', x, prov)
    else if (focus !== was.focus) steerSound('cross', x, focus)
  }, [modeHi, eff, allowed, tier, prov, focus, topMode, x])

  const models = modelsOf(rim, allowed)
  const bounds: Bounds = { ...from, max_mode: PERMISSIONS[modeHi]!.id, effort_min: EFFORT_RING[eff[0]]!.id!, effort_max: EFFORT_RING[eff[1]]!.id!, models }
  const moveEff = (which: 'lo' | 'hi', to: number) => setEff(([lo, hi]) => moveEnd(lo, hi, which, to, 1, EFFORT_RING.length - 1))
  /** Allows or drops flat sectors `mine`; the set is never empty, so the last allowed model stays. */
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
  const providers = providersOf(models, agents)
    .filter((x) => x.allowed)
    .map((x) => x.name)
    .join(' ')
  // The readout's short form of the set: every model, a few providers and a count, or one provider's share.
  const inSet = tiers.map((_, i) => shareOf(i))
  const own = tiers[prov]?.models.filter((_, k) => allowed[offset(prov) + k]).length ?? 0
  const summary =
    tier === 'models'
      ? t('{provider}: {n} of {of}', { provider: tiers[prov]?.name ?? '', n: String(own), of: String(tiers[prov]?.models.length ?? 0) })
      : inSet.every((v, i) => v === 'all' || !tiers[i]!.installed)
        ? t('all models')
        : (() => {
            const on = tiers.filter((_, i) => inSet[i] !== 'none').map((x) => x.name)
            return on.length <= 2 ? on.join(' ') : `${on.slice(0, 2).join(' ')} +${on.length - 2}`
          })()
  const enter = () => (tiers[prov]?.installed ? (setTier('models'), setFocus(0)) : undefined)

  return {
    bounds,
    /** What the pointer can't take: auto past "ask me before auto", a provider or a model this Mac lacks. */
    refuses: (r: Ring, k: number) => (r === 0 ? k > topMode : r === 2 && !(tier === 'providers' ? tiers[k]?.installed : tiers[prov]?.models[k]?.installed)),
    tier,
    back: () => setTier('providers'),
    readout: [
      { text: t('crew'), tone: 'dim' },
      { text: `${t('up to {mode}', { mode: PERMISSIONS[modeHi]!.short })} · ${EFFORT_RING[eff[0]]!.short}–${EFFORT_RING[eff[1]]!.short}`, tone: 'live' },
      { text: summary, tone: 'dim' },
    ] as Part[],
    /** The screen reader's copy, with every allowed provider named. */
    said: `${t('crew')} ${t('up to {mode}', { mode: PERMISSIONS[modeHi]!.short })} · ${EFFORT_RING[eff[0]]!.short}–${EFFORT_RING[eff[1]]!.short} ${tier === 'models' ? `${summary} · ` : ''}${providers}`,
    /** The pointer on a ring: `down` grabs the nearer handle, or toggles a provider or a model; out through the rim opens a provider. */
    point(r: Ring, k: number, down: boolean, through: boolean) {
      if (r === 0) setModeHi(k)
      else if (r === 1) {
        const which = down ? nearerEnd(eff[0], eff[1], k) : end
        if (down) setEnd(which)
        moveEff(which, k)
      } else if (tier === 'providers') {
        setProv(k)
        if (through && tiers[k]?.installed) (setTier('models'), setFocus(0))
        else if (down) toggleProvider(k)
      } else if (down) {
        setFocus(k)
        toggleModel(prov, k)
      }
    },
    key(e: React.KeyboardEvent, ring: Ring, setRing: (r: Ring) => void): boolean {
      const ringStep = keyIndexOf(e, 'wheel-ring')
      if (ringStep >= 0) {
        if (ringStep === 0 && ring === 2 && tier === 'providers') return (enter(), true)
        const to = Math.max(0, Math.min(2, ring + (ringStep === 0 ? 1 : -1))) as Ring
        if (to < 2) setTier('providers')
        return (setRing(to), true)
      }
      const far = matches(e, 'wheel-far-end')
      if (far || matches(e, 'wheel-option')) {
        const dir = e.key === 'ArrowLeft' ? -1 : 1
        if (ring === 0) setModeHi((m) => m + dir)
        else if (ring === 1) {
          const which = far ? (end === 'lo' ? 'hi' : 'lo') : end
          moveEff(which, eff[which === 'lo' ? 0 : 1] + dir)
        } else if (tier === 'providers') setProv((k) => step(tiers.map((x) => x.installed), k, dir))
        else {
          const ok = tiers[prov]!.models.map((m) => m.installed)
          const to = step(ok, focus, dir)
          if (dir < 0 && to === focus) setTier('providers')
          else setFocus(to)
        }
        return true
      }
      if (ring === 2 && matches(e, 'wheel-toggle')) {
        if (tier === 'providers' || e.shiftKey) toggleProvider(prov)
        else toggleModel(prov, focus)
        return true
      }
      return false
    },
    draw(cx: number, cy: number, R: readonly number[], ring: Ring, blocked: readonly Box[], bounds: { w: number; h: number }): ReactNode {
      const ranges: [number, number][] = [
        [0, modeHi],
        [eff[0], eff[1]],
      ]
      const rimNames = tier === 'providers' ? tiers.map((x) => x.name) : tiers[prov]!.models.map((m) => m.short)
      const focusOf = (i: number) => (i === 0 ? modeHi : i === 1 ? eff[end === 'lo' ? 0 : 1] : tier === 'providers' ? prov : focus)
      // One pass over every ring: the focused ring names what fits, the ranges name their ends, the rim, unfocused, names nothing.
      const placed = placeNames(
        ([0, 1, 2] as const).flatMap((i) => (i === ring ? [{ ring: i, names: i === 2 ? rimNames : optionNames(i, []), r: R[i]!, selected: focusOf(i) }] : i === 2 ? [] : [{ ring: i, names: optionNames(i, []), r: R[i]!, selected: focusOf(i), only: ranges[i]! }])),
        ring,
        cx,
        cy,
        blocked,
        bounds,
      )
      return (
        <>
          <path className="steer-backdrop" d={band(cx, cy, R[ring]!, R[0]!)} />
          {([0, 1, 2] as const).map((i) => {
            const names = i === 2 ? rimNames : optionNames(i, [])
            const n = names.length
            const r = R[i]!
            const share = (k: number): 'all' | 'some' | 'none' =>
              i === 2 ? (tier === 'providers' ? shareOf(k) : allowed[offset(prov) + k] ? 'all' : 'none') : k >= ranges[i]![0] && k <= ranges[i]![1] ? 'all' : 'none'
            const focusK = focusOf(i)
            const shown = placed.filter((l) => l.ring === i)
            return (
              <g key={i} className={`steer-ring range${i === ring ? ' focused' : ''}`} data-ring={i} data-tier={i === 2 ? tier : undefined} style={{ animationDelay: `${i * 30}ms` }}>
                <path className={`steer-arc ${i === ring ? 'active' : 'range'}${i === 2 && tier === 'providers' ? ' dashed' : ''}`} d={arc(cx, cy, r, -SWING, SWING)} />
                <path className={`steer-marks${i === ring ? '' : ' dim'}`} d={marks(cx, cy, r, n)} />
                {names.map((_, k) => share(k) !== 'none' && <path key={`s${k}`} className={`steer-sector${share(k) === 'some' ? ' some' : ''}${i === ring ? '' : ' dim'}`} d={arc(cx, cy, r, edge(n, k) + 0.7, edge(n, k + 1) - 0.7)} />)}
                {i < 2 &&
                  [edge(n, ranges[i]![0]), edge(n, ranges[i]![1] + 1)].map((a, j) => {
                    const q = point(cx, cy, a, r)
                    return <circle key={`h${j}`} className="steer-handle" cx={f(q.x)} cy={f(q.y)} r={3} />
                  })}
                {shown.map((l) => {
                  const plated = i === ring && l.k === focusK
                  const box = plated ? plateOf(l.x, l.y, names[l.k]!, l.at) : null
                  const out = i === 0 && l.k > topMode
                  return (
                    <g key={`n${l.k}`}>
                      {box && <rect className="steer-plate" x={f(box.x)} y={f(box.y)} width={f(box.width)} height={f(box.height)} />}
                      <text className={`steer-name${box ? ' plated' : share(l.k) !== 'none' && !out ? '' : ' faint'}`} x={f(l.x)} y={f(l.y)} textAnchor={l.at.anchor} dominantBaseline={svgBaseline(l.at.baseline)}>
                        {names[l.k]}
                      </text>
                    </g>
                  )
                })}
              </g>
            )
          })}
        </>
      )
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
          {tiers.map((x, pi) => (
            <div key={x.agent} role="group" aria-label={t('Allowed models: {provider}', { provider: x.label })}>
              {x.models.map((m, k) => (
                <button key={k} type="button" role="checkbox" aria-checked={allowed[offset(pi) + k]} disabled={!m.installed} tabIndex={-1} onClick={() => toggleModel(pi, k)}>
                  {m.label}
                </button>
              ))}
            </div>
          ))}
        </div>
      )
    },
  }
}
