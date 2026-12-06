import { describe, expect, test } from 'bun:test'
import {
  ACCENTS,
  contrast,
  DEFAULT_APPEARANCE,
  parseAppearance,
  parseHex,
  schemeOf,
  THEMES,
  themeOf,
  tokens,
  type Hex,
  type Palette,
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
  for (const scheme of ['dark', 'light'] as const) {
    test(`paints ttyl's look before themes in ${scheme}`, () => {
      const v = tokens(themeOf('default')[scheme], scheme)
      for (const [name, value] of Object.entries(WARM_INK[scheme])) expect([name, v[name as keyof typeof v]]).toEqual([name, value])
    })

    test(`keeps primary buttons ink, labelled in the glass colour, in ${scheme}`, () => {
      const v = tokens(themeOf('default')[scheme], scheme)
      expect(v['--accent']).toBe(WARM_INK[scheme]['--text'])
      expect(v['--on-accent']).toBe(WARM_INK[scheme]['--glass'])
    })
  }

  test('labels a picked accent by its own lightness, not the tuned label', () => {
    expect(tokens(themeOf('default').dark, 'dark', h('#3d6ef5'))['--on-accent']).toBe('#ffffff')
    expect(tokens(themeOf('default').light, 'light', h('#e8963a'))['--on-accent']).toBe('#111111')
  })
})

describe('themes.json', () => {
  test('Warm ink comes first as default, and ids are unique', () => {
    expect(THEMES[0]!.id).toBe('default')
    expect(new Set(THEMES.map((t) => t.id)).size).toBe(THEMES.length)
  })

  test('every theme has three valid colours per scheme', () => {
    for (const t of THEMES)
      for (const p of [t.light, t.dark]) {
        expect([t.id, parseHex(p.bg), parseHex(p.fg), parseHex(p.accent)]).toEqual([t.id, p.bg, p.fg, p.accent])
        if (p.tuned?.solid) expect(parseHex(p.tuned.solid)).toBe(p.tuned.solid as Hex)
      }
  })

  test('dim text reads 4.5:1 on the pane in every theme and scheme', () => {
    for (const t of THEMES)
      for (const scheme of ['dark', 'light'] as const) {
        const v = tokens(t[scheme], scheme)
        expect([t.id, scheme, contrast(v['--text-dim'] as Hex, v['--solid'] as Hex) >= 4.5]).toEqual([t.id, scheme, true])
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
    const a = { theme: 'moss', scheme: 'light', style: 'seamless', density: 'compact', accent: '#3d6ef5', translucent: false }
    expect(parseAppearance(a)).toEqual(a as never)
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
})

test('auto follows the system, light and dark do not', () => {
  expect(schemeOf({ ...DEFAULT_APPEARANCE, scheme: 'auto' }, true)).toBe('dark')
  expect(schemeOf({ ...DEFAULT_APPEARANCE, scheme: 'auto' }, false)).toBe('light')
  expect(schemeOf({ ...DEFAULT_APPEARANCE, scheme: 'light' }, true)).toBe('light')
  expect(schemeOf({ ...DEFAULT_APPEARANCE, scheme: 'dark' }, false)).toBe('dark')
})
