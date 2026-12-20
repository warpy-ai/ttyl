// The theme engine (docs/DESIGN.md, "Theming"). A theme is a background,
// a text colour and an accent for each scheme it has, dark, light or both.
// The window paints the quiet scale: a ground, flat cards on it, and grey
// steps that lean only slightly toward the theme's hue, so the accent
// carries its character. Each built-in theme writes its scale out
// (`quiet`); an imported one has it mixed from its background and text.
// The themes are data in themes.json, which the iPhone app reads too.

import table from './themes.json'

/** A colour as lowercase `#rrggbb`. */
export type Hex = string & { readonly hex: unique symbol }
export type Scheme = 'light' | 'dark'

/**
 * The CSS variables the engine sets, without their `--`. Where styles.css
 * had a name before the quiet scale it keeps it: the scale's `ground` is
 * `window-bg`, `card` is `solid` and `card` (with `glass` and `glass-idle`
 * over it), `chip` is `raised`, `line` is `edge`, `ink` is `text` and
 * `muted` is `text-dim`. A running mate's ring is `ring`.
 */
export type Token =
  | 'window-bg'
  | 'solid'
  | 'glass'
  | 'glass-idle'
  | 'sidebar'
  | 'card'
  | 'raised'
  | 'hover'
  | 'text'
  | 'body'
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
  | 'cursor'
  | 'cursor-text'
  | 'caret'
  | 'selection'
  | 'selection-text'
  | 'link'

/**
 * The quiet scale, darkest to lightest in dark: the window's ground, the
 * cards on it, a chip or selected row on a card, the pointer over one, and
 * the 1 px line; then the text, headings in `ink`, reading in `body`, the
 * rest in `muted`. `faint` marks rails and dashes, never text.
 */
export const QUIET_STEPS = ['ground', 'card', 'chip', 'hover', 'line', 'ink', 'body', 'muted', 'faint'] as const
export type Quiet = Record<(typeof QUIET_STEPS)[number], Hex>

/** The colours a theme may set for the cursor, the caret and selection (E6); each falls back when unset (`tokens`). */
export const SLOTS = ['cursor', 'cursor_text', 'caret', 'selection', 'selection_text'] as const
export type Slot = (typeof SLOTS)[number]

type Tuple<T, N extends number, R extends T[] = []> = R['length'] extends N ? R : Tuple<T, N, [...R, T]>
/** The terminal's 16 colours, normal 0–7 then bright 8–15. */
export type Ansi = Readonly<Tuple<Hex, 16>>

/**
 * One scheme of a theme. themes.json also carries `tuned` and `phone`
 * for the iPhone (ios/TtylKit/Sources/TtylKit/Themes.swift), which the
 * window doesn't read.
 */
