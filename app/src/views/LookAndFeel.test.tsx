import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { setAppearance, startAppearance } from '../lib/appearance.ts'
import type { Bridge } from '../lib/bridge.ts'
import { ACCENTS, DEFAULT_APPEARANCE, DENSITIES, SCHEMES, STYLES, ThemeRefused, TTYL_ANSI, parseThemeFile, themeOf, themesOf, tokens, type Appearance, type Theme } from '../lib/theme.ts'
import { setLocaleForTests } from '../lib/i18n/index.ts'
import { LookAndFeel, accentName, optionLabel, refusalText } from './LookAndFeel.tsx'

test('a refused theme file says what is wrong, naming the token', () => {
  const said = (o: unknown) => {
    try {
      parseThemeFile(JSON.stringify(o))
    } catch (e) {
      return refusalText((e as ThemeRefused).refusal)
    }
  }
  expect(said({ id: 'x', name: 'X', dark: { bg: '#101010', fg: '#f0f0f0' } })).toBe('The theme misses dark.accent.')
  expect(said({ id: 'x', name: 'X', light: { bg: 'white', fg: '#111111', accent: '#3d6ef5' } })).toBe('light.bg is "white", not a #rrggbb colour.')
  expect(said({ id: 'x', name: 'X', dim: {} })).toBe("“dim” isn't a scheme. A theme has light, dark or both.")
  expect(said({ id: 'x', name: 'X'.repeat(41), dark: {} })).toBe('The name is longer than 40 characters.')
})

test('every option and accent swatch has a name in each language', () => {
  const english = [...SCHEMES, ...STYLES, ...DENSITIES].map(optionLabel).concat(ACCENTS.map(accentName))
  setLocaleForTests('pt-BR')
  try {
    const portuguese = [...SCHEMES, ...STYLES, ...DENSITIES].map(optionLabel).concat(ACCENTS.map(accentName))
    expect(portuguese.filter((name, i) => name === english[i])).toEqual([])
  } finally {
    setLocaleForTests('en')
  }
})

