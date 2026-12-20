// The Quiet type scale (canvas frame E5) as styles.css declares it: each
// step's weight, size and line height, and the class that applies it.

import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const css = readFileSync(join(import.meta.dir, 'styles.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
const root = css.match(/:root\s*\{([^}]*)\}/)![1]!

const SCALE: Record<string, [weight: number, size: number, line: number, family: 'font' | 'mono']> = {
  display: [600, 24, 30, 'font'],
  title: [600, 17, 24, 'font'],
  heading: [600, 15, 22, 'font'],
  body: [400, 14, 22, 'font'],
  ui: [400, 13, 18, 'font'],
  small: [400, 12, 16, 'font'],
  label: [600, 11, 16, 'font'],
  code: [400, 12.5, 20, 'mono'],
  tag: [400, 11, 16, 'mono'],
  key: [500, 10, 14, 'mono'],
}

describe('type scale', () => {
  for (const [step, [weight, size, line, family]] of Object.entries(SCALE)) {
    test(`${step} is ${size}/${line} at ${weight}`, () => {
      const v = root
        .match(new RegExp(`--t-${step}:\\s*([^;]+);`))?.[1]
        ?.trim()
        .replace(/var\((--[\w-]+)\)/g, (all, name: string) => root.match(new RegExp(`${name}:\\s*([^;]+);`))?.[1]?.trim() ?? all)
      expect(v).toBe(`${weight} ${size}px / ${line}px`)
      const cls = css.match(new RegExp(`\\.t-${step}\\s*\\{([^}]*)\\}`))?.[1] ?? ''
      expect(cls).toContain(`font: var(--t-${step}) var(--${family})`)
    })
  }

  test('weights stay at 400, 500 and 600', () => {
    const weights = [...root.matchAll(/--t-[a-z]+:\s*(\d+)/g)].map((m) => Number(m[1]))
    expect(weights.every((w) => [400, 500, 600].includes(w))).toBe(true)
  })

  test('the legacy --text-size and the ui step read one size', () => {
    expect(root).toMatch(/--t-ui-size:\s*13px;/)
    expect(root).toMatch(/--text-size:\s*var\(--t-ui-size\);/)
    expect(root).toMatch(/--t-ui:\s*400 var\(--t-ui-size\) \/ 18px;/)
  })

  test('the label step is caps with tracking', () => {
    const cls = css.match(/\.t-label\s*\{([^}]*)\}/)![1]!
    expect(cls).toContain('text-transform: uppercase')
    expect(cls).toContain('letter-spacing: 0.06em')
  })
})