export interface Palette extends Partial<Record<Slot, Hex>> {
  bg: Hex
  fg: Hex
  accent: Hex
  /** The scale written out, on every built-in theme. */
  quiet?: Quiet
  /** Unset, the terminal keeps ttyl's own 16. */
  ansi?: Ansi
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
/**
 * Where the owner types: inline at the end of each box, with Mod+K opening
 * a bar for the workspace. The docked bar under the boxes is gone (#683);
 * a look saved with `docked`, or anything else, reads as inline.
 */
export const INPUTS = ['inline'] as const
/** The terminal's 16 colours: the theme's own when it sets them, or ttyl's (Look & feel › Terminal colours). */
export const TERMINAL_COLOURS = ['theme', 'ttyl'] as const
export type TerminalColours = (typeof TERMINAL_COLOURS)[number]

/** ttyl's own 16 for each scheme, for a theme that sets none and when the owner picks them. */
export const TTYL_ANSI = {
  dark: [
    '#3a3a40', '#f2555a', '#4cc47a', '#e3b341', '#5b9cf5', '#b48cf5', '#3dbcc4', '#c8c8ce',
    '#6b6b73', '#ff7b7f', '#6fdc95', '#f2cc60', '#7fb4ff', '#cbabff', '#63d3da', '#f2f2f4',
  ],
  light: [
    '#17171a', '#c4313b', '#1a7f37', '#9a6700', '#2f6bd3', '#8250df', '#1b7c83', '#5b5b66',
    '#8a8a94', '#d6454f', '#24934a', '#b07a0a', '#4a82e0', '#9567e8', '#2a9098', '#a3a3ab',
  ],
} as unknown as Record<Scheme, Ansi>

/** Mirrors `Appearance` in crates/ttyl-api/src/api.rs (`GET`/`PUT /v1/appearance`). */
export interface Appearance {
  /** The theme the window paints now, for a client that knows only one (an older phone). */
  theme: string
  /** Look & feel's two picks: the theme for dark, and the one for light. */
  dark_theme: string
  light_theme: string
  scheme: (typeof SCHEMES)[number]
  style: (typeof STYLES)[number]
  density: (typeof DENSITIES)[number]
  /** Replaces the theme's accent. */
  accent: Hex | null
  /** The Mac window's ground lets the desktop through, faintly. */
  translucent: boolean
  input: (typeof INPUTS)[number]
  terminal_colours: TerminalColours
  /** Themes the owner imported (`parseThemeFile`), after the built-in ones. */
  themes: Theme[]
}

export const DEFAULT_APPEARANCE: Appearance = {
  theme: 'default',
  dark_theme: 'default',
  light_theme: 'default',
  scheme: 'auto',
  style: 'cards',
  density: 'comfortable',
  accent: null,
  translucent: false,
  input: 'inline',
  terminal_colours: 'theme',
  themes: [],
}

export function parseHex(v: unknown): Hex | null {
  if (typeof v !== 'string') return null
  const s = v.trim().toLowerCase()
  return /^#[0-9a-f]{6}$/.test(s) ? (s as Hex) : null
}

const oneOf = <T extends string>(v: unknown, options: readonly T[], fallback: T): T =>
  options.includes(v as T) ? (v as T) : fallback

/**
 * A stored or received appearance; whatever isn't valid keeps its default.
 * A bad imported theme is dropped, and so is a second one with the same id:
 * the phone keeps the first too, and ttyld refuses a list with both.
 */
export function parseAppearance(raw: unknown): Appearance {
  const o = record(raw) ?? {}
  const d = DEFAULT_APPEARANCE
  const themes = (Array.isArray(o.themes) ? o.themes : [])
    .flatMap((x) => {
      try {
        return [parseTheme(x)]
      } catch {
        return []
      }
    })
    .filter((x, i, all) => all.findIndex((y) => y.id === x.id) === i)
  const known = (v: unknown): string | null => (themesOf(themes).some((x) => x.id === v) ? (v as string) : null)
  const theme = known(o.theme) ?? d.theme
  return {
    theme,
    // A look saved before the two picks had one theme for both.
    dark_theme: known(o.dark_theme) ?? theme,
    light_theme: known(o.light_theme) ?? theme,
    scheme: oneOf(o.scheme, SCHEMES, d.scheme),
    style: oneOf(o.style, STYLES, d.style),
    density: oneOf(o.density, DENSITIES, d.density),
    accent: parseHex(o.accent),
    translucent: typeof o.translucent === 'boolean' ? o.translucent : d.translucent,
    input: oneOf(o.input, INPUTS, d.input),
    terminal_colours: oneOf(o.terminal_colours, TERMINAL_COLOURS, d.terminal_colours),
    themes,
  }
}

const record = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null

/** Why a theme file is refused. Look & feel words it; `key` is a field's path, like `dark.accent`. */
export type Refusal =
  | { why: 'too-big' }
  | { why: 'not-json' }
  | { why: 'not-a-theme' }
  | { why: 'unknown-scheme'; key: string }
  | { why: 'missing'; key: string }
  | { why: 'bad-id'; id: string }
  | { why: 'built-in'; id: string }
  | { why: 'long-name' }
  | { why: 'not-a-palette'; key: string }
  | { why: 'unknown-token'; key: string }
  | { why: 'bad-colour'; key: string; value: string }
  | { why: 'bad-ansi'; key: string }
  | { why: 'no-palette' }

export class ThemeRefused extends Error {
  constructor(readonly refusal: Refusal) {
    super(refusal.why)
  }
}

/** A theme file (Look & feel › Import). Throws ThemeRefused. */
export function parseThemeFile(text: string): Theme {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    throw new ThemeRefused({ why: 'not-json' })
  }
  return parseTheme(raw)
}

export const MAX_THEME_NAME = 40
/** In bytes. Look & feel refuses a bigger file without reading it. */
export const MAX_THEME_FILE = 64 * 1024

/**
 * One entry of themes.json, from outside: an `id`, a `name`, and a `bg`,
 * `fg` and `accent` for dark, light or both, each of which may also set the
 * slots and the 16 `ansi` colours. Hand-tuned tokens are for the built-in
 * themes, so a palette takes nothing else. Throws ThemeRefused, which names
 * the missing token, the bad colour or the unknown scheme.
 */
