// Quiet (canvas frame E3): --faint is for rails, dashes and marks, never
// for text. Text that steps back uses --text-dim.

import { expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'

/** Marks drawn in --faint that are not words: the command prompt's $ and the copy icon. */
const MARKS = ['.turn-cmd-prompt', '.turn-cmd-copy']

/** Whether every selector in the rule's list is one of the marks, exactly. */
const onlyMarks = (sel: string) => sel.split(',').every((x) => MARKS.includes(x.trim()))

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
      .filter(([, sel, body]) => /(^|[;\s])color:\s*var\(--faint\)/.test(body!) && !onlyMarks(sel!))
      .map(([, sel]) => `${relative(import.meta.dir, file)}: ${sel!.trim().slice(0, 80)}`)
  })
  expect(faint).toEqual([])
})

test('a mark exempts only itself, not the selectors listed beside it', () => {
  expect(onlyMarks('.turn-cmd-copy')).toBe(true)
  expect(onlyMarks('.turn-cmd-prompt, .turn-cmd-copy')).toBe(true)
  expect(onlyMarks('.turn-cmd-copy, .review-sentence')).toBe(false)
  expect(onlyMarks('.turn-cmd-copy .label')).toBe(false)
})
