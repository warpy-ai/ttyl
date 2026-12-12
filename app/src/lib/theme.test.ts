import { describe, expect, test } from 'bun:test'
import {
  ACCENTS,
  contrast,
  DEFAULT_APPEARANCE,
  parseAppearance,
  parseHex,
  parseThemeFile,
  schemeOf,
  shown,
  THEMES,
  ThemeRefused,
  themeOf,
  tokens,
  type Hex,
  type Palette,
  type Scheme,
  type Theme,
} from './theme.ts'

const h = (s: string) => s as Hex
const ink: Palette = { bg: h('#000000'), fg: h('#ffffff'), accent: h('#ff0000') }
const paper: Palette = { bg: h('#f0f0f0'), fg: h('#000000'), accent: h('#0000ff') }

describe('tokens', () => {
  test('surfaces are the text colour mixed into the background by the ratio table', () => {
    const v = tokens(ink, 'dark')
    expect(v['--window-bg']).toBe('#000000')
    expect(v['--text']).toBe('#ffffff')
    expect(v['--solid']).toBe('#050505') // pane, 2%
    expect(v['--sidebar']).toBe('#0a0a0a') // 4%
    expect(v['--card']).toBe('#0d0d0d') // 5%
    expect(v['--raised']).toBe('#161616') // 8.5%
    expect(v['--faint']).toBe('#7a7a7a') // 48%
    expect(v['--text-dim']).toBe('#a1a1a1') // 63%
    expect(v['--glass']).toBe('rgba(5, 5, 5, 0.9)')
    expect(v['--edge']).toBe('rgba(255, 255, 255, 0.11)')
    expect(v['--edge-strong']).toBe('rgba(255, 255, 255, 0.2)')
    expect(v['--fill']).toBe('rgba(255, 255, 255, 0.085)')
    expect(v['--fill-soft']).toBe('rgba(255, 255, 255, 0.048)')
  })

  test('in light, cards are white and edges a little stronger', () => {
    const v = tokens(paper, 'light')
    expect(v['--solid']).toBe('#ebebeb')
    expect(v['--card']).toBe('#ffffff')
    expect(v['--edge']).toBe('rgba(0, 0, 0, 0.12)')
    expect(v['--edge-strong']).toBe('rgba(0, 0, 0, 0.22)')
  })

  test('dim text takes more of the text colour until it reads 4.5:1 on the pane', () => {
    // Ember's light scheme: 63% comes out near 3.6:1.
    const pale: Palette = { bg: h('#faf4ee'), fg: h('#3f3027'), accent: h('#c8622f') }
    const v = tokens(pale, 'light')
    const ratio = contrast(v['--text-dim'] as Hex, v['--solid'] as Hex)
    expect(ratio).toBeGreaterThanOrEqual(4.5)
    expect(ratio).toBeLessThan(4.7)
  })

  test('the accent comes from the theme unless the appearance picks one', () => {
    expect(tokens(ink, 'dark')['--accent']).toBe('#ff0000')
    const v = tokens(ink, 'dark', h('#00ff00'))
    expect(v['--accent']).toBe('#00ff00')
    expect(v['--accent-soft']).toBe('rgba(0, 255, 0, 0.092)')
    expect(v['--accent-ring']).toBe('rgba(0, 255, 0, 0.127)')
  })

  test('the label on an accent is white on a dark one, the background or near-black on a light one', () => {
    expect(tokens(ink, 'dark', h('#3d6ef5'))['--on-accent']).toBe('#ffffff')
    expect(tokens(ink, 'dark', h('#f2f2f2'))['--on-accent']).toBe('#000000')
    expect(tokens(paper, 'light', h('#f2c94c'))['--on-accent']).toBe('#111111')
  })

  test('a running ring is ink, whatever the accent', () => {
    expect(tokens(ink, 'dark', h('#3d6ef5'))['--ring']).toBe('rgba(255, 255, 255, 0.8)')
  })

  test('a tuned token wins over the mix, and a tuned pane carries its glass', () => {
    const v = tokens({ ...ink, tuned: { solid: '#202020', 'text-dim': '#999999' } }, 'dark')
    expect(v['--solid']).toBe('#202020')
    expect(v['--glass']).toBe('rgba(32, 32, 32, 0.9)')
    expect(v['--glass-idle']).toBe('rgba(32, 32, 32, 0.84)')
    expect(v['--text-dim']).toBe('#999999')
  })
})

