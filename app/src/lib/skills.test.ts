import { describe, expect, test } from 'bun:test'
import { demoPluginView } from './plugins.ts'
import { createDemoSkills, looksLikeSource, pluginLine, searchListings, sourceText } from './skills.ts'
import type { SkillListing, SkillView } from './types.ts'

describe('skills', () => {
  test('tells a search from somewhere to add from', () => {
    for (const s of ['anthropics/skills', 'https://github.com/a/b/tree/main/pdf', 'github.com/a/b', '~/skills/x', '/tmp/x', 'kit.zip'])
      expect(looksLikeSource(s), s).toBe(true)
    for (const s of ['', 'review', 'release notes', 'a/b c']) expect(looksLikeSource(s), s).toBe(false)
  })

  test('finds starter skills by name or what they do', () => {
    const l = (id: string, category: string, description = ''): SkillListing => ({ id, name: id, category, description, added: false })
    const list = [l('standup', 'work'), l('change-review', 'coding', 'find bugs'), l('plain-edit', 'writing')]
    expect(searchListings(list, '  ')).toEqual(list)
    expect(searchListings(list, 'bugs').map((i) => i.id)).toEqual(['change-review'])
    expect(searchListings(list, 'PLAIN').map((i) => i.id)).toEqual(['plain-edit'])
  })

  test('says where a skill came from', () => {
    expect(sourceText('ttyl:standup')).toBe('From ttyl')
    expect(sourceText('https://github.com/anthropics/skills/tree/main/pdf')).toBe('From anthropics/skills')
    expect(sourceText('acme/skills')).toBe('From acme/skills')
    expect(sourceText('~/Downloads/kit.zip')).toBe('From kit.zip')
    expect(pluginLine(demoPluginView('pstack'))).toBe('Plugin · 4 skills')
  })

  test('the demo daemon adds, moves and removes skills', () => {
    let seen: SkillView[] = []
    const api = createDemoSkills((s) => (seen = s), (s) => demoPluginView(s))
    const preview = api('POST', 'preview', undefined, { source: 'anthropics/skills' }) as { skills: unknown[] }
    expect(preview.skills.length).toBe(4)
    api('POST', undefined, undefined, { source: 'anthropics/skills', skills: ['pdf'], profiles: ['code'] })
    expect(seen.find((s) => s.name === 'pdf')?.profiles).toEqual(['code'])
    api('PUT', 'pdf', 'profiles', { profiles: null })
    expect(seen.find((s) => s.name === 'pdf')?.profiles).toBeNull()
    api('DELETE', 'pdf', undefined, null)
    expect(seen.some((s) => s.name === 'pdf')).toBe(false)
    const catalog = api('GET', 'catalog', undefined, null) as SkillListing[]
    expect(catalog.find((c) => c.id === 'change-review')?.added).toBe(true)
  })
})
