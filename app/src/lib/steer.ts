// Crew steering's geometry and rules (docs/CREW-STEERING.md): the wheel is a
// fan of three rings over the knob, permission inside, effort, then the
// model on the rim. Angles are degrees from straight up, negative to the
// left. Everything here is pure, so the wheel, its tests and the Captain's
// clamps read the same numbers.

import { agentOf, offeredAgents, say, type AgentView } from './agents.ts'
import { t } from './i18n/index.ts'
import type { PermissionMode } from './types.ts'

/** Half the fan: each ring spans ±SWING from straight up. */
export const SWING = 62
/** Permission, effort, model. */
export const RADII = [96, 158, 226] as const
/** Where each ring's band ends, halfway to the next ring. */
export const BANDS = [127, 192] as const
/** The backdrop wedge: the swing plus this, out to the rim plus BACKDROP_PAD. */
export const BACKDROP_SWING = SWING + 8
export const BACKDROP_PAD = 70
/** Option names sit this far outside their ring; a set ring's one word, SET_GAP. */
export const LABEL_GAP = 13
export const SET_GAP = 11
/** The future knob sits this far inside the active ring. */
export const FUTURE_INSET = 22
/** A ring's number, just left of its left end. */
export const NUMBER_ANGLE = -65.4
/** Names closer than this to straight up sit centred above their point. */
const UPRIGHT = 12
/** Crew mode leaves this much of each sector's ends undrawn, so the allowed run reads as segments. */
export const SECTOR_GAP = 0.7

export type Ring = 0 | 1 | 2
export const RINGS: readonly Ring[] = [0, 1, 2]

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
  if (r < BANDS[0] * scale) return 0
  if (r < BANDS[1] * scale) return 1
  return 2
}

/** The sector an angle picks on a ring of `n`, clamped to the swing. */
export function sectorAt(deg: number, n: number): number {
  if (n <= 0) return -1
  const k = Math.floor(((Math.max(-SWING, Math.min(SWING, deg)) + SWING) / (2 * SWING)) * n)
  return Math.min(n - 1, Math.max(0, k))
}

/** Where a point lands: its ring and its sector there, or null below the knob or outside the backdrop. */
export function hit(dx: number, dy: number, counts: readonly number[], scale = 1): { ring: Ring; sector: number } | null {
  const { r, deg } = polar(dx, dy)
  if (dy > 0 || r > (RADII[2] + BACKDROP_PAD) * scale) return null
  const ring = ringAt(r, scale)
  return { ring, sector: sectorAt(deg, counts[ring] ?? 0) }
}

/** The radii's scale for a window with `room` px above the knob: the fan wants 300, and shrinks no smaller than 0.75. */
export const scaleFor = (room: number) => Math.max(0.75, Math.min(1, room / 300))

/** An arc from a0 to a1 (degrees) at radius r, as an SVG path. */
export function arc(cx: number, cy: number, r: number, a0: number, a1: number): string {
  const p = point(cx, cy, a0, r)
  const q = point(cx, cy, a1, r)
  return `M${f(p.x)} ${f(p.y)}A${r} ${r} 0 ${a1 - a0 > 180 ? 1 : 0} 1 ${f(q.x)} ${f(q.y)}`
}

/** One decimal, as the designs write coordinates. */
export const f = (n: number) => (Math.round(n * 10) / 10).toFixed(1)

/** How a name at angle θ is anchored: centred above near the top, else away from the middle. */
export function anchor(deg: number): { anchor: 'start' | 'middle' | 'end'; baseline: 'auto' | 'central' } {
  if (Math.abs(deg) < UPRIGHT) return { anchor: 'middle', baseline: 'auto' }
  return { anchor: deg > 0 ? 'start' : 'end', baseline: 'central' }
}

/** JetBrains Mono's advance at `size` px. */
export const MONO = 0.6

/** The inverted box behind a candidate's name: 3 px each side, 14 tall. */
export function nameBox(x: number, y: number, text: string, at: ReturnType<typeof anchor>, size = 10): { x: number; y: number; width: number; height: number } {
  const width = text.length * size * MONO + 6
  const left = at.anchor === 'middle' ? x - width / 2 : at.anchor === 'start' ? x - 3 : x - width + 3
  return { x: left, y: at.baseline === 'auto' ? y - 11 : y - 7, width, height: 14 }
}

// ---- the options, least to most ----

/** Ring 1, by what a mate may do. Not the order of MODES. */
export const PERMISSIONS: readonly { id: PermissionMode; short: string }[] = [
  { id: 'plan', short: t('plan only') },
  { id: 'ask', short: t('ask first') },
  { id: 'accept_edits', short: t('accept edits') },
  { id: 'auto', short: t('auto') },
]

/** Ring 2; `null` is the model's own. */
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

/** One sector of the rim. */
export interface RimModel {
  /** As a mate's `model` names it; `null` is Claude on the profile's model. */
  id: string | null
  agent: string
  family: Family
  /** The name on the rim: `opus`, `gpt-5.5`, `2.5 pro`. */
  short: string
  /** The picker's name: `Opus 5.5`. */
  label: string
  installed: boolean
  speed?: number
  intelligence?: number
  /** Its group on the rim: CLAUDE, CODEX, an ACP agent's name, or ACP for the single-model agents. */
  group: string
}

