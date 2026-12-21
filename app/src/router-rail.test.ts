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
  expect(css).toMatch(/\.router-panel \.inline-composer \{ padding-inline: var\(--router-gutter\)/)
})

test('the default gutter clears the rail (left 18px + its width)', () => {
  const gutter = Number(/\.router-panel \{ --router-gutter: (\d+)px/.exec(css)?.[1])
  const left = Number(/\.router-panel \.turn-rail \{ left: (\d+)px/.exec(css)?.[1])
  expect(RAIL_WIDTH).toBeGreaterThan(0)
  expect(left + RAIL_WIDTH).toBeLessThanOrEqual(gutter)
})

test('wherever the gutter shrinks the rail is hidden', () => {
  expect(css).toMatch(/@container box \(max-width: 480px\) \{ \.router-panel :is\(\.router-lines, \.inline-composer\) \{ --router-gutter: 22px; \} \.router-panel \.turn-rail \{ display: none; \} \}/)
  expect(css).toMatch(/@container box \(max-width: 860px\) \{ \.router-panel\.expanded\.with-side :is\(\.router-lines, \.inline-composer\) \{ --router-gutter: 22px; \} \.router-panel\.expanded\.with-side \.turn-rail \{ display: none; \} \}/)
})
