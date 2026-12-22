// Crew steering's geometry and rules (docs/CREW-STEERING.md): a small fan
// over the knob, four hairline rings, inside out: permission, provider, that
// provider's models, effort. Names show only as you steer: the ring in play
// names its candidate and two neighbours, a set ring its choice. Angles are
// degrees from straight up, negative to the left. Everything here is pure,
// so the wheel, its tests, the design frames and the Captain's clamps read
// the same numbers.
//
// The instrument language (the swing, mark and label sizes, the plated
// selection, the backdrop band, names near the candidate) is adapted from an
// MIT-licensed text-steering prototype, Copyright (c) 2026 Sun.

import { agentOf, modelHoldIn, offeredAgents, runningLabel, say, type AgentView, type ModelView } from './agents.ts'
import { t } from './i18n/index.ts'
import type { PermissionMode } from './types.ts'

/** Half the fan: each ring spans ±SWING from straight up. */
export const SWING = 60
/** Permission, provider, model, effort. */
export const RADII = [52, 88, 124, 160] as const
/** Where each ring's band ends, halfway to the next ring. */
export const BANDS = [70, 106, 142] as const
/** The closed knob and the open wheel's hub: 14 px. The future knob: 12 px. */
export const HUB = 7
export const FUTURE = 6
/** The future knob sits this far inside the active ring. */
export const FUTURE_INSET = 16
/** Boundary marks cross the ring, half inside and half out. */
export const MARK = 12
/** Option names sit this far outside the ring, one line tall, a plate padded by PAD. */
export const LABEL_GAP = 12
export const LINE = 14
export const PAD = 3
/** A set ring's mark: a dot on its chosen sector. */
export const DOT = 3
/** Names closer than this to straight up sit centred above their point. */
export const CENTERED = 10
/** Option names are 10 px JetBrains Mono, whose advance is 0.6 em; a set ring's word is 9 px, SET_GAP outside its ring. */
export const TEXT = 10
export const MONO = 0.6
export const SET_TEXT = 9
export const SET_GAP = 8
/** The ring in play names its candidate and this many either side; the rest show as you steer onto them. */
export const NEIGHBOURS = 1
/** The backdrop band behind the active ring: from this far inside it to BACKDROP_REACH outside, 8° past the swing each side, so it clears the composer row the knob sits in. */
export const BACKDROP_INSIDE = 28
export const BACKDROP_REACH = 64
export const BACKDROP_SWING = SWING + 8
/** A release further than this past the outer ring, or below the knob, leaves. */
export const HIT_REACH = 48
/** The outermost ring. */
export const RIM = RADII[3]
/** What the fan needs above the knob: the outer ring, its names and the readout. */
export const ROOM = RIM + LABEL_GAP + LINE + LABEL_GAP + LINE

export type Ring = 0 | 1 | 2 | 3
export const RINGS: readonly Ring[] = [0, 1, 2, 3]

const rad = (deg: number) => (deg * Math.PI) / 180

/** Sector `k`'s left edge on a ring of `n`; edge(n, n) is the right end. */
export const edge = (n: number, k: number, swing = SWING) => -swing + (2 * swing * k) / n
export const mid = (n: number, k: number, swing = SWING) => (edge(n, k, swing) + edge(n, k + 1, swing)) / 2

/** A point at angle θ and radius r from (cx, cy). */
export function point(cx: number, cy: number, deg: number, r: number): { x: number; y: number } {
  return { x: cx + Math.sin(rad(deg)) * r, y: cy - Math.cos(rad(deg)) * r }
}

/** An offset from the knob as the wheel reads it: its distance and its angle from straight up. */
export function polar(dx: number, dy: number): { r: number; deg: number } {
  return { r: Math.hypot(dx, dy), deg: (Math.atan2(dx, -dy) * 180) / Math.PI }
}

