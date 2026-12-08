import { describe, expect, test } from 'bun:test'
import { allCommands, type CommandContext } from './commands.ts'
import { pluginCommand } from './commands-plugins.ts'
import type { PluginView } from './types.ts'

const kit: PluginView = {
  name: 'kit',
  version: null,
  description: null,
  source: '/x',
  path: '/x',
  installed_at: 0,
  commands: [{ name: 'kit:tidy', description: 'Tidy', kind: 'skill' }],
  agents: [],
  mcp_servers: [],
  hooks: false,
}

function ctx(api: (m: string, p: string, b?: unknown) => unknown, targets: string[] = []) {
  const sent: string[] = []
  const c = {
    bridge: { api: async (m: string, p: string, b?: unknown) => api(m, p, b) },
    targets,
    send: async (t: string) => void sent.push(t),
  } as unknown as CommandContext
  return { c, sent }
}

describe('plugin commands', () => {
  test('/plugin is in the menu', () => {
    expect(allCommands().some((c) => c.name === 'plugin')).toBe(true)
  })

  test('/plugin add, remove and list talk to ttyld', async () => {
    const calls: unknown[] = []
    const cmd = pluginCommand(() => [kit])
    const { c } = ctx((m, p, b) => {
      calls.push([m, p, b])
      return m === 'GET' ? [kit] : m === 'POST' ? kit : null
    })
    expect(await cmd.run('add cursor/plugins huddle', c)).toEqual({
      note: 'Added kit for every mate (1 skill). Try /kit:tidy.',
    })
    expect(await cmd.run('rm kit', c)).toEqual({ note: 'Removed kit from every mate.' })
    expect((await cmd.run('', c)) as { note: string }).toEqual({ note: 'kit: 1 skill' })
    expect(calls).toEqual([
      ['POST', '/v1/plugins', { source: 'cursor/plugins', plugin: 'huddle' }],
      ['DELETE', '/v1/plugins/kit', undefined],
      ['GET', '/v1/plugins', undefined],
    ])
    expect(await cmd.run('add', c)).toHaveProperty('error')
  })

  test('an error from ttyld shows in the bar', async () => {
    const { c } = ctx(() => {
      throw new Error('this is a marketplace with 2 plugins; pick one: a, b')
    })
    expect(await pluginCommand(() => []).run('add x/y', c)).toEqual({
      error: 'this is a marketplace with 2 plugins; pick one: a, b',
    })
  })

  test('completions offer add, each remove and list', () => {
    const cmd = pluginCommand(() => [kit])
    const { c } = ctx(() => null)
    expect(cmd.complete!('', c).map((s) => s.value)).toEqual(['add ', 'remove kit', 'list'])
    expect(cmd.complete!('remove k', c).map((s) => s.value)).toEqual(['remove kit'])
  })
})
