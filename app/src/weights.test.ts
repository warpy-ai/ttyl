// The Quiet scale (canvas frame E5) uses weights 400, 500 and 600 only.
// Every stylesheet in the app is read and any heavier weight fails here,
// set by `font-weight` or inside a `font` shorthand, by number or keyword.

import { expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'

function sheets(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    if (e.name.startsWith('._')) return []
    const p = join(dir, e.name)
    return e.isDirectory() ? sheets(p) : e.name.endsWith('.css') ? [p] : []
  })
}

const heavy = (w: string) => w === 'bold' || w === 'bolder' || (/^\d+$/.test(w) && Number(w) > 600)

/** The declarations in `css` that set a weight above 600. */
function heavyWeights(css: string): string[] {
  const decls = css
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split(/[;{}]/)
    .map((d) => d.trim())
  return decls.filter((d) => {
    const weight = d.match(/^font-weight\s*:\s*([^;!]+)/i)
    if (weight) return heavy(weight[1]!.trim().toLowerCase())
    const font = d.match(/^font\s*:\s*([^;!]+)/i)
    if (!font) return false
    // Style, variant and weight come before the size, the first token that starts with a digit and has a unit or a slash.
    const words = font[1]!.trim().toLowerCase().split(/\s+/)
    const size = words.findIndex((w) => /^[\d.]+(px|em|rem|%|pt)|\//.test(w) || /^var\(/.test(w))
    return words.slice(0, size < 0 ? 0 : size).some(heavy)
  })
}

test('the guard sees every way to set a heavy weight', () => {
  expect(heavyWeights('.a { font-weight: 700; } .b { font-weight: bold } .c { font-weight: bolder; }')).toHaveLength(3)
  expect(heavyWeights('.a { font: bold 13px sans-serif; } .b { font: italic bold 12px/1 x; } .c { font: italic 800 11px var(--font); }')).toHaveLength(3)
  expect(heavyWeights('.a { font: 600 13px/18px x; } .b { font: italic 12px x; } .c { font: var(--t-ui) var(--font); } .d { font-weight: 500; }')).toEqual([])
})

test('no stylesheet sets a weight above 600', () => {
  const found = sheets(import.meta.dir).flatMap((file) => heavyWeights(readFileSync(file, 'utf8')).map((d) => `${relative(import.meta.dir, file)}: ${d}`))
  expect(found).toEqual([])
})

test('bold text and headings default to 600', () => {
  const css = readFileSync(join(import.meta.dir, 'styles.css'), 'utf8')
  expect(css).toContain(':is(b, strong, h1, h2, h3, h4, h5, h6, th) { font-weight: 600; }')
})