/** The ring a distance falls in; `scale` shrinks the wheel in a short window. */
export function ringAt(r: number, scale = 1): Ring {
  const i = BANDS.findIndex((b) => r < b * scale)
  return (i < 0 ? BANDS.length : i) as Ring
}

/** The sector an angle picks on a ring of `n`, clamped to the swing. */
export function sectorAt(deg: number, n: number): number {
  if (n <= 0) return -1
  const k = Math.floor(((Math.max(-SWING, Math.min(SWING, deg)) + SWING) / (2 * SWING)) * n)
  return Math.min(n - 1, Math.max(0, k))
}

/** Where a point lands: its ring and its sector there; null below the knob or too far out. */
export function hit(dx: number, dy: number, counts: readonly number[], scale = 1): { ring: Ring; sector: number } | null {
  const { r, deg } = polar(dx, dy)
  if (dy > 0 || r > (RIM + HIT_REACH) * scale) return null
  const ring = ringAt(r, scale)
  return { ring, sector: sectorAt(deg, counts[ring] ?? 0) }
}

/** The radii's scale for a window with `room` px above the knob, no smaller than 0.75. */
export const scaleFor = (room: number) => Math.max(0.75, Math.min(1, room / ROOM))

/** An arc from a0 to a1 (degrees) at radius r, as an SVG path. */
export function arc(cx: number, cy: number, r: number, a0: number, a1: number): string {
  const p = point(cx, cy, a0, r)
  const q = point(cx, cy, a1, r)
  return `M${f(p.x)} ${f(p.y)}A${f(r)} ${f(r)} 0 ${a1 - a0 > 180 ? 1 : 0} 1 ${f(q.x)} ${f(q.y)}`
}

/**
 * The backdrop: a band of the window's own ground behind the rings, out past
 * the active ring's names and readout. It starts BACKDROP_INSIDE inside the
 * first ring, so what sits around the knob stays readable.
 */
export function band(cx: number, cy: number, r: number, first = r): string {
  const inner = Math.max(0, first - BACKDROP_INSIDE)
  const outer = r + BACKDROP_REACH
  const a = point(cx, cy, -BACKDROP_SWING, outer)
  const b = point(cx, cy, BACKDROP_SWING, outer)
  const c = point(cx, cy, BACKDROP_SWING, inner)
  const d = point(cx, cy, -BACKDROP_SWING, inner)
  return `M${f(a.x)} ${f(a.y)}A${f(outer)} ${f(outer)} 0 0 1 ${f(b.x)} ${f(b.y)}L${f(c.x)} ${f(c.y)}A${f(inner)} ${f(inner)} 0 0 0 ${f(d.x)} ${f(d.y)}Z`
}

/** Boundary marks across a ring of `n` sectors, MARK long, centred on it. */
export function marks(cx: number, cy: number, r: number, n: number): string {
  return Array.from({ length: n + 1 }, (_, k) => {
    const a = edge(n, k)
    const p = point(cx, cy, a, r - MARK / 2)
    const q = point(cx, cy, a, r + MARK / 2)
    return `M${f(p.x)} ${f(p.y)}L${f(q.x)} ${f(q.y)}`
  }).join('')
}

/** One decimal, as the designs write coordinates. */
export const f = (n: number) => (Math.round(n * 10) / 10).toFixed(1)

export interface Anchor {
  anchor: 'start' | 'middle' | 'end'
  /** `bottom`: the text sits on its point (SVG `text-after-edge`); `middle`: centred on it. */
  baseline: 'bottom' | 'middle'
}

/** How a name at angle θ is anchored: centred above near the top, else leaning away from the middle. */
export function anchor(deg: number): Anchor {
  if (Math.abs(deg) <= CENTERED) return { anchor: 'middle', baseline: 'bottom' }
  return { anchor: deg > 0 ? 'start' : 'end', baseline: 'middle' }
}

/** SVG's word for a baseline. */
export const svgBaseline = (b: Anchor['baseline']) => (b === 'bottom' ? 'text-after-edge' : 'middle')

