// The theme engine (docs/DESIGN.md, "Theming"). A theme is a background,
// a text colour and an accent for each scheme it has, dark, light or both,
// and every surface is mixed from them by one ratio table. The themes are
// data in themes.json, which the iPhone app can read too. A theme may set a
// token by hand (`tuned`): Warm ink does, so ttyl's look before themes
// stays exact.

import table from './themes.json'

/** A colour as lowercase `#rrggbb`. */
export type Hex = string & { readonly hex: unique symbol }
export type Scheme = 'light' | 'dark'

/**
 * The CSS variables the engine sets, without their `--`. Where styles.css
 * had a name before themes it keeps it: DESIGN.md's `bg` is `window-bg`,
 * `pane` is `solid` (with `glass` and `glass-idle` over it), `dim` is
 * `text-dim`, `hover` is `fill-soft` and `running` is `ring`.
 */
export type Token =
  | 'window-bg'
  | 'solid'
  | 'glass'
  | 'glass-idle'
  | 'sidebar'
  | 'card'
  | 'raised'
  | 'text'
  | 'text-dim'
  | 'faint'
  | 'edge'
  | 'edge-strong'
  | 'fill'
  | 'fill-soft'
  | 'ring'
  | 'accent'
  | 'on-accent'
  | 'accent-soft'
  | 'accent-ring'

export interface Palette {
  bg: Hex
  fg: Hex
  accent: Hex
  /** Tokens set by hand instead of mixed. */
  tuned?: Partial<Record<Token, string>>
  /** The iPhone's tokens set by hand (ios/TtylKit/Sources/TtylKit/Themes.swift). */
  phone?: Record<string, string>
}

/** A theme with one scheme paints it whatever scheme is asked for (`shown`). */
export type Theme = { id: string; name: string } & ({ light: Palette; dark?: Palette } | { light?: Palette; dark: Palette })

// Our own file, so it is checked by theme.test.ts rather than parsed here.
/** Default first. */
export const THEMES = table.themes as unknown as readonly Theme[]
/** The accent swatches offered beside the theme's own. */
export const ACCENTS = table.accents as unknown as readonly Hex[]

export const SCHEMES = ['auto', 'light', 'dark'] as const
/**
 * How the boxes tile (tiling.ts SPACING): rounded cards apart, or seamless
 * panes edge to edge. A value from before these, `classic` or `glass`,
 * reads as the default.
 */
export const STYLES = ['cards', 'seamless'] as const
export const DENSITIES = ['comfortable', 'compact'] as const

/** Mirrors `Appearance` in crates/ttyl-api/src/api.rs (`GET`/`PUT /v1/appearance`). */
export interface Appearance {
  theme: string
  scheme: (typeof SCHEMES)[number]
  style: (typeof STYLES)[number]
  density: (typeof DENSITIES)[number]
  /** Replaces the theme's accent. */
  accent: Hex | null
  /** The Mac window's ground lets the desktop through, faintly. */
  translucent: boolean
}

export const DEFAULT_APPEARANCE: Appearance = {
  theme: 'default',
  scheme: 'auto',
  style: 'cards',
  density: 'comfortable',
  accent: null,
  translucent: true,
}

export function parseHex(v: unknown): Hex | null {
  if (typeof v !== 'string') return null
  const s = v.trim().toLowerCase()
  return /^#[0-9a-f]{6}$/.test(s) ? (s as Hex) : null
}

const oneOf = <T extends string>(v: unknown, options: readonly T[], fallback: T): T =>
  options.includes(v as T) ? (v as T) : fallback

/** A stored or received appearance; whatever isn't valid keeps its default. */
export function parseAppearance(raw: unknown): Appearance {
  const o: Record<string, unknown> = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const d = DEFAULT_APPEARANCE
  return {
    theme: THEMES.some((t) => t.id === o.theme) ? (o.theme as string) : d.theme,
    scheme: oneOf(o.scheme, SCHEMES, d.scheme),
    style: oneOf(o.style, STYLES, d.style),
    density: oneOf(o.density, DENSITIES, d.density),
    accent: parseHex(o.accent),
    translucent: typeof o.translucent === 'boolean' ? o.translucent : d.translucent,
  }
}

export const themeOf = (id: string): Theme => THEMES.find((t) => t.id === id) ?? THEMES[0]!

/** The scheme the appearance asks for: its own, or the system's for Auto. */
export const schemeOf = (a: Appearance, systemDark: boolean): Scheme =>
  a.scheme === 'auto' ? (systemDark ? 'dark' : 'light') : a.scheme

/** What `theme` paints when `asked` is asked for: that scheme, or the theme's own when it has only the other. */
export function shown(theme: Theme, asked: Scheme): { scheme: Scheme; palette: Palette } {
  const other = asked === 'dark' ? 'light' : 'dark'
  const palette = theme[asked]
  return palette ? { scheme: asked, palette } : { scheme: other, palette: theme[other]! }
}

