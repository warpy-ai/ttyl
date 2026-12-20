import { expect, test } from 'bun:test'
import { ThemeRefused } from './theme.ts'
import { readThemeFile } from './theme-files.ts'

const refusal = (name: string, text: string) => {
  try {
    readThemeFile(name, text)
  } catch (e) {
    return (e as ThemeRefused).refusal
  }
}

test('a Ghostty theme becomes a dark theme named after its file, its blue as the accent', () => {
  const file = ['# Dracula', 'background = 282a36', 'foreground = #f8f8f2', 'palette = 0=#21222c', 'palette = 4=#bd93f9'].join('\n')
  expect<unknown>(readThemeFile('Dracula', file)).toEqual({ id: 'dracula', name: 'Dracula', dark: { bg: '#282a36', fg: '#f8f8f2', accent: '#bd93f9' } })
})

const DRACULA = [
  '#21222c', '#ff5555', '#50fa7b', '#f1fa8c', '#bd93f9', '#ff79c6', '#8be9fd', '#f8f8f2',
  '#6272a4', '#ff6e6e', '#69ff94', '#ffffa5', '#d6acff', '#ff92df', '#a4ffff', '#ffffff',
]

test('a Ghostty theme keeps its cursor, cursor text, selection and all 16 colours', () => {
  const file = [
    'background = #282a36',
    'foreground = #f8f8f2',
    'cursor-color = #f8f8f2',
    'cursor-text = 282a36',
    'selection-background = #44475a',
    'selection-foreground = #FFFFFF',
    ...DRACULA.map((c, i) => `palette = ${i}=${c}`),
  ].join('\n')
  expect<unknown>(readThemeFile('Dracula', file).dark).toEqual({
    bg: '#282a36',
    fg: '#f8f8f2',
    accent: '#bd93f9',
    cursor: '#f8f8f2',
    cursor_text: '#282a36',
    selection: '#44475a',
    selection_text: '#ffffff',
    ansi: DRACULA,
  })
})

test('a Ghostty colour given by name or keyword, and a palette short of 16, are worked out instead', () => {
  const file = ['background = #282a36', 'foreground = #f8f8f2', 'cursor-color = cell-foreground', 'selection-background = #44475a', 'palette = 1=#ff5555', 'palette = 4=blue'].join('\n')
  expect<unknown>(readThemeFile('Half', file).dark).toEqual({ bg: '#282a36', fg: '#f8f8f2', accent: '#f8f8f2', selection: '#44475a' })
})

test('a pale background files the theme under light', () => {
  expect<unknown>(readThemeFile('Paper.conf', 'background = #fafafa\nforeground = #222222\n')).toEqual({
    id: 'paper',
    name: 'Paper',
    light: { bg: '#fafafa', fg: '#222222', accent: '#222222' },
  })
})

test('an iTerm2 plist reads its colour components', () => {
  const colour = (key: string, r: number, g: number, b: number) =>
    `<key>${key}</key><dict><key>Blue Component</key><real>${b}</real><key>Green Component</key><real>${g}</real><key>Red Component</key><real>${r}</real></dict>`
  const plist = `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict>${colour('Ansi 4 Color', 0.4784, 0.6353, 0.9686)}${colour('Background Color', 0.1019, 0.1059, 0.149)}${colour('Foreground Color', 0.6627, 0.6941, 0.8392)}</dict></plist>`
  expect<unknown>(readThemeFile('Tokyo Night Storm.itermcolors', plist)).toEqual({
    id: 'tokyo-night-storm',
    name: 'Tokyo Night Storm',
    dark: { bg: '#1a1b26', fg: '#a9b1d6', accent: '#7aa2f7' },
  })
})

test('an iTerm2 plist keeps its cursor, cursor text, selection, selected text and all 16 colours', () => {
  const real = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
  const colour = (key: string, hex: string) => {
    const [r, g, b] = real(hex)
    return `<key>${key}</key>\n\t<dict>\n\t\t<key>Alpha Component</key>\n\t\t<real>1</real>\n\t\t<key>Blue Component</key>\n\t\t<real>${b}</real>\n\t\t<key>Color Space</key>\n\t\t<string>sRGB</string>\n\t\t<key>Green Component</key>\n\t\t<real>${g}</real>\n\t\t<key>Red Component</key>\n\t\t<real>${r}</real>\n\t</dict>`
  }
  const plist = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    '<dict>',
    ...DRACULA.map((c, i) => colour(`Ansi ${i} Color`, c)),
    colour('Background Color', '#282a36'),
    colour('Cursor Color', '#f8f8f0'),
    colour('Cursor Text Color', '#282a36'),
    colour('Foreground Color', '#f8f8f2'),
    colour('Selected Text Color', '#ffffff'),
    colour('Selection Color', '#44475a'),
    '</dict>',
    '</plist>',
  ].join('\n')
  expect<unknown>(readThemeFile('Dracula.itermcolors', plist)).toEqual({
    id: 'dracula',
    name: 'Dracula',
    dark: {
      bg: '#282a36',
      fg: '#f8f8f2',
      accent: '#bd93f9',
      cursor: '#f8f8f0',
      cursor_text: '#282a36',
      selection: '#44475a',
      selection_text: '#ffffff',
      ansi: DRACULA,
    },
  })
})

test('a terminal theme named like a built-in one gets its own id', () => {
  expect(readThemeFile('Ink', 'background = 000000\nforeground = ffffff').id).toBe('ink-2')
})

test('a JSON file is read as a ttyl theme', () => {
  expect(readThemeFile('mine.json', JSON.stringify({ id: 'mine', name: 'Mine', light: { bg: '#fafafa', fg: '#101010', accent: '#35b27a' } })).name).toBe('Mine')
})

test('a file without the colours says which one it misses', () => {
  expect(refusal('notes.txt', 'just some notes')).toEqual({ why: 'missing', key: 'background' })
  expect(refusal('Half', 'background = #101010')).toEqual({ why: 'missing', key: 'foreground' })
  expect(refusal('Named', 'background = black\nforeground = white')).toEqual({ why: 'bad-colour', key: 'background', value: '"black"' })
})
