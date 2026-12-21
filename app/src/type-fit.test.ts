// Every font size in the app's stylesheets sits on the Quiet type scale
// (canvas frame E5). Inter and mono have their own steps; glyphs, close
// marks, letter tiles, badges and big numbers are not text and are listed.

import { expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'

const SANS = [11, 12, 13, 14, 15, 17, 24]
const MONO = [10, 11, 12.5]
/**
 * Not text, so off the scale on purpose, each at the one size it is drawn:
 * count badges and tile numbers, the tiny artifact thumbnails, drawn glyphs,
 * × and arrows, letter tiles and display numbers. Matched selector by selector,
 * so a rule that lists another selector beside one of these is still checked.
 */
const DRAWN: Record<string, number> = {
  '.tile-num': 7.5,
  '.tile-badge': 8,
  '.tile-badge.emoji': 9,
  '.tile-host': 7,
  '.host-tag': 7,
  '.set-art-well.thumb': 8,
  '.set-art-well.lines.mono': 7.5,
  '.look-sample .aa': 19,
  '.app-tile.big': 16,
  '.ob-howto .arrow': 18,
  '.router-peek-close': 16,
  '.crew-x': 16,
  '.image-tile .glyph': 20,
  '.md blockquote::before': 26,
  '.crew-score-big .mono': 28,
  // The steer wheel's instrument marks (canvas page Steering): ring numbers,
  // a set ring's one word beside its dot, and the rim's group names.
  '.steer-num': 9,
  '.steer-set-word': 9,
  '.steer-group': 8,
}

/** Whether every selector in `sel` is drawn at exactly `px`. */
const drawnAt = (sel: string, px: number) => sel.split(',').every((x) => DRAWN[x.trim()] === px)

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
      const mono = isMono(sel, body!)
      const sizes = [
        ...body!.matchAll(/font-size:\s*([0-9.]+)px/g),
        ...body!.matchAll(/font:\s*(?:italic\s+)?(?:\d{3}\s+)?([0-9.]+)px/g),
      ].map((m) => Number(m[1]))
      for (const px of sizes) {
        if (!(mono ? MONO : SANS).includes(px) && !drawnAt(sel, px)) {
          off.push(`${relative(import.meta.dir, file)}: ${sel.slice(0, 60)} → ${px}px${mono ? ' mono' : ''}`)
        }
      }
    }
  }
  expect(off).toEqual([])
})

test('a drawn size covers only its own selector, at its own size', () => {
  expect(drawnAt('.tile-badge', 8)).toBe(true)
  expect(drawnAt('.review-sentence', 7)).toBe(false)
  expect(drawnAt('.tile-badge, .review-sentence', 8)).toBe(false)
  expect(drawnAt('.tile-badge', 7)).toBe(false)
})

/** A :root custom property's value, following `var(--x)` to what it names. */
function rootValue(css: string, name: string): string | undefined {
  const root = css.replace(/\/\*[\s\S]*?\*\//g, '').match(/:root\s*\{([^}]*)\}/)![1]!
  const v = root.match(new RegExp(`--${name}:\\s*([^;]+);`))?.[1]?.trim()
  const alias = v?.match(/^var\(--([a-z0-9-]+)\)$/)
  return alias ? rootValue(css, alias[1]!) : v
}

test('the default is the ui step, 13 / 18, set directly or through the ui step’s size', () => {
  const css = readFileSync(join(import.meta.dir, 'styles.css'), 'utf8')
  expect(rootValue(css, 'text-size')).toBe('13px')
  expect(rootValue(':root { --text-size: var(--t-ui-size); --t-ui-size: 13px; }', 'text-size')).toBe('13px')
  expect(css).toContain('font: var(--text-size) / 18px var(--font);')
})

test('a mate’s reply reads at the body step, 14px', () => {
  const reply = readFileSync(join(import.meta.dir, 'components/reply.css'), 'utf8')
  expect(reply).toContain('.msg.mate .reply { font-size: var(--t-body-size, 14px); }')
})