export interface Box {
  x: number
  y: number
  width: number
  height: number
}

/** A name's width at `size` px. */
export const widthOf = (text: string, size = TEXT) => text.length * size * MONO

/**
 * The plate behind a name at (x, y): PAD each side, LINE + PAD tall. With
 * `line` true, the name's own box instead: as wide, one LINE tall, which is
 * what names are kept apart by.
 */
export function plateOf(x: number, y: number, text: string, at: Anchor, line = false, size = TEXT): Box {
  const width = widthOf(text, size) + 2 * PAD
  const height = line ? LINE : LINE + PAD
  const left = at.anchor === 'middle' ? x - width / 2 : at.anchor === 'end' ? x - width + PAD : x - PAD
  const top = at.baseline === 'bottom' ? y - height + PAD / 2 : y - height / 2
  return { x: left, y: top, width, height }
}

export const overlaps = (a: Box, b: Box) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height

export interface Placed {
  k: number
  x: number
  y: number
  at: Anchor
  box: Box
}

/** A ring's names as the collision pass takes them; `only` limits it to some of them; `set` draws them as a set ring's word. */
export interface RingNames {
  ring: Ring
  names: readonly string[]
  r: number
  selected: number
  only?: readonly number[]
  set?: boolean
}
export interface PlacedName extends Placed {
  ring: Ring
  set: boolean
}

/** The ring in play's names: its candidate and NEIGHBOURS either side. */
export const nearOf = (n: number, k: number) => Array.from({ length: 2 * NEIGHBOURS + 1 }, (_, i) => k - NEIGHBOURS + i).filter((j) => j >= 0 && j < n)

/**
 * Every name the wheel draws, all rings in one pass, so names never touch
 * across rings either. Chosen names place first: the ring in play's
 * candidate, then each set ring's word, nearest the ring in play first;
 * then the neighbours, each leaning away from the candidate. A name gives
 * way where its line would touch a name already placed, a blocked box (the
 * readout), or the window’s edge; first a neighbour tries a line or two
 * further out, and a set ring's word inside its ring, then a line further
 * out or in. Only the candidate never gives way.
 */
export function placeNames(rings: readonly RingNames[], active: Ring, cx: number, cy: number, blocked: readonly Box[] = [], bounds?: { w: number; h: number }): PlacedName[] {
  const want = rings.flatMap((g) => {
    const n = g.names.length
    return g.names.flatMap((name, k): (PlacedName & { rank: number; far: number; tries: { x: number; y: number; box: Box }[] })[] => {
      if (g.only && !g.only.includes(k)) return []
      const a = mid(n, k)
      const set = !!g.set
      // On the ring in play, the names either side lean away from the candidate, so they sit clear of its plate.
      const at: Anchor = g.ring === active && !set && k !== g.selected ? { anchor: k < g.selected ? 'end' : 'start', baseline: 'middle' } : anchor(a)
      const far = Math.abs(k - Math.max(0, g.selected))
      // A neighbour that would touch steps out a line, or two; a set ring's word tries inside its ring, then a line further out or in.
      const gaps = set ? [SET_GAP, -LABEL_GAP, SET_GAP + LINE, -LABEL_GAP - LINE] : far ? [LABEL_GAP, LABEL_GAP + LINE, LABEL_GAP + 2 * LINE] : [LABEL_GAP]
      const tries = gaps.map((gap) => {
        const p = point(cx, cy, a, g.r + gap)
        return { x: p.x, y: p.y, box: plateOf(p.x, p.y, name, at, true, set ? SET_TEXT : TEXT) }
      })
      return [{ ring: g.ring, set, k, ...tries[0]!, tries, at, rank: g.ring === active ? 0 : 1 + Math.abs(g.ring - active), far }]
    })
  })
  want.sort((a, b) => Number(a.far > 0) - Number(b.far > 0) || a.rank - b.rank || a.far - b.far || a.ring - b.ring || a.k - b.k)
  const inside = (b: Box) => !bounds || (b.x >= 0 && b.y >= 0 && b.x + b.width <= bounds.w && b.y + b.height <= bounds.h)
  const out: PlacedName[] = []
  const clear = (b: Box) => inside(b) && !blocked.some((o) => overlaps(o, b)) && !out.some((o) => overlaps(o.box, b))
  for (const { rank, far, tries, ...w } of want) {
    // Only the candidate never gives way.
    const spot = rank === 0 && far === 0 ? tries[0] : tries.find((t) => clear(t.box))
    if (spot) out.push({ ...w, ...spot })
  }
  return out.sort((a, b) => a.ring - b.ring || a.k - b.k)
}

