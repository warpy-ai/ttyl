// The nine clip glyphs and their dark/light tints stay identical across the
// Mac app, the website, and iOS TtylKit.

import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { GLYPH_NAMES, TINTS } from './glyphs.tsx'

const root = join(import.meta.dir, '../../..')
const appSrc = readFileSync(join(root, 'app/src/lib/glyphs.tsx'), 'utf8')
const siteSrc = readFileSync(join(root, 'site/src/lib/glyphs.tsx'), 'utf8')
const iosSrc = readFileSync(join(root, 'ios/TtylKit/Sources/TtylKit/Glyphs.swift'), 'utf8')

const svgPaths = (src: string) => [...src.matchAll(/\bd="([^"]+)"/g)].map((m) => m[1]!)
const swiftPaths = (src: string) => [...src.matchAll(/\.path\("([^"]+)"\)/g)].map((m) => m[1]!)
const swiftBlockHex = (src: string, name: string) => {
  const m = new RegExp(`let ${name}: \\[UInt32\\] = \\[([\\s\\S]*?)\\]`).exec(src)
  if (!m) throw new Error(`missing ${name} in Glyphs.swift`)
  return [...m[1]!.matchAll(/0x([0-9A-Fa-f]{6})/g)].map((h) => `#${h[1]!.toUpperCase()}`)
}

describe('glyphs and tints parity across Mac, site, and iOS', () => {
  test('nine glyph names match across all three platforms', () => {
    const siteNames = [...siteSrc.match(/GLYPH_NAMES = \[([\s\S]*?)\]/)![1]!.matchAll(/'([^']+)'/g)].map((m) => m[1]!)
    const iosNames = [...iosSrc.match(/let names = \[([\s\S]*?)\]/)![1]!.matchAll(/"([^"]+)"/g)].map((m) => m[1]!)
    expect(GLYPH_NAMES.length).toBe(9)
    expect(siteNames).toEqual([...GLYPH_NAMES])
    expect(iosNames).toEqual([...GLYPH_NAMES])
  })

  test('SVG path data matches across Mac, site, and iOS', () => {
    const appPaths = svgPaths(appSrc)
    expect(appPaths.length).toBeGreaterThanOrEqual(10)
    expect(svgPaths(siteSrc)).toEqual(appPaths)
    expect(swiftPaths(iosSrc)).toEqual(appPaths)
  })

  test('dark and light slot tints match across Mac, site, and iOS', () => {
    const siteTints = [...siteSrc.matchAll(/name:\s*'([^']+)',\s*dark:\s*'([^']+)',\s*light:\s*'([^']+)'/g)].map((m) => ({
      name: m[1]!,
      dark: m[2]!.toUpperCase(),
      light: m[3]!.toUpperCase(),
    }))
    const appTints = TINTS.map((t) => ({ name: t.name, dark: t.dark.toUpperCase(), light: t.light.toUpperCase() }))
    expect(siteTints).toEqual(appTints)
    expect(swiftBlockHex(iosSrc, 'tints')).toEqual(appTints.map((t) => t.dark))
    expect(swiftBlockHex(iosSrc, 'lightTints')).toEqual(appTints.map((t) => t.light))
  })
})