export function parseTheme(raw: unknown): Theme {
  const refuse = (r: Refusal): never => {
    throw new ThemeRefused(r)
  }
  const o = record(raw) ?? refuse({ why: 'not-a-theme' })
  for (const key of Object.keys(o)) if (!['id', 'name', 'light', 'dark'].includes(key)) refuse({ why: 'unknown-scheme', key })
  const { id, name } = o
  if (typeof id !== 'string' || !id) return refuse({ why: 'missing', key: 'id' })
  if (!/^[a-z0-9-]{1,32}$/.test(id)) refuse({ why: 'bad-id', id })
  if (THEMES.some((b) => b.id === id)) refuse({ why: 'built-in', id })
  if (typeof name !== 'string' || !name.trim()) return refuse({ why: 'missing', key: 'name' })
  if ([...name.trim()].length > MAX_THEME_NAME) refuse({ why: 'long-name' })
  const palette = (scheme: Scheme): Palette | undefined => {
    if (o[scheme] === undefined) return undefined
    const p = record(o[scheme]) ?? refuse({ why: 'not-a-palette', key: scheme })
    for (const key of Object.keys(p)) if (!['bg', 'fg', 'accent', ...SLOTS, 'ansi'].includes(key)) refuse({ why: 'unknown-token', key: `${scheme}.${key}` })
    const hex = (key: string, v: unknown): Hex => parseHex(v) ?? refuse({ why: 'bad-colour', key, value: JSON.stringify(v) })
    const colour = (token: 'bg' | 'fg' | 'accent'): Hex => {
      const key = `${scheme}.${token}`
      if (p[token] === undefined) refuse({ why: 'missing', key })
      return hex(key, p[token])
    }
    const out: Palette = { bg: colour('bg'), fg: colour('fg'), accent: colour('accent') }
    for (const slot of SLOTS) if (p[slot] !== undefined) out[slot] = hex(`${scheme}.${slot}`, p[slot])
    if (p.ansi !== undefined) {
      const key = `${scheme}.ansi`
      if (!Array.isArray(p.ansi) || p.ansi.length !== 16) refuse({ why: 'bad-ansi', key })
      out.ansi = (p.ansi as unknown[]).map((v, i) => hex(`${key}.${i}`, v)) as unknown as Ansi
    }
    return out
  }
  const dark = palette('dark')
  const light = palette('light')
  const base = { id, name: name.trim() }
  if (dark) return { ...base, dark, ...(light && { light }) }
  if (light) return { ...base, light }
  return refuse({ why: 'no-palette' })
}

/** The built-in themes, then the imported ones. */
export const themesOf = (imported: readonly Theme[]): readonly Theme[] => [...THEMES, ...imported]

/** The theme with this id, built in or imported, or the default. */
export const themeOf = (id: string, imported: readonly Theme[] = []): Theme => themesOf(imported).find((x) => x.id === id) ?? THEMES[0]!

/** The theme picked for scheme `s`. */
export const pickOf = (a: Pick<Appearance, 'dark_theme' | 'light_theme'>, s: Scheme): string => (s === 'dark' ? a.dark_theme : a.light_theme)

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
 * Percentages of the text colour. `quiet` is mixed over the background (an
 * opaque colour) for a theme that doesn't write its scale out, measured
 * from ttyl Dark and ttyl Light; a light card is white. `alpha` is the
 * text colour's opacity over whatever is under it.
 */
const RATIO = {
  quiet: {
    dark: { card: 3.5, chip: 7.5, hover: 12.3, line: 10.5, body: 87, muted: 56, faint: 31 },
    light: { chip: 0, hover: 5, line: 6, body: 84.5, muted: 62, faint: 26.5 },
  },
  alpha: { 'edge-strong': 16, fill: 8.5, hover: 4.8, running: 80 },
  /** Of the card colour, for the input bar and popovers. */
  glass: 90,
  glassIdle: 84,
  /** Of the accent. */
  accentSoft: 9.2,
  accentRing: 12.7,
  selection: 28,
} as const

/** `muted` text reads on a card at least this well (WCAG AA). */
const MUTED_CONTRAST = 4.5
/** A link takes the accent only when the accent reads on a card this well. */
const LINK_CONTRAST = 3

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
/** How far a mixed card stands from its ground, as the built-in scales do. */
const CARD_CONTRAST = { dark: 1.06, light: 1.12 } as const

