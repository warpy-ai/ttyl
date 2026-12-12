import { GlobalRegistrator } from '@happy-dom/global-registrator'
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { setAppearance, startAppearance } from '../lib/appearance.ts'
import type { Bridge } from '../lib/bridge.ts'
import { ACCENTS, DEFAULT_APPEARANCE, DENSITIES, INPUTS, SCHEMES, STYLES, ThemeRefused, parseThemeFile, type Appearance, type Theme } from '../lib/theme.ts'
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
  const english = [...SCHEMES, ...STYLES, ...DENSITIES, ...INPUTS].map(optionLabel).concat(ACCENTS.map(accentName))
  setLocaleForTests('pt-BR')
  try {
    const portuguese = [...SCHEMES, ...STYLES, ...DENSITIES, ...INPUTS].map(optionLabel).concat(ACCENTS.map(accentName))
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

  test('the input starts docked, and picking Inline saves it', async () => {
    await open({})
    const seg = (name: string) => [...document.querySelectorAll<HTMLButtonElement>('[role=radiogroup][aria-label="Input"] [role=radio]')].find((b) => b.textContent === name)!
    expect(seg('Docked').getAttribute('aria-checked')).toBe('true')
    await act(async () => void seg('Inline').click())
    expect(saves).toEqual([{ ...DEFAULT_APPEARANCE, input: 'inline' }])
    expect(seg('Inline').getAttribute('aria-checked')).toBe('true')
    expect(document.documentElement.dataset.input).toBe('inline')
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

  test('a tile shows the six colours themes.json gives it', async () => {
    await open({})
    const dots = [...tile('Dark', 'Deep Sea')!.querySelectorAll<HTMLElement>('.look-tile-dots span')].map((d) => d.style.background)
    expect(dots.length).toBe(6)
    expect(dots[1]).toMatch(/#5aa9ff|rgb\(90, 169, 255\)/)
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
