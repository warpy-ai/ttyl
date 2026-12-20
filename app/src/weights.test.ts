// The Quiet scale (canvas frame E5) uses weights 400, 500 and 600 only.
// Every stylesheet in the app is read and any heavier weight fails here.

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

test('no stylesheet sets a weight above 600', () => {
  const heavy = sheets(import.meta.dir).flatMap((file) => {
    const css = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    return [...css.matchAll(/font-weight:\s*(\d{3}|bold|bolder)|font:\s*(\d{3})\s/g)]
      .filter((m) => {
        const w = m[1] ?? m[2]!
        return w === 'bold' || w === 'bolder' || Number(w) > 600
      })
      .map((m) => `${relative(import.meta.dir, file)}: ${m[0]}`)
  })
  expect(heavy).toEqual([])
})

test('bold text and headings default to 600', () => {
  const css = readFileSync(join(import.meta.dir, 'styles.css'), 'utf8')
  expect(css).toContain(':is(b, strong, h1, h2, h3, h4, h5, h6, th) { font-weight: 600; }')
})
