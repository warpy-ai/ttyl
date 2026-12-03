import { expect, test } from 'bun:test'
import { THEMES } from '../lib/theme.ts'
import { setLocaleForTests } from '../lib/i18n/index.ts'
import { themeName } from './LookAndFeel.tsx'

test('every theme in themes.json has a name in each language', () => {
  setLocaleForTests('pt-BR')
  try {
    for (const theme of THEMES) expect([theme.id, themeName(theme) !== theme.name]).toEqual([theme.id, true])
  } finally {
    setLocaleForTests('en')
  }
})
