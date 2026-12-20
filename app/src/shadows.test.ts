// Quiet (canvas frame E3): cards that sit in the window have no drop
// shadow, only a 1px line. Menus, popovers and sheets keep their lift.

import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const CARDS: Record<string, string[]> = {
  'styles.css': [
    '.pill', '.bar', '.bar.expanded', '.ask-strip', '.box.focused', '.huddle', '.tile.tile-drop > .box.pane',
    '.queue-strip', '.route-strip', '.attach-strip', '.bar.drop-over', '.hosts-fleet', '.call-stage',
    '.window.focus-mode .window-bar .bar', ':root.light .window.focus-mode .window-bar .bar',
    '.window-bar .bar', ':root.light .window-bar .bar',
  ],
  'views/inline.css': [
    '.window .window-bar.floating .bar-wrap .bar-line', ':root.light .window .window-bar.floating .bar-wrap .bar-line',
    '.window .window-bar.floating .bar-wrap .bar-line:has(.bar.drop-over)',
  ],
}

/** Each comma-separated layer of a box-shadow, split outside parentheses. */
function layers(value: string): string[] {
  const out: string[] = []
  let depth = 0
  let cur = ''
  for (const ch of value) {
    if (ch === '(') depth++
    if (ch === ')') depth--
    if (ch === ',' && depth === 0) {
      out.push(cur.trim())
      cur = ''
    } else cur += ch
  }
  return [...out, cur.trim()].filter(Boolean)
}

for (const [file, selectors] of Object.entries(CARDS)) {
  const css = readFileSync(join(import.meta.dir, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, sel, body]) => ({
    selectors: sel!.split(',').map((s) => s.trim()),
    body: body!,
  }))
  for (const selector of selectors) {
    test(`${selector} has a line, not a drop shadow`, () => {
      const shadows = rules
        .filter((r) => r.selectors.includes(selector))
        .flatMap((r) => [...r.body.matchAll(/box-shadow:\s*([^;]+)/g)].map((m) => m[1]!))
      expect(shadows.length).toBeGreaterThan(0)
      for (const s of shadows) for (const layer of layers(s)) expect(layer.startsWith('inset') || layer === 'none').toBe(true)
    })
  }
}

// The floating bar's .bar has no ring of its own; its drop ring must land on the visible card.
test('a drop over the floating bar rings the card, in both themes', () => {
  const css = readFileSync(join(import.meta.dir, 'views/inline.css'), 'utf8')
  const rule = css.match(/\.window \.window-bar\.floating \.bar-wrap \.bar-line:has\(\.bar\.drop-over\)\s*\{([^}]*)\}/)?.[1] ?? ''
  expect(rule).toContain('inset 0 0 0 2px var(--text-dim)')
  // It must outrank the light theme's plain line: one more pseudo-class than `:root.light … .bar-line`.
  expect(css.indexOf(':has(.bar.drop-over)')).toBeGreaterThan(css.indexOf(':root.light .window .window-bar.floating .bar-wrap .bar-line'))
})