/** The readout's box: one centred line at (x, y), padded like a name. */
export const readoutBox = (x: number, y: number, text: string): Box => {
  const width = widthOf(text) + 2 * PAD
  return { x: x - width / 2, y: y - LINE / 2, width, height: LINE }
}

/** Where the readout sits: on the axis, a name's line and two gaps beyond ring r. */
export const readoutAt = (cx: number, cy: number, r: number) => ({ x: cx, y: cy - (r + LABEL_GAP + LINE + LABEL_GAP) })

/** The future knob's conic fill as a path: a share of the circle from the top, clockwise. */
export function wedge(cx: number, cy: number, r: number, share: number): string {
  if (share <= 0) return ''
  if (share >= 1) return `M${f(cx)} ${f(cy - r)}A${r} ${r} 0 1 1 ${f(cx - 0.01)} ${f(cy - r)}Z`
  const end = point(cx, cy, share * 360, r)
  return `M${f(cx)} ${f(cy)}L${f(cx)} ${f(cy - r)}A${r} ${r} 0 ${share > 0.5 ? 1 : 0} 1 ${f(end.x)} ${f(end.y)}Z`
}

// ---- the knob glyph: a gauge, 240° of arc open at the bottom, its needle up and right ----

/** The steer glyph on a 14-unit grid: the arc, the needle, the pivot's centre. */
export const GLYPH = {
  arc: 'M2.2 10.3A5.5 5.5 0 1 1 11.8 10.3',
  needle: 'M7 7.5L9.6 4.4',
  pivot: { x: 7, y: 7.5, r: 1.1 },
} as const

// ---- the options, least to most ----

/** The permission ring, the innermost, by what a mate may do. Not the order of MODES. */
export const PERMISSIONS: readonly { id: PermissionMode; short: string }[] = [
  { id: 'plan', short: t('plan only') },
  { id: 'ask', short: t('ask first') },
  { id: 'accept_edits', short: t('accept edits') },
  { id: 'auto', short: t('auto') },
]

/** The effort ring, the outermost; `null` is the model's own. */
export const EFFORT_RING: readonly { id: string | null; short: string }[] = [
  { id: null, short: t('auto') },
  { id: 'low', short: t('low') },
  { id: 'medium', short: t('medium') },
  { id: 'high', short: t('high') },
  { id: 'xhigh', short: t('xhigh') },
  { id: 'max', short: t('max') },
]

export type Family = 'claude' | 'codex' | 'acp'
export const familyOf = (agent: string): Family => (agent === 'claude' ? 'claude' : agent === 'codex' ? 'codex' : 'acp')

/** One sector of the model ring. */
export interface RimModel {
  /** As a mate's `model` names it; `null` is Claude on the profile's model. */
  id: string | null
  agent: string
  family: Family
  /** The name on the model ring, distinct inside its provider: `opus 5.5`, `gpt-5.5 mini`, `2.5 pro`. */
  short: string
  /** The picker's name: `Opus 5.5`. */
  label: string
  installed: boolean
  /** Why this login won't take it; the wheel can't land on it while it is set (lib/agents.ts). */
  held?: string
  speed?: number
  intelligence?: number
}