/**
 * Percentages of the text colour: `mix` over the background (an opaque
 * colour), `alpha` as its opacity over whatever is under it.
 */
const RATIO = {
  mix: { pane: 2, sidebar: 4, card: 5, raised: 8.5, faint: 48, dim: 63 },
  alpha: {
    dark: { edge: 11, 'edge-strong': 20 },
    light: { edge: 12, 'edge-strong': 22 },
    fill: 8.5,
    hover: 4.8,
    running: 80,
  },
  /** Of the pane colour, for the input bar and popovers. */
  glass: 90,
  glassIdle: 84,
  /** Of the accent. */
  accentSoft: 9.2,
  accentRing: 12.7,
} as const

/** `dim` text reads on a pane at least this well (WCAG AA). */
const DIM_CONTRAST = 4.5

type RGB = readonly [number, number, number]

const rgb = (h: Hex): RGB => {
  const n = parseInt(h.slice(1), 16)
  return [n >> 16, (n >> 8) & 255, n & 255]
}

const hex = (c: readonly number[]): Hex =>
  `#${c.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}` as Hex

/** `p`% of `c` over `base`. */
const mix = (c: Hex, p: number, base: Hex): Hex => {
  const a = rgb(c)
  const b = rgb(base)
  return hex(a.map((v, i) => b[i]! + ((v - b[i]!) * p) / 100))
}

/** `c` at `p`% opacity. */
const alpha = (c: Hex, p: number): string => `rgba(${rgb(c).join(', ')}, ${+(p / 100).toFixed(4)})`

const luminance = (h: Hex): number => {
  const [r, g, b] = rgb(h).map((v) => {
    const s = v / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!
}

/** WCAG contrast ratio. */
export const contrast = (a: Hex, b: Hex): number => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi! + 0.05) / (lo! + 0.05)
}

/** The accent reads as light: dark text goes on it (the prototypes' luma test). */
const lightAccent = (h: Hex): boolean => {
  const [r, g, b] = rgb(h)
  return (0.299 * r + 0.587 * g + 0.114 * b) / 255 > 0.62
}

const WHITE = '#ffffff' as Hex
const NEAR_BLACK = '#111111' as Hex

/** The CSS variables for one theme's palette in one scheme. */
export function tokens(p: Palette, scheme: Scheme, accentOverride: Hex | null = null): Record<`--${Token}`, string> {
  const dark = scheme === 'dark'
  const over = (pct: number) => mix(p.fg, pct, p.bg)
  const pane = over(RATIO.mix.pane)
  // Dim starts at its share and takes more of the text colour until it
  // reads on the pane.
  let dimShare: number = RATIO.mix.dim
  while (dimShare < 100 && contrast(over(dimShare), pane) < DIM_CONTRAST) dimShare += 0.5
  const accent = accentOverride ?? p.accent
  const edges = dark ? RATIO.alpha.dark : RATIO.alpha.light
  const made: Record<Token, string> = {
    'window-bg': p.bg,
    solid: pane,
    glass: alpha(pane, RATIO.glass),
    'glass-idle': alpha(pane, RATIO.glassIdle),
    sidebar: over(RATIO.mix.sidebar),
    card: dark ? over(RATIO.mix.card) : WHITE,
    raised: over(RATIO.mix.raised),
    text: p.fg,
    'text-dim': over(dimShare),
    faint: over(RATIO.mix.faint),
    edge: alpha(p.fg, edges.edge),
    'edge-strong': alpha(p.fg, edges['edge-strong']),
    fill: alpha(p.fg, RATIO.alpha.fill),
    'fill-soft': alpha(p.fg, RATIO.alpha.hover),
    // A running mate's ring is ink, never the accent.
    ring: alpha(p.fg, RATIO.alpha.running),
    accent,
    'on-accent': !lightAccent(accent) ? WHITE : dark ? p.bg : NEAR_BLACK,
    'accent-soft': alpha(accent, RATIO.accentSoft),
    'accent-ring': alpha(accent, RATIO.accentRing),
  }
  const tuned = { ...p.tuned }
  // A tuned label is for the theme's own accent, not a picked one.
  if (accentOverride) delete tuned['on-accent']
  // A tuned pane carries its glass with it.
  const solid = parseHex(tuned.solid)
  if (solid) Object.assign(made, { glass: alpha(solid, RATIO.glass), 'glass-idle': alpha(solid, RATIO.glassIdle) })
  const out = {} as Record<`--${Token}`, string>
  for (const [k, v] of Object.entries({ ...made, ...tuned })) out[`--${k as Token}`] = v
  return out
}
