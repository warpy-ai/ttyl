import { describe, expect, test } from 'bun:test'
import { connectedApps, groupApps, monogram, searchApps, tileHue, toggleProfile, whoText } from './apps.ts'
import type { IntegrationView } from './types.ts'

const app = (id: string, over: Partial<IntegrationView> = {}): IntegrationView => ({
  id,
  name: id[0]!.toUpperCase() + id.slice(1),
  blurb: 'Does things',
  profile: '*',
  state: 'disconnected',
  needs_app: false,
  category: 'coding',
  ...over,
})

describe('apps', () => {
  test('groups keep their order, skip empty ones and put unknown ones last', () => {
    const g = groupApps([app('canva', { category: 'design' }), app('neon'), app('odd', { category: 'games' })])
    expect(g.map((x) => x.id)).toEqual(['coding', 'design', 'other'])
    expect(g[0]!.apps.map((a) => a.id)).toEqual(['neon'])
  })

  test('search matches names before what an app does', () => {
    const list = [app('neon', { blurb: 'Postgres' }), app('supabase', { blurb: 'Postgres and auth' }), app('posty')]
    expect(searchApps(list, 'post').map((a) => a.id)).toEqual(['posty', 'neon', 'supabase'])
    expect(searchApps(list, '  ')).toBe(list)
  })

  test('the strip shows trouble first and leaves out failed first tries', () => {
    const list = [
      app('a', { state: 'connected' }),
      app('b', { state: 'expired' }),
      app('c'),
      app('d', { state: 'error' }),
      app('e', { state: 'error', connected_at: 1 }),
    ]
    expect(connectedApps(list).map((a) => a.id)).toEqual(['b', 'e', 'a'])
  })

  test('who can use it reads as a sentence', () => {
    expect(whoText(undefined)).toBe('Every profile')
    expect(whoText(['code'])).toBe('Only code')
    expect(whoText(['code', 'eng', 'pm'])).toBe('code, eng and pm')
  })

  test('picking profiles starts from every profile', () => {
    expect(toggleProfile(undefined, 'pm', ['code', 'pm'])).toEqual(['code'])
    expect(toggleProfile(['code'], 'eng', ['code', 'eng'])).toEqual(['code', 'eng'])
  })

  test('tiles get two letters and a steady hue', () => {
    expect(monogram('GitHub')).toBe('Gi')
    expect(monogram('Google Drive')).toBe('GD')
    expect(monogram('monday.com')).toBe('MC')
    expect(tileHue('neon')).toBe(tileHue('neon'))
  })
})

describe('app icons', () => {
  test('every app in the catalog has a real icon', async () => {
    const { APP_ICONS } = await import('./app-icons.ts')
    const hosted = (await import('../../../crates/ttyld/src/apps.json')).default as { id: string }[]
    const ids = [...hosted.map((a) => a.id), 'linear', 'github', 'slack', 'gmail', 'drive', 'outlook', 'jira']
    for (const id of ids) {
      const icon = APP_ICONS[id]
      expect(icon, id).toBeDefined()
      expect(icon!.src.startsWith('data:image/'), id).toBe(true)
    }
  })
})