/** One sector of the provider ring, with the models the model ring offers once it is chosen. */
export interface Provider {
  agent: string
  /** The name on the provider ring: `claude`, `codex`, `gemini`, `copilot`. */
  name: string
  /** The agent's own label: `Gemini CLI`. */
  label: string
  family: Family
  installed: boolean
  /** Set when this login holds every one of its models: signed out, in practice. */
  held?: string
  models: RimModel[]
}

const PREFIXES = ['claude', 'codex', 'gemini']

/** A model's own name, lower case, without its maker's word or a release tag: `opus 5.5`, `gpt-5.5 mini`, `2.5 pro`. */
export function shortName(label: string, agentLabel: string): string {
  const own = agentLabel.toLowerCase().split(/\s+/)[0]!
  const words = label
    .toLowerCase()
    .replace(/\[.*\]$/, '')
    .replace(/-preview$/, '')
    .split(/\s+/)
    .flatMap((w) => (w.startsWith(`${own}-`) ? w.slice(own.length + 1).split('-') : [w]))
    .filter((w) => w && w !== own && !PREFIXES.includes(w))
  if (!words.length) return own
  // `Grok 4` stays `grok 4`: a name is never a bare number.
  return /[a-z]/.test(words.join('')) ? words.join(' ') : `${own} ${words.join(' ')}`
}

/** Whether a model row is only its agent's default (Claude's Default, `codex`, `gemini`). */
const agentDefault = (id: string | null, agent: string) => id === null || id === agent

/** A model's id without its agent: `codex/gpt-5.4` is `gpt-5.4`; a Claude id reads as its version, `claude-opus-4-7` as `Opus 4.7`. */
function idName(id: string | null, a: AgentView): string {
  if (id === null) return ''
  const tail = id.startsWith(`${a.id}/`) ? id.slice(a.id.length + 1) : id
  return a.id === 'claude' ? runningLabel(tail) : tail
}

/**
 * The model ring's name for each of a provider's models: its label, or its id where
 * the label has no version the id has; where two still read the same, the
 * id; then a number. Never two equal names on one provider.
 */
export function namesOf(models: readonly { id: string | null; label: string }[], a: AgentView): string[] {
  const first = models.map((m) => {
    if (agentDefault(m.id, a.id)) return t('default')
    const label = shortName(say(m.label), a.label)
    const fromId = shortName(idName(m.id, a), a.label)
    return !/\d/.test(label) && /\d/.test(fromId) ? fromId : label
  })
  const byId = first.map((n, i) => (first.indexOf(n) !== i || first.lastIndexOf(n) !== i ? shortName(idName(models[i]!.id, a), a.label) || n : n))
  return byId.map((n, i) => (byId.indexOf(n) !== i ? `${n} ${byId.slice(0, i).filter((x) => x === n).length + 1}` : n))
}

/** A provider's name on the provider ring: the agent's id before any dash, `grok-build` as `grok`. */
const providerName = (a: AgentView) => a.id.split('-')[0]!

/**
 * The provider ring: the providers this Mac offers (Claude always, and the mate's own
 * when it isn't installed), each with its models, its default first, then
 * least to most capable. Claude, Codex, then each ACP agent.
 */
