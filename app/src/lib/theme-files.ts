// Theme files from elsewhere (Look & feel › Import): a ttyl theme in JSON,
// a Ghostty theme (`background = #282a36` lines) or an iTerm2
// `.itermcolors` plist. A terminal theme becomes a ttyl theme with one
// scheme, dark or light by its background, its blue as the accent.

import { contrast, parseHex, parseTheme, parseThemeFile, THEMES, ThemeRefused, MAX_THEME_NAME, type Hex, type Theme } from './theme.ts'

interface Colours {
  bg: Hex
  fg: Hex
  accent: Hex
}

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
  const accent = ghosttyColour('palette 4', keys.get('palette 4')) ?? ghosttyColour('cursor-color', keys.get('cursor-color')) ?? fg
  return { bg, fg, accent }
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
  return { bg, fg, accent: itermColour(text, 'Ansi 4 Color') ?? itermColour(text, 'Cursor Color') ?? fg }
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