// app/src/styles.css and rare.css on main before the engine: Warm ink must
// paint exactly these.
const WARM_INK = {
  dark: {
    '--window-bg': '#16110f',
    '--solid': '#221a17',
    '--glass': 'rgba(34, 26, 23, 0.9)',
    '--glass-idle': 'rgba(34, 26, 23, 0.84)',
    '--card': '#2a211d',
    '--text': '#efe6df',
    '--text-dim': '#a8988d',
    '--edge': 'rgba(255, 220, 200, 0.09)',
    '--fill': 'rgba(255, 235, 220, 0.08)',
    '--fill-soft': 'rgba(255, 235, 220, 0.06)',
    '--ring': 'rgba(255, 240, 230, 0.8)',
  },
  light: {
    '--window-bg': '#ebe6e1',
    '--solid': '#fcfaf8',
    '--glass': 'rgba(252, 250, 248, 0.9)',
    '--glass-idle': 'rgba(252, 250, 248, 0.84)',
    '--card': '#ffffff',
    '--text': '#1c1714',
    '--text-dim': '#62574f',
    '--edge': 'rgba(40, 20, 10, 0.08)',
    '--fill': 'rgba(40, 20, 10, 0.08)',
    '--fill-soft': 'rgba(40, 20, 10, 0.06)',
    '--ring': 'rgba(28, 23, 20, 0.8)',
  },
}

describe('Warm ink, the default theme', () => {
  const warm = themeOf('default')

  test('has both schemes, so it follows the system', () => {
    expect([!!warm.dark, !!warm.light]).toEqual([true, true])
  })

  for (const scheme of ['dark', 'light'] as const) {
    test(`paints ttyl's look before themes in ${scheme}`, () => {
      const v = tokens(warm[scheme]!, scheme)
      for (const [name, value] of Object.entries(WARM_INK[scheme])) expect([name, v[name as keyof typeof v]]).toEqual([name, value])
    })

    test(`keeps primary buttons ink, labelled in the glass colour, in ${scheme}`, () => {
      const v = tokens(warm[scheme]!, scheme)
      expect(v['--accent']).toBe(WARM_INK[scheme]['--text'])
      expect(v['--on-accent']).toBe(WARM_INK[scheme]['--glass'])
    })
  }

  test('labels a picked accent by its own lightness, not the tuned label', () => {
    expect(tokens(warm.dark!, 'dark', h('#3d6ef5'))['--on-accent']).toBe('#ffffff')
    expect(tokens(warm.light!, 'light', h('#e8963a'))['--on-accent']).toBe('#111111')
  })
})

/** Each scheme a theme declares, with its palette. */
const declared = (t: Theme) => (['dark', 'light'] as const).flatMap((s) => (t[s] ? [[s, t[s]] as [Scheme, Palette]] : []))

/** The CSS variables styles.css reads from the engine. */
const TOKENS = [
  'window-bg', 'solid', 'glass', 'glass-idle', 'sidebar', 'card', 'raised', 'text', 'text-dim', 'faint',
  'edge', 'edge-strong', 'fill', 'fill-soft', 'ring', 'accent', 'on-accent', 'accent-soft', 'accent-ring',
].map((k) => `--${k}`)

const COLOUR = /^#[0-9a-f]{6}$|^rgba\(\d+(\.\d+)?, \d+(\.\d+)?, \d+(\.\d+)?, (0|1|0?\.\d+)\)$/

describe('themes.json', () => {
  test('Warm ink comes first as default, and ids are unique', () => {
    expect(THEMES[0]!.id).toBe('default')
    expect(new Set(THEMES.map((t) => t.id)).size).toBe(THEMES.length)
  })

  test('every theme declares a scheme, with three valid colours in each', () => {
    for (const t of THEMES) {
      expect([t.id, declared(t).length > 0]).toEqual([t.id, true])
      for (const [, p] of declared(t)) {
        expect([t.id, parseHex(p.bg), parseHex(p.fg), parseHex(p.accent)]).toEqual([t.id, p.bg, p.fg, p.accent])
        if (p.tuned?.solid) expect(parseHex(p.tuned.solid)).toBe(p.tuned.solid as Hex)
      }
    }
  })

  test('every scheme a theme declares paints the full token set, each a colour', () => {
    for (const t of THEMES)
      for (const [s, p] of declared(t)) {
        const v = tokens(p, s)
        expect([t.id, s, Object.keys(v).sort()]).toEqual([t.id, s, [...TOKENS].sort()])
        expect([t.id, s, Object.values(v).filter((c) => !COLOUR.test(c))]).toEqual([t.id, s, []])
      }
  })

  test('text reads above 7:1 on the background in every theme and scheme', () => {
    for (const t of THEMES)
      for (const [s, p] of declared(t)) expect([t.id, s, contrast(p.fg, p.bg) > 7]).toEqual([t.id, s, true])
  })

  test('dim text reads 4.5:1 on the pane in every theme and scheme', () => {
    for (const t of THEMES)
      for (const [s, p] of declared(t)) {
        const v = tokens(p, s)
        expect([t.id, s, contrast(v['--text-dim'] as Hex, v['--solid'] as Hex) >= 4.5]).toEqual([t.id, s, true])
      }
  })

  test("a theme's tile dots are six valid colours, the first its accent", () => {
    for (const t of THEMES.filter((t) => t.dots)) {
      expect([t.id, t.dots!.length, t.dots!.every((c) => parseHex(c) === c)]).toEqual([t.id, 6, true])
      expect([t.id, t.dots![0]]).toEqual([t.id, (t.dark ?? t.light)!.accent])
    }
  })

  test('accent swatches are valid colours, and none is red', () => {
    for (const a of ACCENTS) expect(parseHex(a)).toBe(a)
    expect(ACCENTS).not.toContain(h('#f25c5c'))
  })
})