export function tiersOf(agents: readonly AgentView[], current: string | null): Provider[] {
  const on = agentOf(current).id
  const offered = offeredAgents([...agents], on)
  const order: Family[] = ['claude', 'codex', 'acp']
  return order.flatMap((fam) =>
    offered
      .filter((a) => familyOf(a.id) === fam)
      .map((a): Provider => {
        const family = familyOf(a.id)
        // A model set with /model that the agent doesn't list still has a sector.
        const extra: ModelView[] = a.id === on && current && !a.models.some((m) => m.id === current) ? [{ id: current, label: agentOf(current).model ?? current, hint: '' }] : []
        const listed = [...a.models, ...extra]
        const names = namesOf(listed, a)
        const rows = listed.map((m, i): RimModel => ({ id: m.id, agent: a.id, family, short: names[i]!, label: say(m.label), installed: a.installed, held: modelHoldIn([...agents], m.id), speed: m.speed, intelligence: m.intelligence }))
        // Least to most: the default, then unrated rows in ttyld's order, then the rated ones.
        const rated = rows.filter((r) => r.intelligence != null && !agentDefault(r.id, a.id)).sort((x, y) => x.intelligence! - y.intelligence! || (x.speed ?? 0) - (y.speed ?? 0))
        const models = [...rows.filter((r) => agentDefault(r.id, a.id)), ...rows.filter((r) => r.intelligence == null && !agentDefault(r.id, a.id)), ...rated]
        // A provider is out of play only when it holds every model it offers: a signed-out login.
        const held = models.length && models.every((m) => m.held) ? models[0]!.held : undefined
        return { agent: a.id, name: providerName(a), label: a.label, family, installed: a.installed, held, models }
      }),
  )
}

/** Every model the wheel offers, provider by provider. */
export const rimOf = (agents: readonly AgentView[], current: string | null): RimModel[] => tiersOf(agents, current).flatMap((p) => p.models)

/** Where a model sits: its provider's sector and its own on the model ring, or its provider's default. */
export function placeOf(tiers: readonly Provider[], model: string | null): { p: number; m: number } {
  for (const [p, prov] of tiers.entries()) {
    const m = prov.models.findIndex((x) => x.id === model)
    if (m >= 0) return { p, m }
  }
  const p = Math.max(0, tiers.findIndex((x) => x.agent === agentOf(model).id))
  return { p, m: 0 }
}

/** Which of a ring's sectors match what was typed. Empty matches all. */
export function ringMatches(names: readonly string[][], typed: string): boolean[] {
  const q = typed.trim().toLowerCase()
  return names.map((words) => !q || words.some((s) => s.toLowerCase().includes(q)))
}

/** The next selectable index from `from` in direction `dir`, or `from` when there is none. */
export function step(ok: readonly boolean[], from: number, dir: 1 | -1): number {
  for (let i = from + dir; i >= 0 && i < ok.length; i += dir) if (ok[i]) return i
  return from
}

// ---- what a steer sends ----

/** A mate's three settings as the wheel holds them. */
export interface Settings {
  mode: PermissionMode
  effort: string | null
  model: string | null
}

/**
 * The `PATCH /v1/mates/{id}` body for a commit: only what changed, effort
 * left out when it doesn't reach the agent. `""` is the default for both.
 */
export function patchOf(before: Settings, after: Settings, effortReaches: boolean): Partial<{ permission_mode: PermissionMode; effort: string; model: string }> {
  const out: Partial<{ permission_mode: PermissionMode; effort: string; model: string }> = {}
  if (after.mode !== before.mode) out.permission_mode = after.mode
  if (effortReaches && (after.effort ?? null) !== (before.effort ?? null)) out.effort = after.effort ?? ''
  if ((after.model ?? null) !== (before.model ?? null)) out.model = after.model ?? ''
  return out
}

// ---- crew bounds and the clamps the Captain applies ----

export interface BoundsRules {
  raise_on_bounce: boolean
  switch_on_cap: boolean
  lower_on_easy: boolean
  ask_before_auto: boolean
}

export const DEFAULT_RULES: BoundsRules = { raise_on_bounce: true, switch_on_cap: true, lower_on_easy: false, ask_before_auto: true }

/** `GET /v1/workspaces/{n}/crew/bounds`'s `bounds`. */
export interface Bounds {
  max_mode: PermissionMode
  effort_min: string
  effort_max: string
  /** Allowed models as a mate's `model` names them; an agent id alone allows all of its models. */
  models: string[]
  rules: BoundsRules
  set_at: number
}

