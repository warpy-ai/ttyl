import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { searchShipped, SHIPPED_PLUGINS } from './skills.ts'

describe('plugins ttyl ships (#781)', () => {
  test('each description is the one in its manifest', () => {
    for (const p of SHIPPED_PLUGINS) {
      const manifest = JSON.parse(readFileSync(new URL(`../../../plugins/${p.name}/.claude-plugin/plugin.json`, import.meta.url), 'utf8'))
      expect(manifest.name).toBe(p.name)
      expect(p.description).toBe(manifest.description)
    }
  })
  test('huddle is in the marketplace and found by search', () => {
    const market = JSON.parse(readFileSync(new URL('../../../.claude-plugin/marketplace.json', import.meta.url), 'utf8'))
    expect(market.plugins.map((p: { name: string }) => p.name)).toContain('huddle')
    expect(searchShipped('hudd').map((p) => p.name)).toEqual(['huddle'])
    expect(searchShipped('zzz')).toEqual([])
  })
})