/** The palette's quiet scale: its own, or mixed from its background and text. */
export function quietOf(p: Palette, scheme: Scheme): Quiet {
  if (p.quiet) return p.quiet
  const over = (pct: number) => mix(p.fg, pct, p.bg)
  const r = RATIO.quiet[scheme]
  // The card stands apart from the ground as far as the built-in scales do:
  // in dark it takes more of the text colour, and in light, where it is
  // white, a near-white ground takes some instead.
  const apart = (card: Hex, ground: Hex) => contrast(card, ground) >= CARD_CONTRAST[scheme]
  let lift: number = RATIO.quiet.dark.card
  let sink = 0
  if (scheme === 'dark') while (lift < 100 && !apart(over(lift), p.bg)) lift += 0.5
  else while (sink < 100 && !apart(WHITE, over(sink))) sink += 0.5
  const card = scheme === 'dark' ? over(lift) : WHITE
  // Muted starts at its share and takes more of the text colour until it
  // reads on a card.
  let muted: number = r.muted
  while (muted < 100 && contrast(over(muted), card) < MUTED_CONTRAST) muted += 0.5
  return {
    ground: over(sink),
    card,
    chip: over(Math.max(r.chip, sink)),
    hover: over(r.hover),
    line: over(r.line),
    ink: p.fg,
    body: over(r.body),
    muted: over(muted),
    faint: over(r.faint),
  }
}

/** The CSS variables for one theme's palette in one scheme. */
export function tokens(p: Palette, scheme: Scheme, accentOverride: Hex | null = null): Record<`--${Token}`, string> {
  const q = quietOf(p, scheme)
  const accent = accentOverride ?? p.accent
  const made: Record<Token, string> = {
    'window-bg': q.ground,
    solid: q.card,
    glass: alpha(q.card, RATIO.glass),
    'glass-idle': alpha(q.card, RATIO.glassIdle),
    sidebar: q.card,
    card: q.card,
    raised: q.chip,
    hover: q.hover,
    text: q.ink,
    body: q.body,
    'text-dim': q.muted,
    faint: q.faint,
    edge: q.line,
    'edge-strong': alpha(q.ink, RATIO.alpha['edge-strong']),
    fill: alpha(q.ink, RATIO.alpha.fill),
    'fill-soft': alpha(q.ink, RATIO.alpha.hover),
    // A running mate's ring is ink, never the accent.
    ring: alpha(q.ink, RATIO.alpha.running),
    accent,
    'on-accent': !lightAccent(accent) ? WHITE : scheme === 'dark' ? q.ground : NEAR_BLACK,
    'accent-soft': alpha(accent, RATIO.accentSoft),
    'accent-ring': alpha(accent, RATIO.accentRing),
    // A slot the theme leaves out (E6). Selected text keeps its own colour.
    cursor: p.cursor ?? accent,
    'cursor-text': p.cursor_text ?? q.ground,
    caret: p.caret ?? accent,
    selection: p.selection ?? alpha(accent, RATIO.selection),
    'selection-text': p.selection_text ?? 'currentcolor',
    // Links are underlined, so one that can't take the accent stays ink.
    link: accent !== q.ink && contrast(accent, q.card) >= LINK_CONTRAST ? accent : q.ink,
  }
  const out = {} as Record<`--${Token}`, string>
  for (const [k, v] of Object.entries(made)) out[`--${k as Token}`] = v
  return out
}

/** The ANSI names xterm takes, in the order of a palette's 16. */
const ANSI_NAMES = [
  'black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white',
  'brightBlack', 'brightRed', 'brightGreen', 'brightYellow', 'brightBlue', 'brightMagenta', 'brightCyan', 'brightWhite',
] as const

/**
 * What the terminal draws in: the ink on a clear ground, so the panel shows
 * through, the theme's cursor and selection (`tokens`), and its 16 colours,
 * or ttyl's when it sets none or the owner picks ttyl's. Selected text keeps
 * its colour unless the theme sets one. xterm lays a see-through selection
 * over its own ground, which is clear, so the accent is mixed over the card
 * the terminal sits on instead.
 */
export function terminalColours(p: Palette, scheme: Scheme, accentOverride: Hex | null, pick: TerminalColours) {
  const v = tokens(p, scheme, accentOverride)
  const ansi = (pick === 'theme' && p.ansi) || TTYL_ANSI[scheme]
  return {
    background: 'rgba(0, 0, 0, 0)',
    foreground: v['--text'],
    cursor: v['--cursor'],
    cursorAccent: v['--cursor-text'],
    selectionBackground: p.selection ?? mix(accentOverride ?? p.accent, RATIO.selection, quietOf(p, scheme).card),
    ...(p.selection_text && { selectionForeground: p.selection_text }),
    ...(Object.fromEntries(ANSI_NAMES.map((name, i) => [name, ansi[i]!])) as Record<(typeof ANSI_NAMES)[number], Hex>),
  }
}
