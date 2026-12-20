// Theme files from elsewhere (Look & feel › Import): a ttyl theme in JSON,
// a Ghostty theme (`background = #282a36` lines) or an iTerm2
// `.itermcolors` plist. A terminal theme becomes a ttyl theme with one
// scheme, dark or light by its background, its blue as the accent. It
// keeps its cursor, cursor text, selection and selected text, and its 16
// colours when it sets all of them; what it leaves out is worked out
// (`tokens`).

import { contrast, parseHex, parseTheme, parseThemeFile, THEMES, ThemeRefused, MAX_THEME_NAME, type Hex, type Palette, type Theme } from './theme.ts'

type Colours = Omit<Palette, 'quiet' | 'caret'>

const SIXTEEN = Array.from({ length: 16 }, (_, i) => i)

/** All 16, or none: a theme with only some keeps ttyl's 16. */
const sixteen = (palette: (Hex | undefined)[]): Palette['ansi'] => (palette.every(Boolean) ? (palette as unknown as Palette['ansi']) : undefined)

const missing = (key: string): never => {
  throw new ThemeRefused({ why: 'missing', key })
}

/** A Ghostty colour is `#rrggbb` or bare `rrggbb`. */
function ghosttyColour(key: string, v: string | undefined): Hex | undefined {
  if (v === undefined) return undefined
  const hex = parseHex(v.startsWith('#') ? v : `#${v}`)
  if (!hex) throw new ThemeRefused({ why: 'bad-colour', key, value: JSON.stringify(v) })
  return hex
}

function ghostty(text: string): Colours {
  const keys = new Map<string, string>()
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\s*([\w-]+)\s*=\s*(.*?)\s*$/)
    if (!m) continue
    const [, key, value] = m as unknown as [string, string, string]
    const slot = key === 'palette' ? value.match(/^(\d+)\s*=\s*(\S+)$/) : null
    if (slot) keys.set(`palette ${slot[1]}`, slot[2]!)
    else keys.set(key, value)
  }
  const bg = ghosttyColour('background', keys.get('background')) ?? missing('background')
  const fg = ghosttyColour('foreground', keys.get('foreground')) ?? missing('foreground')
  // Past the background and text, a colour Ghostty takes by name or keyword
  // (`cell-foreground`) is worked out instead, so the file still imports.
  const slot = (key: string) => {
    const v = keys.get(key)
    return v === undefined ? undefined : (parseHex(v.startsWith('#') ? v : `#${v}`) ?? undefined)
  }
  const palette = SIXTEEN.map((i) => slot(`palette ${i}`))
  const cursor = slot('cursor-color')
  return {
    bg,
    fg,
    accent: palette[4] ?? cursor ?? fg,
    cursor,
    cursor_text: slot('cursor-text'),
    selection: slot('selection-background'),
    selection_text: slot('selection-foreground'),
    ansi: sixteen(palette),
  }
}

/** One `<key>Name</key><dict>…components…</dict>` colour of an iTerm2 plist. */
function itermColour(text: string, name: string): Hex | undefined {
  const dict = text.match(new RegExp(`<key>${name}</key>\\s*<dict>([\\s\\S]*?)</dict>`))?.[1]
  if (!dict) return undefined
  const part = (c: string) => {
    const v = Number(dict.match(new RegExp(`<key>${c} Component</key>\\s*<real>([^<]+)</real>`))?.[1])
    if (!Number.isFinite(v)) throw new ThemeRefused({ why: 'missing', key: `${name} › ${c} Component` })
    return Math.round(Math.min(1, Math.max(0, v)) * 255)
  }
  return `#${[part('Red'), part('Green'), part('Blue')].map((n) => n.toString(16).padStart(2, '0')).join('')}` as Hex
}

function iterm(text: string): Colours {
  const bg = itermColour(text, 'Background Color') ?? missing('Background Color')
  const fg = itermColour(text, 'Foreground Color') ?? missing('Foreground Color')
  const palette = SIXTEEN.map((i) => itermColour(text, `Ansi ${i} Color`))
  const cursor = itermColour(text, 'Cursor Color')
  return {
    bg,
    fg,
    accent: palette[4] ?? cursor ?? fg,
    cursor,
    cursor_text: itermColour(text, 'Cursor Text Color'),
    selection: itermColour(text, 'Selection Color'),
    selection_text: itermColour(text, 'Selected Text Color'),
    ansi: sixteen(palette),
  }
}

/** `Tokyo Night Storm.itermcolors` → `tokyo-night-storm`, kept clear of the built-in ids. */
function idOf(name: string): string {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30) || 'theme'
  return THEMES.some((b) => b.id === slug) ? `${slug}-2` : slug
}

const WHITE = '#ffffff' as Hex
const BLACK = '#000000' as Hex

/** Reads a theme file by its contents; `fileName` names a terminal theme. Throws ThemeRefused. */
export function readThemeFile(fileName: string, text: string): Theme {
  const body = text.trimStart()
  if (body.startsWith('{')) return parseThemeFile(text)
  const c = /<plist[\s>]/.test(body) ? iterm(body) : ghostty(body)
  const name = [...fileName.replace(/\.(itermcolors|conf|ghostty|theme|txt)$/i, '').trim()].slice(0, MAX_THEME_NAME).join('') || 'Imported'
  const scheme = contrast(c.bg, BLACK) < contrast(c.bg, WHITE) ? 'dark' : 'light'
  return parseTheme({ id: idOf(name), name, [scheme]: c })
}
