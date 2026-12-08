import { describe, expect, test } from 'bun:test'
import { manageTab, placeSubmenu, toggleSections, togglePath, withEnabled } from './plugin-toggles.ts'
import type { IntegrationView, PluginView } from './types.ts'

const app = (id: string, name: string, extra: Partial<IntegrationView> = {}): IntegrationView => ({
  id,
  name,
  blurb: `${name} issues`,
  profile: '*',
  state: 'connected',
  needs_app: false,
  ...extra,
})

const plugin = (name: string, extra: Partial<PluginView> = {}): PluginView => ({
  name,
  version: null,
  description: null,
  source: '/x',
  path: '/x',
  installed_at: 0,
  commands: [{ name: `${name}:go`, description: '', kind: 'command' }],
  agents: [],
  mcp_servers: [],
  hooks: false,
  ...extra,
})

describe('plugin toggles', () => {
  const apps = [app('linear', 'Linear'), app('sentry', 'Sentry', { state: 'expired' }), app('github', 'GitHub', { enabled: false }), app('slack', 'Slack', { state: 'disconnected' })]
  const plugins = [plugin('huddle', { description: 'Rigorous agent workflows' }), plugin('kit', { enabled: false })]

  test('connected apps, on or off, and every plugin, sorted by name', () => {
    const s = toggleSections(apps, plugins, '')
    expect(s.apps.map((r) => [r.name, r.enabled])).toEqual([
      ['GitHub', false],
      ['Linear', true],
    ])
    expect(s.plugins.map((r) => [r.key, r.enabled])).toEqual([
      ['plugin:huddle', true],
      ['plugin:kit', false],
    ])
    // A plugin with no description says what it brings.
    expect(s.plugins[1]!.detail).toBe('1 command')
  })

  test('search matches every word in name, id or description, across both lists', () => {
    expect(toggleSections(apps, plugins, 'workflows')).toEqual({ apps: [], plugins: [expect.objectContaining({ id: 'huddle' })] })
    expect(toggleSections(apps, plugins, 'git').apps.map((r) => r.id)).toEqual(['github'])
    expect(toggleSections(apps, plugins, 'LINEAR issues').apps.map((r) => r.id)).toEqual(['linear'])
    expect(toggleSections(apps, plugins, 'linear nope').apps).toEqual([])
    // A disconnected app never shows, even by name.
    expect(toggleSections(apps, plugins, 'slack').apps).toEqual([])
  })

  test('switching one row leaves the rest alone, and an app never matches a plugin of the same name', () => {
    const [kit] = toggleSections([], plugins, 'kit').plugins
    expect(withEnabled(plugins, kit!, true).map((p) => p.enabled)).toEqual([undefined, true])
    const both = [app('kit', 'Kit')]
    expect(withEnabled(both, kit!, false)).toEqual(both)
  })

  test('paths: plugins by name, apps on the shared connection', () => {
    const s = toggleSections(apps, [plugin('a b')], '')
    expect(togglePath(s.plugins[0]!)).toBe('/v1/plugins/a%20b')
    expect(togglePath(s.apps[1]!)).toBe('/v1/integrations/linear?profile=*')
  })

  test('Manage opens Apps only when there are apps and no plugins', () => {
    expect(manageTab(apps, [])).toBe('apps')
    expect(manageTab(apps, plugins)).toBe('skills')
    expect(manageTab([], [])).toBe('skills')
  })

  test('the submenu goes right, else left, else over the menu, inside the window', () => {
    expect(placeSubmenu({ left: 10, right: 258 }, 280, 1200)).toEqual({ side: 'right', left: 264 })
    expect(placeSubmenu({ left: 400, right: 648 }, 280, 700)).toEqual({ side: 'left', left: 114 })
    expect(placeSubmenu({ left: 10, right: 258 }, 280, 400)).toEqual({ side: 'above', left: 10 })
    expect(placeSubmenu({ left: 200, right: 448 }, 280, 460)).toEqual({ side: 'above', left: 172 })
  })
})