const MODE_RANK = PERMISSIONS.map((p) => p.id)
const EFFORT_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'] as const

/** The highest allowed mode at or below the mate's: bounds never raise a mate's permission. */
export function clampMode(mode: PermissionMode, max: PermissionMode): PermissionMode {
  return MODE_RANK.indexOf(mode) <= MODE_RANK.indexOf(max) ? mode : max
}

/** Effort clamped into the range; the model's own (`null`) counts as inside. */
export function clampEffort(effort: string | null, min: string, max: string): string | null {
  if (effort === null) return null
  const i = EFFORT_LEVELS.indexOf(effort as (typeof EFFORT_LEVELS)[number])
  const lo = EFFORT_LEVELS.indexOf(min as (typeof EFFORT_LEVELS)[number])
  const hi = EFFORT_LEVELS.indexOf(max as (typeof EFFORT_LEVELS)[number])
  return EFFORT_LEVELS[Math.min(hi, Math.max(lo, i))]!
}

/** Whether a model is inside the allowed list: named, or its agent named alone. Claude's default needs `claude`. */
export function allowedModel(model: string | null, models: readonly string[]): boolean {
  return models.includes(model ?? 'claude') || models.includes(agentOf(model).id)
}

/**
 * The nearest allowed model to `model`: itself when allowed; else the
 * closest allowed of the same agent, then of the same family, then by
 * intelligence and then speed; else the first allowed. Never a model the
 * Mac doesn't have; null when nothing allowed is installed.
 */
export function clampModel(model: string | null, models: readonly string[], agents: readonly AgentView[]): string | null {
  if (allowedModel(model, models)) return model
  const meters = (id: string | null) => agents.flatMap((a) => a.models).find((m) => m.id === id)
  const here = meters(model)
  const agent = agentOf(model).id
  const choices = agents
    .filter((a) => a.installed)
    .flatMap((a) => a.models.map((m) => ({ id: m.id, agent: a.id })))
    .filter((c) => allowedModel(c.id, models))
  if (!choices.length) return null
  const tier = (c: { agent: string }) => (c.agent === agent ? 0 : familyOf(c.agent) === familyOf(agent) ? 1 : 2)
  const dist = (c: { id: string | null }, key: 'intelligence' | 'speed') => {
    const a = here?.[key]
    const b = meters(c.id)?.[key]
    return a == null || b == null ? 9 : Math.abs(a - b)
  }
  const ranked = choices
    .map((c, i) => ({ c, i }))
    .sort((x, y) => tier(x.c) - tier(y.c) || dist(x.c, 'intelligence') - dist(y.c, 'intelligence') || dist(x.c, 'speed') - dist(y.c, 'speed') || x.i - y.i)
  return ranked[0]!.c.id
}

/** A mate's settings moved inside the bounds; what is inside stays. */
export function clampSettings(s: Settings, b: Bounds, agents: readonly AgentView[]): Settings {
  return { mode: clampMode(s.mode, b.max_mode), effort: clampEffort(s.effort, b.effort_min, b.effort_max), model: clampModel(s.model, b.models, agents) ?? s.model }
}

/** Where a mate stands against the bounds, as the crew list words it. */
export function standing(s: Settings, b: Bounds | null, pinned: boolean, agents: readonly AgentView[]): 'pinned' | 'inside' | 'above' | 'outside' {
  if (pinned) return 'pinned'
  if (!b) return 'inside'
  const c = clampSettings(s, b, agents)
  if (c.mode === s.mode && c.effort === s.effort && c.model === s.model) return 'inside'
  return c.model === s.model ? 'above' : 'outside'
}

