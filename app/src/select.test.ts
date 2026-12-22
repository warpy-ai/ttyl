// The window turns text selection off (styles.css: html, body, #root), so a
// surface that is read rather than clicked has to turn it back on. These are
// the Captain's two conversation views: without the rule a drag highlights
// nothing and Copy puts nothing on the clipboard, in both WebKit and Blink.

import { expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

/** Every selector that must select text: the Captain's transcript and the project home's answers. */
const READABLE = ['.router-lines', '.home-captain']

function sheets(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    if (e.name.startsWith('._')) return []
    const p = join(dir, e.name)
    return e.isDirectory() ? sheets(p) : e.name.endsWith('.css') ? [p] : []
  })
}

/** Every rule in app/src, as a selector list and its declarations, comments stripped. */
function rules(): { sel: string; body: string }[] {
  return sheets(import.meta.dir).flatMap((file) => {
    const css = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    return [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, sel, body]) => ({ sel: sel!.trim(), body: body! }))
  })
}

/** The last `user-select` a rule naming exactly this selector sets, `none` when no rule does. */
function selectable(selector: string): string {
  let value = 'none'
  for (const { sel, body } of rules()) {
    if (!sel.split(',').some((x) => x.trim() === selector)) continue
    for (const [, v] of body.matchAll(/(?:^|[;\s])user-select:\s*([a-z-]+)/g)) value = v!
  }
  return value
}

test('every Captain reading surface selects text', () => {
  expect(READABLE.map((s) => [s, selectable(s)])).toEqual(READABLE.map((s) => [s, 'text']))
})

test('the rule carries the -webkit- prefix WebKit needs', () => {
  const unprefixed = rules()
    .filter(({ sel, body }) => sel.split(',').some((x) => READABLE.includes(x.trim())))
    .filter(({ body }) => /(?:^|[;\s])user-select:/.test(body) && !/-webkit-user-select:/.test(body))
    .map(({ sel }) => sel)
  expect(unprefixed).toEqual([])
})

test('the window itself still blocks selection, so nothing else drags by accident', () => {
  expect(selectable('html, body, #root'.split(',')[0]!.trim())).toBe('none')
})
