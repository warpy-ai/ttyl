// #1036: the foot under a panel's line (the mic and the model) must land on the input's right
// edge, not the pane's. Both rows are absolutely sized from the same two variables, so these
// tests pin the two to the same values: --inline-gutter (the side padding) and --inline-col (the
// column's cap). Drift between them is the bug this fixes, and CSS alone cannot assert it.

import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const here = (...p: string[]) => readFileSync(join(import.meta.dir, ...p), 'utf8')
const css = here('styles.css')
const inline = here('views/inline.css')
const reading = here('views/reading.css')

const GUTTER = /var\(--inline-gutter, (\d+)px\)/
const COLUMN = /var\(--inline-col, (\d+)px\)/

test('the line pads with the gutter variable and caps its column with --inline-col', () => {
  expect(inline).toMatch(/\.inline-composer \{[^}]*padding: 0 var\(--inline-gutter, 56px\) 38px/)
  expect(inline).toMatch(/\.inline-col \{ width: min\(100%, var\(--inline-col, 580px\)\)/)
})

test('the foot spans the same column as the line, from the same two variables', () => {
  const foot = /:is\(\.box\.pane\.glass, \.router-panel\) \.box-meta \{[\s\S]*?\n\}/.exec(reading)?.[0] ?? ''
  expect(foot).toContain('padding: 0 max(var(--inline-gutter, 56px), calc(50% - var(--inline-col, 580px) / 2)) 10px;')
  // The foot still hugs the right edge of that column, so the mic and model sit where the line ends.
  expect(foot).toContain('justify-content: flex-end;')
  // No fixed side padding left over: that is what pinned the corner to the pane's edge.
  expect(foot).not.toMatch(/padding: 0 12px 10px 16px/)
})

test('the line and the foot read the same fallbacks, so they cannot drift', () => {
  const lineGutter = GUTTER.exec(inline)?.[1]
  const footGutter = GUTTER.exec(reading)?.[1]
  const lineCol = COLUMN.exec(inline)?.[1]
  const footCol = COLUMN.exec(reading)?.[1]
  expect(lineGutter).toBe('56')
  expect(footGutter).toBe(lineGutter)
  expect(lineCol).toBe('580')
  expect(footCol).toBe(lineCol)
})

test('a narrow box shrinks the gutter for the line and the foot together', () => {
  expect(inline).toMatch(/@container box \(max-width: 480px\) \{ \.inline-composer, \.box-meta \{ --inline-gutter: 28px; \} \}/)
})

test('the expanded Captain panel widens the column for both rows at once', () => {
  // Set on the panel, not on .inline-col, so the foot inherits the same cap.
  expect(css).toMatch(/\.router-panel:is\(\.only, \.expanded\) \{ --inline-col: 698px; \}/)
  expect(css).not.toMatch(/\.router-panel:is\(\.only, \.expanded\) \.inline-col \{ width:/)
})

test('the foot clears the line, so a multiline draft never overlaps the controls', () => {
  // The line's own bottom padding is the floor the foot sits under.
  const linePad = Number(/\.inline-composer \{[^}]*padding: 0 var\(--inline-gutter, 56px\) (\d+)px/.exec(inline)?.[1])
  const foot = /:is\(\.box\.pane\.glass, \.router-panel\) \.box-meta \{[\s\S]*?\n\}/.exec(reading)?.[0] ?? ''
  const footBottom = Number(/\) (\d+)px;/.exec(/padding: 0 max\([^;]*;/.exec(foot)?.[0] ?? '')?.[1])
  const chip = Number(/\.model-corner \.mp-chip \{ height: (\d+)px/.exec(inline)?.[1])
  expect(linePad).toBe(38)
  expect(footBottom).toBe(10)
  expect(chip).toBe(20)
  expect(footBottom + chip).toBeLessThanOrEqual(linePad)
})
