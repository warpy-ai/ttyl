import { describe, expect, test } from 'bun:test'
import { createDemoPlugins, parsePluginArgs, pluginCommands, pluginSummary } from './plugins.ts'
import type { PluginView } from './types.ts'

const view = (name: string, commands: PluginView['commands'], extra: Partial<PluginView> = {}): PluginView => ({
  name,
  version: null,
  description: null,
  source: '/x',
  path: '/x',
  installed_at: 0,
  commands,
  agents: [],
  mcp_servers: [],
  hooks: false,
  ...extra,
})

describe('plugins', () => {
  test('commands from every plugin, sorted, with their plugin', () => {
    const cmds = pluginCommands([
      view('zed', [{ name: 'zed:go', description: '', kind: 'command' }]),
      view('kit', [{ name: 'kit:tidy', description: 'Tidy', kind: 'skill' }]),
    ])
    expect(cmds.map((c) => [c.name, c.plugin])).toEqual([
      ['kit:tidy', 'kit'],
      ['zed:go', 'zed'],
    ])
  })

  test('plugins switched off bring no commands', () => {
    const cmd = (name: string) => ({ name, description: '', kind: 'command' as const })
    const names = pluginCommands([
      view('on', [cmd('on:a')]),
      view('off', [cmd('off:b')], { enabled: false }),
      view('yes', [cmd('yes:c')], { enabled: true }),
    ]).map((c) => c.name)
    expect(names).toEqual(['on:a', 'yes:c'])
  })

  test('the demo daemon switches a plugin off and keeps it off on update', () => {
    const seen: PluginView[][] = []
    const api = createDemoPlugins((p) => seen.push(p))
    const off = api('PATCH', 'huddle', { enabled: false }) as PluginView
    expect(off.enabled).toBe(false)
    expect(seen.at(-1)![0]!.enabled).toBe(false)
    const again = api('POST', undefined, { source: '~/huddle.zip' }) as PluginView
    expect(again.enabled).toBe(false)
    expect((api('PATCH', 'huddle', { enabled: true }) as PluginView).enabled).toBe(true)
    expect(() => api('PATCH', 'nope', { enabled: false })).toThrow()
  })

  test('/plugin arguments', () => {
    expect(parsePluginArgs('')).toEqual({ action: 'list' })
    expect(parsePluginArgs('add ~/Downloads/huddle.zip')).toEqual({ action: 'add', source: '~/Downloads/huddle.zip' })
    expect(parsePluginArgs('install cursor/plugins huddle')).toEqual({
      action: 'add',
      source: 'cursor/plugins',
      plugin: 'huddle',
    })
    expect(parsePluginArgs('rm huddle')).toEqual({ action: 'remove', name: 'huddle' })
    expect(parsePluginArgs('add').action).toBe('error')
    expect(parsePluginArgs('remove').action).toBe('error')
    expect(parsePluginArgs('frobnicate').action).toBe('error')
  })

  test('summary line', () => {
    const p = view(
      'kit',
      [
        { name: 'kit:a', description: '', kind: 'command' },
        { name: 'kit:b', description: '', kind: 'skill' },
        { name: 'kit:c', description: '', kind: 'skill' },
      ],
      { agents: ['x'], hooks: true },
    )
    expect(pluginSummary(p)).toBe('1 command, 2 skills, 1 agent, hooks')
    expect(pluginSummary(view('e', []))).toBe('nothing to call yet')
  })

  test('the demo daemon adds, updates and removes', () => {
    const seen: number[] = []
    const api = createDemoPlugins((l) => seen.push(l.length))
    expect((api('GET', undefined, null) as PluginView[]).map((p) => p.name)).toEqual(['huddle'])
    api('POST', undefined, { source: 'https://github.com/acme/kit.git' })
    api('POST', undefined, { source: '/tmp/kit' })
    expect((api('GET', undefined, null) as PluginView[]).map((p) => p.name)).toEqual(['huddle', 'kit'])
    api('DELETE', 'kit', null)
    expect(() => api('DELETE', 'kit', null)).toThrow()
    expect(seen).toEqual([2, 2, 1])
  })
})
