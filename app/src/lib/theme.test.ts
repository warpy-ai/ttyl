import { describe, expect, test } from 'bun:test'
import {
  ACCENTS,
  contrast,
  DEFAULT_APPEARANCE,
  parseAppearance,
  parseHex,
  parseThemeFile,
  QUIET_STEPS,
  quietOf,
  schemeOf,
  shown,
  terminalColours,
  THEMES,
  TTYL_ANSI,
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

describe('the quiet scale', () => {
  test('a theme without its own is mixed from its background and text', () => {
    expect(quietOf(ink, 'dark')).toEqual({
      ground: h('#000000'),
      card: h('#0a0a0a'), // 4%: at 3.5% it sits on the black ground
      chip: h('#131313'), // 7.5%
      hover: h('#1f1f1f'), // 12.3%
      line: h('#1b1b1b'), // 10.5%
      ink: h('#ffffff'),
      body: h('#dedede'), // 87%
      muted: h('#8f8f8f'), // 56%
      faint: h('#4f4f4f'), // 31%
    })
  })

  test('in light, the card is white and a chip sits at the ground', () => {
    const q = quietOf(paper, 'light')
    expect([q.card, q.chip]).toEqual([h('#ffffff'), paper.bg])
  })

  test('muted takes more of the text colour until it reads 4.5:1 on a card', () => {
    // Ember's light scheme: 62% comes out under 4.5:1.
    const pale: Palette = { bg: h('#faf4ee'), fg: h('#3f3027'), accent: h('#c8622f') }
    const q = quietOf(pale, 'light')
    expect(contrast(q.muted, q.card)).toBeGreaterThanOrEqual(4.5)
    expect(contrast(q.muted, q.card)).toBeLessThan(4.7)
  })

  test("a theme's own scale wins over the mix", () => {
    expect(quietOf(themeOf('ttyl-dark').dark!, 'dark')).toEqual(themeOf('ttyl-dark').dark!.quiet!)
  })
})

describe('tokens', () => {
  // QuietPalette, the approved quiet dark.
  test('ttyl Dark paints the quiet palette', () => {
    const v = tokens(themeOf('ttyl-dark').dark!, 'dark')
    expect({
      ground: v['--window-bg'],
      card: v['--solid'],
      chip: v['--raised'],
      hover: v['--hover'],
      line: v['--edge'],
      ink: v['--text'],
      body: v['--body'],
      muted: v['--text-dim'],
      faint: v['--faint'],
      accent: v['--accent'],
    }).toEqual({
      ground: '#0e0e10',
      card: '#161618',
      chip: '#1f1f22',
      hover: '#2a2a2e',
      line: '#26262a',
      ink: '#f2f2f4',
      body: '#d4d4d8',
      muted: '#8e8e94',
      faint: '#55555b',
      accent: '#6cb4ff',
    })
  })

  test('cards, the sidebar and the glass are the one flat card colour', () => {
    const v = tokens(ink, 'dark')
    expect([v['--card'], v['--sidebar'], v['--solid']]).toEqual(['#0a0a0a', '#0a0a0a', '#0a0a0a'])
    expect(v['--glass']).toBe('rgba(10, 10, 10, 0.9)')
    expect(v['--glass-idle']).toBe('rgba(10, 10, 10, 0.84)')
  })

  test('overlays are the ink at an opacity', () => {
    const v = tokens(ink, 'dark')
    expect(v['--edge-strong']).toBe('rgba(255, 255, 255, 0.16)')
    expect(v['--fill']).toBe('rgba(255, 255, 255, 0.085)')
    expect(v['--fill-soft']).toBe('rgba(255, 255, 255, 0.048)')
  })

  test('the accent comes from the theme unless the appearance picks one', () => {
    expect(tokens(ink, 'dark')['--accent']).toBe('#ff0000')
    const v = tokens(ink, 'dark', h('#00ff00'))
    expect(v['--accent']).toBe('#00ff00')
    expect(v['--accent-soft']).toBe('rgba(0, 255, 0, 0.092)')
    expect(v['--accent-ring']).toBe('rgba(0, 255, 0, 0.127)')
  })

  test('the label on an accent is white on a dark one, the ground or near-black on a light one', () => {
    expect(tokens(ink, 'dark', h('#3d6ef5'))['--on-accent']).toBe('#ffffff')
    expect(tokens(ink, 'dark', h('#f2f2f2'))['--on-accent']).toBe('#000000')
    expect(tokens(paper, 'light', h('#f2c94c'))['--on-accent']).toBe('#111111')
    expect(tokens(themeOf('ttyl-dark').dark!, 'dark', h('#f2f2f2'))['--on-accent']).toBe('#0e0e10')
  })

  test('a running ring is ink, whatever the accent', () => {
    expect(tokens(ink, 'dark', h('#3d6ef5'))['--ring']).toBe('rgba(255, 255, 255, 0.8)')
  })

  test('a link is the accent when it reads apart from the text, otherwise the text', () => {
    expect(tokens(ink, 'dark', h('#6cb4ff'))['--link']).toBe('#6cb4ff')
    expect(tokens(paper, 'light')['--link']).toBe('#0000ff')
    // The accent is the text colour, or too faint on a card to read.
    expect(tokens(ink, 'dark', h('#ffffff'))['--link']).toBe('#ffffff')
    expect(tokens(ink, 'dark', h('#202020'))['--link']).toBe('#ffffff')
    expect(tokens(paper, 'light', h('#f2c94c'))['--link']).toBe('#000000')
  })
})

describe('the cursor, caret and selection slots (E6)', () => {
  const slots = (v: Record<string, string>) => ({
    cursor: v['--cursor'],
    cursorText: v['--cursor-text'],
    caret: v['--caret'],
    selection: v['--selection'],
    selectionText: v['--selection-text'],
  })

  test('left out, each is worked out from the accent and the ground, and selected text keeps its colour', () => {
    expect(slots(tokens(ink, 'dark'))).toEqual({
      cursor: '#ff0000',
      cursorText: '#000000',
      caret: '#ff0000',
      selection: 'rgba(255, 0, 0, 0.28)',
      selectionText: 'currentcolor',
    })
    expect(tokens(themeOf('ttyl-dark').dark!, 'dark')['--cursor-text']).toBe('#0e0e10')
  })

  test('left out, they follow an accent the owner picked', () => {
    expect(slots(tokens(paper, 'light', h('#00ff00')))).toMatchObject({ cursor: '#00ff00', caret: '#00ff00', selection: 'rgba(0, 255, 0, 0.28)' })
  })

  test("a theme's own slots win, over a picked accent too", () => {
    const set: Palette = { ...ink, cursor: h('#ffd166'), cursor_text: h('#101010'), caret: h('#35b27a'), selection: h('#264f78'), selection_text: h('#ffffff') }
    expect(slots(tokens(set, 'dark', h('#00ff00')))).toEqual({
      cursor: '#ffd166',
      cursorText: '#101010',
      caret: '#35b27a',
      selection: '#264f78',
      selectionText: '#ffffff',
    })
  })
})

describe('Warm ink, the default theme', () => {
  const warm = themeOf('default')

  test('has both schemes, so it follows the system', () => {
    expect([!!warm.dark, !!warm.light]).toEqual([true, true])
  })

  test('paints quiet greys that lean warm, not its old brown surfaces', () => {
    const v = tokens(warm.dark!, 'dark')
    expect([v['--window-bg'], v['--solid'], v['--text']]).toEqual(['#100e0d', '#181514', '#f4f2f2'])
    const l = tokens(warm.light!, 'light')
    expect([l['--window-bg'], l['--solid'], l['--text']]).toEqual(['#f2f0ed', '#fefdfd', '#171614'])
  })

  test('labels a picked accent by its own lightness', () => {
    expect(tokens(warm.dark!, 'dark', h('#3d6ef5'))['--on-accent']).toBe('#ffffff')
    expect(tokens(warm.light!, 'light', h('#e8963a'))['--on-accent']).toBe('#111111')
  })
})

describe('the terminal (E6)', () => {
  const sixteen = (c: ReturnType<typeof terminalColours>) => [
    c.black, c.red, c.green, c.yellow, c.blue, c.magenta, c.cyan, c.white,
    c.brightBlack, c.brightRed, c.brightGreen, c.brightYellow, c.brightBlue, c.brightMagenta, c.brightCyan, c.brightWhite,
  ]
  const sea = themeOf('deep-sea').dark!
  const mix28 = (c: string, over: string) => {
    const n = (x: string) => [1, 3, 5].map((i) => parseInt(x.slice(i, i + 2), 16))
    const [a, b] = [n(c), n(over)]
    return `#${a.map((v, i) => Math.round(b[i]! + (v - b[i]!) * 0.28).toString(16).padStart(2, '0')).join('')}`
  }

  test("a dark theme without its own 16 gets ttyl's dark set, not xterm's", () => {
    const c = terminalColours(ink, 'dark', null, 'theme')
    expect(sixteen(c)).toEqual([...TTYL_ANSI.dark])
    expect(c.red).not.toBe('#cd3131')
    expect(sixteen(terminalColours(paper, 'light', null, 'theme'))).toEqual([...TTYL_ANSI.light])
  })

  test("a theme's own 16 paint the terminal, unless the owner picks ttyl's", () => {
    expect(sixteen(terminalColours(sea, 'dark', null, 'theme'))).toEqual([...sea.ansi!])
    expect(terminalColours(sea, 'dark', null, 'theme').red).toBe(h('#ff6b6f'))
    expect(sixteen(terminalColours(sea, 'dark', null, 'ttyl'))).toEqual([...TTYL_ANSI.dark])
  })

  test('the cursor and selection follow the accent, and selected text keeps its colour', () => {
    const c = terminalColours(ink, 'dark', null, 'theme')
    // The accent at 28% over the card, solid: xterm would lay a see-through one over black.
    expect([c.foreground, c.cursor, c.cursorAccent, c.selectionBackground]).toEqual(['#ffffff', '#ff0000', '#000000', mix28('#ff0000', quietOf(ink, 'dark').card)])
    expect('selectionForeground' in c).toBe(false)
    expect(terminalColours(ink, 'dark', h('#00ff00'), 'theme').cursor).toBe('#00ff00')
  })

  test("a theme's own cursor and selection reach the terminal", () => {
    const set: Palette = { ...ink, cursor: h('#ffd166'), cursor_text: h('#101010'), selection: h('#264f78'), selection_text: h('#ffffff') }
    const c = terminalColours(set, 'dark', null, 'theme')
    expect([c.cursor, c.cursorAccent, c.selectionBackground, c.selectionForeground]).toEqual(['#ffd166', '#101010', '#264f78', '#ffffff'])
  })

  test("ttyl's sets are 16 colours each, readable on their own scheme's card", () => {
    for (const s of ['dark', 'light'] as const) {
      const card = quietOf(themeOf(s === 'dark' ? 'ttyl-dark' : 'ttyl-light')[s]!, s).card
      expect(TTYL_ANSI[s].length).toBe(16)
      // Red, green, yellow, blue, magenta and cyan, normal and bright.
      for (const i of [1, 2, 3, 4, 5, 6, 9, 10, 11, 12, 13, 14]) expect([s, i, contrast(TTYL_ANSI[s][i]!, card) >= 3]).toEqual([s, i, true])
    }
  })

  test('an old look keeps the theme\'s own 16, and a bad pick reads as the theme\'s', () => {
    expect(parseAppearance({ theme: 'default' }).terminal_colours).toBe('theme')
    expect(parseAppearance({ terminal_colours: 'ttyl' }).terminal_colours).toBe('ttyl')
    expect(parseAppearance({ terminal_colours: 'neon' }).terminal_colours).toBe('theme')
  })
})

/** Each scheme a theme declares, with its palette. */
const declared = (t: Theme) => (['dark', 'light'] as const).flatMap((s) => (t[s] ? [[s, t[s]] as [Scheme, Palette]] : []))

/** The CSS variables styles.css reads from the engine. */
const TOKENS = [
  'window-bg', 'solid', 'glass', 'glass-idle', 'sidebar', 'card', 'raised', 'hover', 'text', 'body', 'text-dim', 'faint',
  'edge', 'edge-strong', 'fill', 'fill-soft', 'ring', 'accent', 'on-accent', 'accent-soft', 'accent-ring',
  'cursor', 'cursor-text', 'caret', 'selection', 'selection-text', 'link',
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
      }
    }
  })

  test('every scheme a theme declares paints the full token set, each a colour', () => {
    for (const t of THEMES)
      for (const [s, p] of declared(t)) {
        const v = tokens(p, s)
        expect([t.id, s, Object.keys(v).sort()]).toEqual([t.id, s, [...TOKENS].sort()])
        // Selected text keeps its colour unless the theme sets one.
        expect([t.id, s, Object.values(v).filter((c) => !COLOUR.test(c) && c !== 'currentcolor')]).toEqual([t.id, s, []])
      }
  })

  test('text reads above 7:1 on the background in every theme and scheme', () => {
    for (const t of THEMES)
      for (const [s, p] of declared(t)) expect([t.id, s, contrast(p.fg, p.bg) > 7]).toEqual([t.id, s, true])
  })

  test('every built-in scheme writes its quiet scale out, nine valid colours', () => {
    for (const t of THEMES)
      for (const [s, p] of declared(t)) {
        const q = p.quiet ?? {}
        expect([t.id, s, Object.keys(q)]).toEqual([t.id, s, [...QUIET_STEPS]])
        expect([t.id, s, Object.values(q).filter((c) => parseHex(c) !== c)]).toEqual([t.id, s, []])
      }
  })

  test('body, muted and the accent read 4.5:1 on a card in every theme and scheme', () => {
    for (const t of THEMES)
      for (const [s, p] of declared(t)) {
        const q = quietOf(p, s)
        const reads = [q.body, q.muted, p.accent].map((c) => contrast(c, q.card) >= 4.5)
        expect([t.id, s, reads]).toEqual([t.id, s, [true, true, true]])
      }
  })

  test('every card stands apart from its ground, lighter in dark and whiter in light', () => {
    for (const t of THEMES)
      for (const [s, p] of declared(t)) {
        const q = quietOf(p, s)
        expect([t.id, s, contrast(q.card, q.ground) > 1.05]).toEqual([t.id, s, true])
      }
  })

  test('a mixed card stands apart too, on a near-white imported ground', () => {
    const grounds = ['#ffffff', '#fefefe', '#fbfbfb', '#f7f7f2'].map((bg) => ({ bg: h(bg), fg: h('#1a1a1a'), accent: h('#0057d9') }))
    const mixed = THEMES.flatMap((t) => declared(t).map(([s, { quiet: _, ...p }]) => [s, p] as [Scheme, Palette]))
    for (const [s, p] of [...grounds.map((p) => ['light', p] as [Scheme, Palette]), ...mixed]) {
      const q = quietOf(p, s)
      expect([p.bg, s, contrast(q.card, q.ground) > 1.05]).toEqual([p.bg, s, true])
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
    const a = { theme: 'pine', dark_theme: 'ink', light_theme: 'pine', scheme: 'light', style: 'seamless', density: 'compact', accent: '#3d6ef5', translucent: false, input: 'inline', terminal_colours: 'ttyl', themes: [] }
    expect(parseAppearance(a)).toEqual(a as never)
  })

  test('the input is always inline: a look saved docked, or with junk, reads as inline (#683)', () => {
    const input = (v: unknown) => parseAppearance({ input: v }).input
    expect(['inline', 'docked', undefined, 'floating', 1].map(input)).toEqual(['inline', 'inline', 'inline', 'inline', 'inline'])
    expect(DEFAULT_APPEARANCE.input).toBe('inline')
  })

  test('a look saved with one theme picks it for both schemes', () => {
    expect(parseAppearance({ theme: 'pine' })).toMatchObject({ theme: 'pine', dark_theme: 'pine', light_theme: 'pine' })
    expect(parseAppearance({ theme: 'pine', light_theme: 'nope' }).light_theme).toBe('pine')
  })

  test('the window is flat unless the owner turns translucency on', () => {
    const translucent = (v: unknown) => parseAppearance({ translucent: v }).translucent
    expect([true, false, undefined, 'false', 0].map(translucent)).toEqual([true, false, false, false, false])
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

  test('reads the slots and the 16 terminal colours a scheme may set, lowercased', () => {
    const ansi = Array.from({ length: 16 }, (_, i) => `#${i.toString(16).repeat(6).toUpperCase()}`)
    const t = parseThemeFile(file({ id: 'my-sea', name: 'My sea', dark: { ...dark, cursor: '#FFD166', selection_text: '#000000', ansi } }))
    expect(t.dark).toEqual({
      bg: h('#101010'),
      fg: h('#f0f0f0'),
      accent: h('#3d6ef5'),
      cursor: h('#ffd166'),
      selection_text: h('#000000'),
      ansi: ansi.map((c) => c.toLowerCase()) as never,
    })
    expect(parseAppearance({ themes: [t] }).themes).toEqual([t])
  })

  test('refuses a bad slot colour, and terminal colours that are not 16 #rrggbb', () => {
    expect(refusal(file({ id: 'x', name: 'X', dark: { ...dark, caret: 'gold' } }))).toEqual({ why: 'bad-colour', key: 'dark.caret', value: '"gold"' })
    expect(refusal(file({ id: 'x', name: 'X', dark: { ...dark, ansi: ['#000000'] } }))).toEqual({ why: 'bad-ansi', key: 'dark.ansi' })
    expect(refusal(file({ id: 'x', name: 'X', dark: { ...dark, ansi: '#000000' } }))).toEqual({ why: 'bad-ansi', key: 'dark.ansi' })
    const ansi = Array.from({ length: 16 }, (_, i) => (i === 9 ? 'red' : '#000000'))
    expect(refusal(file({ id: 'x', name: 'X', dark: { ...dark, ansi } }))).toEqual({ why: 'bad-colour', key: 'dark.ansi.9', value: '"red"' })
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

// A label on an amber (--ask) fill reads in both schemes: it takes --on-ask,
// which reads 4.5:1 on light's dark amber and dark's bright one.
test('every label on an --ask fill uses --on-ask, and it reads', async () => {
  const css = (
    await Promise.all(['../styles.css', '../settings.css'].map((f) => Bun.file(new URL(f, import.meta.url)).text()))
  ).join('\n')
  const labels = [...css.matchAll(/[^{}]*\{[^}]*background: var\(--ask\);[^}]*\}/g)]
    .map((m) => [m[0].split('{')[0]!.trim(), /(?:^|[;{\s])color: ([^;]+);/.exec(m[0])?.[1]])
    .filter(([, c]) => c !== undefined)
  expect(labels.length).toBeGreaterThan(0)
  expect(labels.filter(([, c]) => c !== 'var(--on-ask)')).toEqual([])
  for (const scheme of [':root {', ':root.dark {']) {
    const block = css.slice(css.indexOf(scheme)).split('}')[0]!
    const v = (k: string) => /#[0-9a-f]{6}/.exec(block.split(`--${k}:`)[1]!)![0] as Hex
    expect([scheme, contrast(v('on-ask'), v('ask')) >= 4.5]).toEqual([scheme, true])
  }
})
