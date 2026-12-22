// #1016: the Captain panel's turn rail covers x 18..52 (left 18px + 34px wide), so the lines'
// padding must be at least 56px wherever the rail shows, and the rail must hide where it is not.

import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const css = readFileSync(join(import.meta.dir, 'styles.css'), 'utf8')
const reading = readFileSync(join(import.meta.dir, 'views/reading.css'), 'utf8')
const RAIL_WIDTH = Number(/\.turn-rail \{[^}]*width: (\d+)px/.exec(reading)?.[1])

test('the router lines pad with the gutter variable, never a fixed 22px', () => {
  expect(css).toMatch(/\.router-lines \{[^}]*padding: 0 var\(--router-gutter\) 20px/)
  expect(css).toMatch(/\.router-panel :is\(\.inline-composer, \.box-meta\) \{ --inline-gutter: var\(--router-gutter, 56px\); \}/)
})

test('the default gutter clears the rail and its whole hit target (dash left + width)', () => {
  const gutter = Number(/\.router-panel \{ --router-gutter: (\d+)px/.exec(css)?.[1])
  const left = Number(/\.router-panel \.turn-rail \{ left: (\d+)px/.exec(css)?.[1])
  const dash = /\.turn-dash \{[^}]*left: (\d+)px[^}]*width: (\d+)px/.exec(reading)
  const reach = Math.max(RAIL_WIDTH, Number(dash?.[1]) + Number(dash?.[2]))
  expect(RAIL_WIDTH).toBeGreaterThan(0)
  expect(reach).toBeGreaterThan(RAIL_WIDTH)
  expect(left + reach).toBeLessThanOrEqual(gutter)
})

test('the roster pads with the same gutter, and the wide rail offset has no sidebar term', () => {
  expect(css).toMatch(/\.router-roster \{[^}]*padding: 0 var\(--router-gutter\) 12px/)
  expect(css).toMatch(/\.router-panel:is\(\.only, \.expanded\) \.turn-rail \{ left: max\(10px, calc\(50% - 395px\)\); \}/)
})

test('wherever the gutter shrinks the rail is hidden', () => {
  expect(css).toMatch(/@container box \(max-width: 480px\) \{ \.router-panel :is\(\.router-lines, \.router-roster, \.inline-composer, \.box-meta\) \{ --router-gutter: 22px; \} \.router-panel \.turn-rail \{ display: none; \} \}/)
  expect(css).toMatch(/@container box \(max-width: 860px\) \{ \.router-panel\.expanded\.with-side :is\(\.router-lines, \.router-roster, \.inline-composer, \.box-meta\) \{ --router-gutter: 22px; \} \.router-panel\.expanded\.with-side \.turn-rail \{ display: none; \} \}/)
})