// The settings tab in a browser-like page, against a ttyld that takes every
// save and records it.
describe('imported themes in Look & feel', () => {
  const mine = { id: 'mine', name: 'Mine', dark: { bg: '#101010', fg: '#f0f0f0', accent: '#3d6ef5' } } as Theme
  const yours = { id: 'yours', name: 'Yours', light: { bg: '#fafafa', fg: '#101010', accent: '#35b27a' } } as Theme
  const saves: Appearance[] = []
  const ttyld = {
    api: (_method: string, _path: string, body?: unknown) => (saves.push(body as Appearance), Promise.resolve(body)),
  } as unknown as Bridge
  let root: Root

  beforeAll(() => {
    GlobalRegistrator.register()
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    startAppearance()
  })
  afterAll(async () => {
    await setAppearance(ttyld, DEFAULT_APPEARANCE)
    GlobalRegistrator.unregister()
  })
  afterEach(() => act(() => root.unmount()))

  async function open(a: Partial<Appearance>) {
    await setAppearance(ttyld, { ...DEFAULT_APPEARANCE, ...a })
    saves.length = 0
    const host = document.body.appendChild(document.createElement('div'))
    root = createRoot(host)
    act(() => root.render(<LookAndFeel bridge={ttyld} />))
  }

  const removeButton = (name: string) => document.querySelector<HTMLButtonElement>(`button[aria-label="Remove ${name}"]`)!
  const tile = (group: string, name: string) => document.querySelector(`[role=radiogroup][aria-label="${group}"] [role=radio][aria-label="${name}"]`)

  test('there is no Input choice: the input is inline, and a docked look reads as inline (#683)', async () => {
    await open({ input: 'docked' } as never)
    expect(document.querySelector('[role=radiogroup][aria-label="Input"]')).toBeNull()
    expect(document.querySelector('.look-input')).toBeNull()
    expect(document.querySelector('.look-preview-bar')).toBeNull()
    expect(document.querySelector('.look-preview-line')).not.toBeNull()
  })

  test('a theme file joins its group as a tile and is picked', async () => {
    await open({})
    const file = new File(['background = 282a36\nforeground = f8f8f2\npalette = 4=#bd93f9\n'], 'Dracula', { type: '' })
    const input = document.querySelector<HTMLInputElement>('input[type="file"]')!
    Object.defineProperty(input, 'files', { value: [file], configurable: true })
    await act(async () => void input.dispatchEvent(new Event('change', { bubbles: true })))
    const dracula = { id: 'dracula', name: 'Dracula', dark: { bg: '#282a36', fg: '#f8f8f2', accent: '#bd93f9' } } as Theme
    expect(saves).toEqual([{ ...DEFAULT_APPEARANCE, dark_theme: 'dracula', themes: [dracula] }])
    expect(tile('Dark', 'Dracula')?.getAttribute('aria-checked')).toBe('true')
    expect(tile('Light', 'Dracula')).toBeNull()
  })

  test('removing the picked theme drops it and picks the default', async () => {
    await open({ dark_theme: 'mine', themes: [mine, yours] })
    await act(async () => removeButton('Mine').click())
    expect(saves).toEqual([{ ...DEFAULT_APPEARANCE, themes: [yours] }])
    expect(removeButton('Mine')).toBeNull()
  })

  test('removing another imported theme keeps the picked one', async () => {
    await open({ dark_theme: 'mine', themes: [mine, yours] })
    await act(async () => removeButton('Yours').click())
    expect(saves).toEqual([{ ...DEFAULT_APPEARANCE, dark_theme: 'mine', themes: [mine] }])
  })

  test('each grid rings its own pick, and a tile picks for its grid only', async () => {
    await open({ dark_theme: 'graphite', light_theme: 'sky' })
    expect(tile('Dark', 'Graphite')?.getAttribute('aria-checked')).toBe('true')
    expect(tile('Light', 'Sky')?.getAttribute('aria-checked')).toBe('true')
    await act(async () => (tile('Light', 'Mint') as HTMLButtonElement).click())
    expect(saves.at(-1)).toMatchObject({ dark_theme: 'graphite', light_theme: 'mint', theme: 'mint' })
    expect(tile('Dark', 'Graphite')?.getAttribute('aria-checked')).toBe('true')
  })

  test("every tile is a preview painted in its own theme's tokens, and picking one paints the window", async () => {
    await open({ scheme: 'dark', dark_theme: 'graphite', light_theme: 'sky', themes: [mine, yours] })
    for (const s of ['dark', 'light'] as const) {
      const group = s === 'dark' ? 'Dark' : 'Light'
      const shown = themesOf([mine, yours]).filter((theme) => theme[s])
      expect(document.querySelectorAll(`[role=radiogroup][aria-label="${group}"] [role=radio]`).length).toBe(shown.length)
      for (const theme of shown) {
        const preview = tile(group, theme.name)!.querySelector<HTMLElement>('.look-preview')!
        expect([theme.id, preview.classList.contains(`look-${s}`)]).toEqual([theme.id, true])
        const painted = Object.fromEntries(Object.keys(tokens(theme[s]!, s)).map((k) => [k, preview.style.getPropertyValue(k)]))
        expect([theme.id, painted]).toEqual([theme.id, tokens(theme[s]!, s)])
        expect(preview.querySelector('.look-preview-line')).not.toBeNull()
      }
    }
    await act(async () => (tile('Dark', 'Deep Sea') as HTMLButtonElement).click())
    expect(saves.at(-1)).toMatchObject({ dark_theme: 'deep-sea', accent: null })
    expect(tile('Dark', 'Deep Sea')?.getAttribute('aria-checked')).toBe('true')
    const deepSea = tokens(themeOf('deep-sea').dark!, 'dark')
    expect(document.documentElement.style.getPropertyValue('--window-bg')).toBe(deepSea['--window-bg'])
  })

  const slotRows = () =>
    Object.fromEntries([...document.querySelectorAll('.look-slots .set-row')].map((r) => [r.querySelector('b')!.textContent, r.querySelector('.look-slot')!.textContent]))
  const radio = (group: string, name: string) =>
    [...document.querySelectorAll<HTMLButtonElement>(`[role=radiogroup][aria-label="${group}"] [role=radio]`)].find((b) => b.textContent === name)!

  test("Cursor & selection shows a theme's own colours, and where the rest come from", async () => {
    const tuned = { id: 'tuned', name: 'Tuned', dark: { bg: '#101010', fg: '#f0f0f0', accent: '#3d6ef5', caret: '#ffd166' } } as Theme
    await open({ scheme: 'dark', dark_theme: 'tuned', light_theme: 'sky', themes: [tuned] })
    expect(slotRows()).toEqual({
      Cursor: 'from accent',
      'Cursor text': 'from ground',
      'Streaming caret': '#FFD166',
      Selection: 'from accent 28%',
      'Selected text': 'unchanged',
    })
    await act(async () => radio('Cursor & selection', 'Light').click())
    expect(slotRows()['Streaming caret']).toBe('from accent')
    expect(saves).toEqual([])
  })

  test("Terminal colours shows the theme's 16, and ttyl default is kept and shows ttyl's", async () => {
    await open({ scheme: 'dark', dark_theme: 'deep-sea' })
    const swatches = () => [...document.querySelectorAll('.look-ansi')].map((x) => x.getAttribute('title'))
    expect(swatches()).toEqual([...themeOf('deep-sea').dark!.ansi!])
    await act(async () => radio('Terminal colours', 'ttyl default').click())
    expect(saves.at(-1)).toMatchObject({ terminal_colours: 'ttyl' })
    expect(swatches()).toEqual([...TTYL_ANSI.dark])
  })

  test('a file over 64 KB is refused without being read', async () => {
    await open({})
    let read = false
    const file = new File(['x'.repeat(64 * 1024 + 1)], 'huge.json', { type: 'application/json' })
    file.text = () => ((read = true), Promise.resolve('{}'))
    const input = document.querySelector<HTMLInputElement>('input[type="file"]')!
    Object.defineProperty(input, 'files', { value: [file], configurable: true })
    await act(async () => void input.dispatchEvent(new Event('change', { bubbles: true })))
    expect(document.body.textContent).toContain('The file is over 64 KB. A theme file is a few lines of JSON.')
    expect(read).toBe(false)
    expect(saves).toEqual([])
  })
})