describe('parseAppearance', () => {
  test('nothing stored is the default', () => {
    expect(parseAppearance(undefined)).toEqual(DEFAULT_APPEARANCE)
    expect(parseAppearance('dark')).toEqual(DEFAULT_APPEARANCE)
  })

  test('a valid appearance passes through', () => {
    const a = { theme: 'pine', dark_theme: 'ink', light_theme: 'pine', scheme: 'light', style: 'seamless', density: 'compact', accent: '#3d6ef5', translucent: false, input: 'inline', themes: [] }
    expect(parseAppearance(a)).toEqual(a as never)
  })

  test('the input is docked unless it is inline, so a look saved before the choice keeps the bar', () => {
    const input = (v: unknown) => parseAppearance({ input: v }).input
    expect(['inline', 'docked', undefined, 'floating', 1].map(input)).toEqual(['inline', 'docked', 'docked', 'docked', 'docked'])
  })

  test('a look saved with one theme picks it for both schemes', () => {
    expect(parseAppearance({ theme: 'pine' })).toMatchObject({ theme: 'pine', dark_theme: 'pine', light_theme: 'pine' })
    expect(parseAppearance({ theme: 'pine', light_theme: 'nope' }).light_theme).toBe('pine')
  })

  test('the window is translucent unless switched off, so a look saved before the switch has it on', () => {
    const translucent = (v: unknown) => parseAppearance({ translucent: v }).translucent
    expect([true, false, undefined, 'false', 0].map(translucent)).toEqual([true, false, true, true, true])
  })

  test('what it does not know falls back field by field', () => {
    expect(parseAppearance({ theme: 'sepia', scheme: 'dim', style: 'seamless', accent: 'blue' })).toEqual({
      ...DEFAULT_APPEARANCE,
      style: 'seamless',
    })
  })

  test('the panel style is cards unless it is seamless, the styles before it included', () => {
    const style = (s: unknown) => parseAppearance({ style: s }).style
    expect(['classic', 'glass', 'cards', 'seamless', 'tiles', undefined].map(style)).toEqual(['cards', 'cards', 'cards', 'seamless', 'cards', 'cards'])
  })

  test('accents are normalised to lowercase #rrggbb', () => {
    expect(parseAppearance({ accent: ' #3D6EF5 ' }).accent).toBe(h('#3d6ef5'))
    expect(parseAppearance({ accent: '#fff' }).accent).toBeNull()
  })

  test('an imported theme can be the theme, and a bad imported one is dropped', () => {
    const mine = { id: 'mine', name: 'Mine', dark: { bg: '#101010', fg: '#f0f0f0', accent: '#3d6ef5' } }
    const a = parseAppearance({ theme: 'mine', themes: [mine, { id: 'broken', name: 'Broken', dark: { bg: '#101010' } }] })
    expect(a.themes).toEqual([mine as Theme])
    expect(themeOf(a.theme, a.themes)).toEqual(mine as Theme)
    expect(parseAppearance({ theme: 'broken', themes: a.themes }).theme).toBe('default')
  })

  test('an imported id that comes twice keeps its first theme', () => {
    const first = { id: 'mine', name: 'First', dark: { bg: '#101010', fg: '#f0f0f0', accent: '#3d6ef5' } }
    const second = { id: 'mine', name: 'Second', light: { bg: '#fafafa', fg: '#101010', accent: '#35b27a' } }
    const other = { id: 'other', name: 'Other', dark: { bg: '#202020', fg: '#e0e0e0', accent: '#ec5f8f' } }
    expect(parseAppearance({ themes: [first, second, other] }).themes).toEqual([first, other] as Theme[])
  })
})

