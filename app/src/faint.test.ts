// Quiet (canvas frame E3): --faint is for rails, dashes and marks, never
// for text. Text that steps back uses --text-dim.

import { expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'

/** Marks drawn in --faint that are not words: the command prompt's $ and the copy icon. */
const MARKS = ['.turn-cmd-prompt', '.turn-cmd-copy']

function sheets(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    if (e.name.startsWith('._')) return []
    const p = join(dir, e.name)
    return e.isDirectory() ? sheets(p) : e.name.endsWith('.css') ? [p] : []
  })
}

test('no text is set in --faint', () => {
  const faint = sheets(import.meta.dir).flatMap((file) => {
    const css = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    return [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
      .filter(([, sel, body]) => /(^|[;\s])color:\s*var\(--faint\)/.test(body!) && !MARKS.some((m) => sel!.includes(m)))
      .map(([, sel]) => `${relative(import.meta.dir, file)}: ${sel!.trim().slice(0, 80)}`)
  })
  expect(faint).toEqual([])
})
