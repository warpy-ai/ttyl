import { expect, test } from 'bun:test'
import { ACCENTS, DENSITIES, SCHEMES, STYLES, ThemeRefused, parseThemeFile } from '../lib/theme.ts'
import { setLocaleForTests } from '../lib/i18n/index.ts'
import { accentName, optionLabel, refusalText } from './LookAndFeel.tsx'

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