/** The allowed providers as the bar and the card name them: `claude codex gemini`. */
export function providersOf(models: readonly string[], agents: readonly AgentView[]): { name: string; allowed: boolean }[] {
  const shown = offeredAgents([...agents]).filter((a) => a.installed)
  const named = shown.filter((a) => a.id === 'claude' || a.id === 'codex' || a.models.length > 1)
  const rest = shown.filter((a) => !named.includes(a))
  const on = (a: AgentView) => models.includes(a.id) || a.models.some((m) => m.id !== null && models.includes(m.id)) || (a.id === 'claude' && models.some((m) => agentOf(m).id === 'claude'))
  return [
    // The provider ring's own name for each provider (tiersOf), so the bar, the card and the wheel read alike.
    ...named.map((a) => ({ name: a.id.split('-')[0]!, allowed: on(a) })),
    ...(rest.length ? [{ name: 'acp', allowed: rest.some(on) }] : []),
  ]
}

/** A segment bar: one cell per option, lit over the allowed ones. */
export const modeCells = (max: PermissionMode) => PERMISSIONS.map((_, i) => i <= MODE_RANK.indexOf(max))
/** The effort bar keeps a cell for the model's own, never lit: a bound is levels. */
export const effortCells = (min: string, max: string) =>
  EFFORT_RING.map((e) => {
    const i = EFFORT_LEVELS.indexOf(e.id as (typeof EFFORT_LEVELS)[number])
    return i >= 0 && i >= EFFORT_LEVELS.indexOf(min as (typeof EFFORT_LEVELS)[number]) && i <= EFFORT_LEVELS.indexOf(max as (typeof EFFORT_LEVELS)[number])
  })

export const EFFORTS_ORDER = EFFORT_LEVELS
export const MODES_ORDER = MODE_RANK

// ---- crew mode: the bounds on the wheel (S6) ----

/** Which of every provider's models the bounds allow. */
export const rimAllowed = (rim: readonly RimModel[], models: readonly string[]) => rim.map((m) => allowedModel(m.id, models))

/**
 * The bounds' `models` from the allowed models: an agent with all of
 * its sectors allowed goes by its id alone, so its models the Mac gets later
 * are allowed too; otherwise each allowed model by name.
 */
export function modelsOf(rim: readonly RimModel[], allowed: readonly boolean[]): string[] {
  const out: string[] = []
  for (const agent of [...new Set(rim.map((m) => m.agent))]) {
    const own = rim.map((m, i) => ({ m, on: allowed[i]! })).filter((x) => x.m.agent === agent)
    if (own.every((x) => x.on)) out.push(agent)
    else for (const x of own) if (x.on) out.push(x.m.id ?? agent)
  }
  return out
}

/** Bounds to start crew mode from when none are set: the rules' defaults, nothing narrowed. */
export const OPEN_BOUNDS: Bounds = { max_mode: 'accept_edits', effort_min: 'low', effort_max: 'max', models: [], rules: DEFAULT_RULES, set_at: 0 }

/** The crew's ranges as wheel indexes: ring 1's top, ring 2's two ends (1..5: 0 is the model's own). */
export function rangesOf(b: Bounds): { modeHi: number; effLo: number; effHi: number } {
  return {
    modeHi: Math.max(0, MODE_RANK.indexOf(b.max_mode)),
    effLo: Math.max(1, EFFORT_RING.findIndex((e) => e.id === b.effort_min)),
    effHi: Math.max(1, EFFORT_RING.findIndex((e) => e.id === b.effort_max)),
  }
}

/** Moves one end of a range to `to`, keeping the other on its side: a range is never empty. */
export function moveEnd(lo: number, hi: number, end: 'lo' | 'hi', to: number, min: number, max: number): [number, number] {
  const k = Math.max(min, Math.min(max, to))
  return end === 'lo' ? [Math.min(k, hi), hi] : [lo, Math.max(k, lo)]
}

/** The end of a range nearer `k`; a tie goes to the top. */
export const nearerEnd = (lo: number, hi: number, k: number): 'lo' | 'hi' => (Math.abs(k - lo) < Math.abs(k - hi) ? 'lo' : 'hi')