describe('parseThemeFile', () => {
  const file = (o: unknown) => JSON.stringify(o)
  const dark = { bg: '#101010', fg: '#F0F0F0', accent: '#3d6ef5' }
  const refusal = (text: string) => {
    try {
      parseThemeFile(text)
    } catch (e) {
      if (e instanceof ThemeRefused) return e.refusal
      throw e
    }
    throw new Error('accepted')
  }

  test('reads an entry of themes.json with one scheme or both', () => {
    expect(parseThemeFile(file({ id: 'night-owl', name: ' Night owl ', dark }))).toEqual({
      id: 'night-owl',
      name: 'Night owl',
      dark: { bg: h('#101010'), fg: h('#f0f0f0'), accent: h('#3d6ef5') },
    })
    const both = parseThemeFile(file({ id: 'both', name: 'Both', dark, light: { bg: '#fafafa', fg: '#111111', accent: '#3d6ef5' } }))
    expect([!!both.dark, !!both.light]).toEqual([true, true])
  })

  test('refuses a file that misses a token, naming it', () => {
    expect(refusal(file({ id: 'x', name: 'X', dark: { bg: '#101010', fg: '#f0f0f0' } }))).toEqual({ why: 'missing', key: 'dark.accent' })
    expect(refusal(file({ name: 'X', dark }))).toEqual({ why: 'missing', key: 'id' })
    expect(refusal(file({ id: 'x', dark }))).toEqual({ why: 'missing', key: 'name' })
    expect(refusal(file({ id: 'x', name: 'X' }))).toEqual({ why: 'no-palette' })
  })

  test('refuses a bad colour, naming where it is', () => {
    expect(refusal(file({ id: 'x', name: 'X', light: { ...dark, bg: 'white' } }))).toEqual({ why: 'bad-colour', key: 'light.bg', value: '"white"' })
    expect(refusal(file({ id: 'x', name: 'X', dark: { ...dark, fg: '#fff' } }))).toEqual({ why: 'bad-colour', key: 'dark.fg', value: '"#fff"' })
  })

  test('refuses an unknown scheme, and tokens a palette does not take', () => {
    expect(refusal(file({ id: 'x', name: 'X', dim: dark }))).toEqual({ why: 'unknown-scheme', key: 'dim' })
    expect(refusal(file({ id: 'x', name: 'X', dark: 'black' }))).toEqual({ why: 'not-a-palette', key: 'dark' })
    expect(refusal(file({ id: 'x', name: 'X', dark: { ...dark, tuned: { solid: '#000000' } } }))).toEqual({ why: 'unknown-token', key: 'dark.tuned' })
  })

  test('refuses what is not a theme, and the id of a built-in one', () => {
    expect(refusal('{ id: "x" }')).toEqual({ why: 'not-json' })
    expect(refusal(file([{ id: 'x', name: 'X', dark }]))).toEqual({ why: 'not-a-theme' })
    expect(refusal(file({ id: 'Night Owl', name: 'X', dark }))).toEqual({ why: 'bad-id', id: 'Night Owl' })
    expect(refusal(file({ id: 'graphite', name: 'X', dark }))).toEqual({ why: 'built-in', id: 'graphite' })
    expect(refusal(file({ id: 'x', name: 'X'.repeat(41), dark }))).toEqual({ why: 'long-name' })
  })
})

test('auto follows the system, light and dark do not', () => {
  expect(schemeOf({ ...DEFAULT_APPEARANCE, scheme: 'auto' }, true)).toBe('dark')
  expect(schemeOf({ ...DEFAULT_APPEARANCE, scheme: 'auto' }, false)).toBe('light')
  expect(schemeOf({ ...DEFAULT_APPEARANCE, scheme: 'light' }, true)).toBe('light')
  expect(schemeOf({ ...DEFAULT_APPEARANCE, scheme: 'dark' }, false)).toBe('dark')
})

test('a theme paints the asked scheme when it has it, and its own when it does not', () => {
  const both: Theme = { id: 'both', name: 'Both', dark: ink, light: paper }
  const dark: Theme = { id: 'dark', name: 'Dark', dark: ink }
  const light: Theme = { id: 'light', name: 'Light', light: paper }
  const pick = (t: Theme, asked: Scheme) => {
    const { scheme, palette } = shown(t, asked)
    return [scheme, palette === ink ? 'ink' : 'paper']
  }
  expect([pick(both, 'dark'), pick(both, 'light')]).toEqual([['dark', 'ink'], ['light', 'paper']])
  expect([pick(dark, 'dark'), pick(dark, 'light')]).toEqual([['dark', 'ink'], ['dark', 'ink']])
  expect([pick(light, 'dark'), pick(light, 'light')]).toEqual([['light', 'paper'], ['light', 'paper']])
})
