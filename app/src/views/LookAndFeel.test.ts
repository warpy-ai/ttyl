import { expect, test } from 'bun:test'
import { ACCENTS, DENSITIES, SCHEMES, STYLES } from '../lib/theme.ts'
import { setLocaleForTests } from '../lib/i18n/index.ts'
import { accentName, optionLabel } from './LookAndFeel.tsx'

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