const PREFIXES = ['claude', 'codex', 'gemini']

/** A model's name as the rim writes it: lower case, without its maker's word or a release tag. */
export function shortName(label: string, agentLabel: string): string {
  const own = agentLabel.toLowerCase().split(/\s+/)[0]!
  let words = label
    .toLowerCase()
    .replace(/-preview$/, '')
    .split(/\s+/)
    .flatMap((w) => (w.startsWith(`${own}-`) ? w.slice(own.length + 1).split('-') : [w]))
    .filter((w) => w !== own && !PREFIXES.includes(w))
  if (words.length === 0) return own
  // `Opus 5.5` is opus; `GPT-5.5 Codex Mini` is mini.
  if (words.length > 1 && /^\d+(\.\d+)?$/.test(words.at(-1)!)) words = words.slice(0, -1)
  if (words.length > 1 && /[a-z]/.test(words[0]!) && /\d/.test(words[0]!)) words = words.slice(1)
  return words.join(' ')
}

/** Whether a model row is only its agent's default (`codex`, `gemini`, Claude's Default): the chip keeps those. */
const agentDefault = (id: string | null, agent: string) => id === null || id === agent

/**
 * The rim: what the picker offers, grouped Claude, Codex, then each ACP
 * agent, least to most capable inside a group. An agent's bare default
 * shows only when it is all the agent has or the mate runs on it.
 */
export function rimOf(agents: readonly AgentView[], current: string | null): RimModel[] {
  const on = agentOf(current).id
  const shown = [...offeredAgents([...agents], on), ...agents.filter((a) => a.id === on && !a.installed && !offeredAgents([...agents], on).includes(a))]
  const rows = shown.flatMap((a) => {
    const family = familyOf(a.id)
    const named = a.models.filter((m) => !agentDefault(m.id, a.id))
    const list = (named.length ? a.models.filter((m) => !agentDefault(m.id, a.id) || m.id === current || (m.id === null && current === null && a.id === on)) : a.models).map((m) => ({
      id: m.id,
      agent: a.id,
      family,
      short: agentDefault(m.id, a.id) && named.length ? (m.id === null ? 'default' : shortName(a.label, a.label)) : shortName(say(m.label), a.label),
      label: say(m.label),
      installed: a.installed,
      speed: m.speed,
      intelligence: m.intelligence,
      group: family === 'acp' ? a.label.split(/\s+/)[0]!.toUpperCase() : family.toUpperCase(),
      single: named.length <= 1,
    }))
    // Least to most: unrated rows keep their place ahead of the rated ones.
    const rated = list.filter((r) => r.intelligence != null).sort((x, y) => x.intelligence! - y.intelligence! || (x.speed ?? 0) - (y.speed ?? 0))
    const sorted = [...list.filter((r) => r.intelligence == null), ...rated]
    // A model set with /model that the agent doesn't list still has a sector.
    if (a.id === on && current && !a.models.some((m) => m.id === current))
      sorted.push({ id: current, agent: a.id, family, short: shortName(agentOf(current).model ?? current, a.label), label: current, installed: a.installed, speed: undefined, intelligence: undefined, group: sorted[0]?.group ?? family.toUpperCase(), single: false })
    return sorted
  })
  const order: Family[] = ['claude', 'codex', 'acp']
  return order.flatMap((fam) =>
    rows
      .filter((r) => r.family === fam)
      // Agents with a single model each share one ACP group, as the frames draw opencode and goose.
      .map(({ single, ...r }) => (fam === 'acp' && single ? { ...r, group: 'ACP' } : r)),
  )
}

/** The rim's groups as runs of sectors, in order. */
export function groupsOf(rim: readonly RimModel[]): { name: string; from: number; to: number }[] {
  const out: { name: string; from: number; to: number }[] = []
  rim.forEach((m, i) => {
    const last = out.at(-1)
    if (last && last.name === m.group && last.to === i) last.to = i + 1
    else out.push({ name: m.group, from: i, to: i + 1 })
  })
  return out
}

/** The rim's sectors that match what was typed: its name, its agent, its group. Empty matches all. */
export function rimMatches(rim: readonly RimModel[], typed: string): boolean[] {
  const q = typed.trim().toLowerCase()
  return rim.map((m) => !q || [m.short, m.label, m.agent, m.group].some((s) => s.toLowerCase().includes(q)))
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
    ...named.map((a) => ({ name: a.id === 'claude' || a.id === 'codex' ? a.id : a.label.split(/\s+/)[0]!.toLowerCase(), allowed: on(a) })),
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

/** The rim's sectors the bounds allow. */
export const rimAllowed = (rim: readonly RimModel[], models: readonly string[]) => rim.map((m) => allowedModel(m.id, models))

/**
 * The bounds' `models` from the rim's allowed sectors: an agent with all of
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
