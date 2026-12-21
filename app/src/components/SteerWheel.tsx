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
  nameBox,
  NUMBER_ANGLE,
  PERMISSIONS,
  point,
  RADII,
  rimMatches,
  rimOf,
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

/** Opens the wheel of a panel's line (its data-composer id), as Mod+; in the line asks. */
export const STEER_EVENT = 'ttyl:steer'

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
export function KnobMark({ fill, r = 8, tick = 2, size = 34, dot = false }: { fill: number; r?: number; tick?: number; size?: number; dot?: boolean }) {
  const h = size / 2
  return (
    <svg className="steer-knob-mark" width={size} height={size} viewBox={`${-h} ${-h} ${size} ${size}`} aria-hidden>
      <circle className="steer-hub" r={r} />
      <Fill r={r} fill={fill} />
      {[0, 90, 180, 270].map((a) => {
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

/**
 * The steer button. Click it, press and drag up from it, or press Mod+; in
 * its line. `fill` is how much of it the owner set; `captain` marks a
 * mate the Captain last changed.
 */
export function SteerKnob({ id, fill, captain = false, open, onOpen, label }: { id: string; fill: number; captain?: boolean; open: boolean; onOpen(at: { x: number; y: number }, drag: { x: number; y: number; pointerId: number } | null): void; label: string }) {
  const ref = useRef<HTMLButtonElement>(null)
  const centre = () => {
    const r = ref.current!.getBoundingClientRect()
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
  }
  useEffect(() => {
    const on = (e: Event) => {
      if ((e as CustomEvent<string>).detail === id && ref.current) onOpen(centre(), null)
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
      aria-label={label}
      aria-haspopup="dialog"
      aria-expanded={open}
      title={t('steer · {key}', { key: hint('steer-open') ?? '' })}
      // The line keeps the caret until the wheel takes the keyboard.
      onMouseDown={(e) => e.preventDefault()}
      onPointerDown={(e) => {
        if (e.button !== 0 || open) return
        e.preventDefault()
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
  const [ring, setRing] = useState<Ring>(0)
  const [set, setSet] = useState<[boolean, boolean, boolean]>([false, false, false])
  const [typed, setTyped] = useState('')
  const [phase, setPhase] = useState<Phase>('opening')
  const [crewMode, setCrewMode] = useState(p.crew?.start === 'crew')
  const crew = useCrew(p.crew?.bounds ?? null, rim)
  const dragging = useRef(p.drag)
  const moved = useRef(false)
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
  const effortOff = !agentView(model?.agent ?? agentOf(current.model).id)?.effort
  const lit = useMemo(() => rimMatches(rim, typed), [rim, typed])
  const choosable = useMemo(() => rim.map((m, i) => m.installed && lit[i]!), [rim, lit])
  const counts = [PERMISSIONS.length, EFFORT_RING.length, rim.length]
  const okOn = (r: Ring): boolean[] => (r === 2 ? choosable : new Array(counts[r]).fill(true))

  const settings = (): Settings => ({
    mode: PERMISSIONS[cand[0]]!.id,
    effort: effortOff ? current.effort : EFFORT_RING[cand[1]]!.id,
    model: rim[cand[2]]?.id ?? current.model,
  })

  const close = useCallback((after?: () => void) => {
    setPhase('closing')
    window.setTimeout(() => (after?.(), p.onClose()), matchMedia('(prefers-reduced-motion: reduce)').matches ? 100 : 140)
  }, [p])
  const commit = () => {
    if (crewMode && p.crew) return close(() => p.crew!.onSet(crew.bounds))
    const next = settings()
    // Opening and pressing ↵ changes nothing.
    const same = next.mode === current.mode && (next.effort ?? null) === (current.effort ?? null) && (next.model ?? null) === (current.model ?? null)
    close(same ? undefined : () => p.onCommit(next))
  }

  // ↑ sets the ring you leave; effort is skipped where it doesn't reach the agent.
  const go = (to: number) => {
    let r = Math.max(0, Math.min(2, to)) as Ring
    if (r === 1 && effortOff) r = (to > ring ? 2 : 0) as Ring
    if (r === ring) return
    if (r > ring) setSet((s) => s.map((v, i) => v || (i >= ring && i < r && !(i === 1 && effortOff))) as [boolean, boolean, boolean])
    setRing(r)
  }
  const choose = (r: Ring, k: number) => setCand((c) => (c[r] === k ? c : (c.map((v, i) => (i === r ? k : v)) as [number, number, number])))

  // The pointer: its angle picks the sector, its distance the ring. Out through a ring sets it.
  const track = (x: number, y: number) => {
    const h = hit(x - cx, y - cy, counts, scale)
    if (!h) return
    if (crewMode) return crew.point(h.ring, h.sector)
    go(h.ring)
    const target = h.ring === 1 && effortOff ? null : h.ring
    if (target === null) return
    if (okOn(target)[h.sector]) choose(target, h.sector)
  }
  const release = (x: number, y: number) => {
    if (!hit(x - cx, y - cy, counts, scale)) return close()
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
      // A click on the knob only opens it; a drag commits where it lets go.
      if (moved.current) release(e.clientX, e.clientY)
      moved.current = false
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    return () => (window.removeEventListener('pointermove', move), window.removeEventListener('pointerup', up))
  })

  const onKey = (e: React.KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return
    if (matches(e, 'wheel-leave')) return (e.preventDefault(), e.stopPropagation(), close())
    if (matches(e, 'wheel-set')) return (e.preventDefault(), e.stopPropagation(), commit())
    if (p.crew && matches(e, 'wheel-crew')) return (e.preventDefault(), setCrewMode((c) => !c))
    if (crewMode) {
      if (crew.key(e, ring, (r) => setRing(r))) e.preventDefault()
      return
    }
    const ringStep = keyIndexOf(e, 'wheel-ring')
    if (ringStep >= 0) return (e.preventDefault(), go(ring + (ringStep === 0 ? 1 : -1)))
    const opt = keyIndexOf(e, 'wheel-option')
    if (opt >= 0) {
      e.preventDefault()
      if (ring === 1 && effortOff) return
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
        all: [PERMISSIONS[cand[0]]!.short, effortOff ? null : EFFORT_RING[cand[1]]!.short, model?.short].filter(Boolean).join(' · '),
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
      if (!hit(e.clientX - cx, e.clientY - cy, counts, scale)) return close()
      dragging.current = { x: e.clientX, y: e.clientY, pointerId: e.pointerId }
      moved.current = true
      track(e.clientX, e.clientY)
    }}>
      <div className="steer-scrim" aria-hidden />
      <div ref={dialog} className="steer-dialog" role="dialog" aria-modal="true" aria-label={label} tabIndex={-1} onKeyDown={onKey}>
        <svg className="steer-fan" width={view.w} height={view.h} aria-hidden style={{ '--cx': `${cx}px`, '--cy': `${cy}px` } as CSSProperties}>
          <path className="steer-backdrop" d={wedge(cx, cy, (RADII[2] + BACKDROP_PAD) * scale)} />
          {crewMode ? crew.draw(cx, cy, R) : RINGS3.map((i) => <RingDraw key={i} i={i} cx={cx} cy={cy} r={R[i]} state={i === ring ? 'active' : i === 1 && effortOff ? 'pending' : set[i] ? 'set' : 'pending'} k={cand[i]} rim={rim} lit={lit} />)}
          {!crewMode && <Link cx={cx} cy={cy} R={R} ring={ring} set={set} cand={cand} counts={counts} effortOff={effortOff} />}
          {cx !== at.x && <path className="steer-tether" d={`M${f(at.x)} ${f(at.y)}L${f(cx)} ${f(cy)}`} />}
          <g className="steer-hub-group">
            <circle className="steer-hub" cx={cx} cy={cy} r={8} />
            <Fill cx={cx} cy={cy} r={8} fill={fill} />
            {[0, 90, 180, 270].map((a) => {
              const q = point(cx, cy, a, 10)
              const w = point(cx, cy, a, 14)
              return <path key={a} className="steer-ink-line" d={`M${f(q.x)} ${f(q.y)}L${f(w.x)} ${f(w.y)}`} />
            })}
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
        <Choices ring={ring} cand={cand} rim={rim} choosable={choosable} effortOff={effortOff} crewMode={crewMode} onPick={(r, k) => (go(r), choose(r, k))} />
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
        const box = nameBox(q.x, q.y, name, at)
        body.push(<rect key={`b${j}`} className="steer-name-box" x={f(box.x)} y={f(box.y)} width={f(box.width)} height={box.height} />)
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
function Link({ cx, cy, R, ring, set, cand, counts, effortOff }: { cx: number; cy: number; R: readonly number[]; ring: Ring; set: readonly boolean[]; cand: readonly number[]; counts: readonly number[]; effortOff: boolean }) {
  const pts = [{ x: cx, y: cy }]
  for (let i = 0; i < ring; i++) if (set[i] && !(i === 1 && effortOff)) pts.push(point(cx, cy, mid(counts[i]!, cand[i]!), R[i]!))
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
function Choices({ ring, cand, rim, choosable, effortOff, crewMode, onPick }: { ring: Ring; cand: readonly number[]; rim: readonly RimModel[]; choosable: readonly boolean[]; effortOff: boolean; crewMode: boolean; onPick(r: Ring, k: number): void }) {
  if (crewMode) return null
  const full: string[][] = [PERMISSIONS.map((x) => MODES.find((m) => m.id === x.id)!.label), EFFORTS.map((e) => e.label), rim.map((m) => m.label)]
  return (
    <div className="steer-sr">
      {RINGS3.map((i) => (
        <div key={i} role="radiogroup" aria-label={ringWord(i)} aria-disabled={(i === 1 && effortOff) || undefined} data-active={i === ring || undefined}>
          {full[i]!.map((name, k) => (
            <button key={k} type="button" role="radio" aria-checked={cand[i] === k} disabled={(i === 2 && !choosable[k]) || (i === 1 && effortOff)} tabIndex={-1} onClick={() => onPick(i, k)}>
              {name}
            </button>
          ))}
        </div>
      ))}
    </div>
  )
}

// ---- crew mode (S6): each arc a range or a set ----

/** Crew mode's state: a range on rings 1 and 2, a set on the rim. Filled in with the bounds. */
function useCrew(start: Bounds | null, rim: readonly RimModel[]) {
  const [b, setB] = useState<Bounds | null>(start)
  return {
    bounds: b!,
    readout: { ring: t('crew'), to: '', hint: '', all: '' },
    point: (_r: Ring, _k: number) => {},
    key: (_e: React.KeyboardEvent, _ring: Ring, _setRing: (r: Ring) => void) => false,
    draw: (_cx: number, _cy: number, _R: readonly number[]) => null as ReactNode,
    set: setB,
    rim,
  }
}

