// Every font size in the app's stylesheets sits on the Quiet type scale
// (canvas frame E5). Inter and mono have their own steps; glyphs, close
// marks, letter tiles, badges and big numbers are not text and are listed.

import { expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'

const SANS = [11, 12, 13, 14, 15, 17, 24]
const MONO = [10, 11, 12.5]
/** Count badges and dots under 11px: digits, never a sentence. */
const BADGE = [7, 7.5, 8]
/** Not text: drawn glyphs, × and arrows, letter tiles, emoji badges and display numbers. */
const GLYPHS = [
  '.look-sample .aa', '.app-tile.big', '.ob-howto .arrow', '.router-peek-close', '.crew-x', '.image-tile .glyph',
  '.md blockquote::before', '.crew-score-big .mono', '.tile-badge.emoji',
]

function sheets(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    if (e.name.startsWith('._')) return []
    const p = join(dir, e.name)
    return e.isDirectory() ? sheets(p) : e.name.endsWith('.css') ? [p] : []
  })
}

const isMono = (sel: string, body: string) =>
  /var\(--mono\)|monospace/.test(body) || /(^|[\s.,>(])(mono|kbd|code|pre)\b|-key\b/.test(sel)

test('every font size is a step of the scale', () => {
  const off: string[] = []
  for (const file of sheets(import.meta.dir)) {
    const css = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    for (const [, rawSel, body] of css.matchAll(/([^{}]*)\{([^{}]*)\}/g)) {
      const sel = rawSel!.trim()
      if (GLYPHS.some((g) => sel.includes(g))) continue
      const mono = isMono(sel, body!)
      const sizes = [
        ...body!.matchAll(/font-size:\s*([0-9.]+)px/g),
        ...body!.matchAll(/font:\s*(?:italic\s+)?(?:\d{3}\s+)?([0-9.]+)px/g),
      ].map((m) => Number(m[1]))
      for (const px of sizes) {
        if (!(mono ? MONO : SANS).includes(px) && !BADGE.includes(px)) {
          off.push(`${relative(import.meta.dir, file)}: ${sel.slice(0, 60)} → ${px}px${mono ? ' mono' : ''}`)
        }
      }
    }
  }
  expect(off).toEqual([])
})

test('the default is the ui step, 13 / 18', () => {
  const css = readFileSync(join(import.meta.dir, 'styles.css'), 'utf8')
  expect(css).toMatch(/--text-size:\s*13px;/)
  expect(css).toContain('font: var(--text-size) / 18px var(--font);')
})
