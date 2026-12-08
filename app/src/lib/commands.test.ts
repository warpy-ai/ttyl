import { beforeEach, describe, expect, test } from 'bun:test'
import { setAgents } from './agents.ts'
import { allCommands, matchCommands, parseCommand, passthrough, registerSource, type CommandContext } from './commands.ts'
import { parseHelper, parseView } from './commands-builtin.ts'
import { DEMO_AGENTS } from './demo-agents.ts'

function ctx(over: Partial<CommandContext> = {}): CommandContext & { sent: string[]; forms: unknown[]; active: number } {
  const sent: string[] = []
  const forms: unknown[] = []
  const c = {
    bridge: {} as CommandContext['bridge'],
    state: {} as CommandContext['state'],
    targets: ['c1'],
    send: async (t: string) => void sent.push(t),
    openForm: (f: unknown) => void forms.push(f),
    workspaces: [1, 2],
    active: 1,
    setWorkspace(n: number) {
      c.active = n
    },
    chooseModel: async () => {},
    sent,
    forms,
    ...over,
  }
  return c
}

describe('slash commands', () => {
  // /helper reads the agents ttyld listed; don't lean on another file having set them.
  beforeEach(() => setAgents(DEMO_AGENTS))

  test('a line splits into name and arguments', () => {
    expect(parseCommand('/workspace create Heater app')).toEqual({ name: 'workspace', args: 'create Heater app' })
    expect(parseCommand('/pstack:unslop')).toEqual({ name: 'pstack:unslop', args: '' })
    expect(parseCommand('hello /there')).toBeNull()
    expect(parseCommand('/ nope')).toBeNull()
  })

  test('built-ins come first and keep their name', () => {
    // Its own source: dropping it must leave the real plugins source registered.
    const off = registerSource('test-plugins', () => [passthrough('workspace', 'shadow', 'plugins'), passthrough('pstack:unslop', 'Unslop', 'plugins')])
    const names = allCommands().map((c) => `${c.source}:${c.name}`)
    expect(names[0]).toBe('builtin:workspace')
    expect(names).toContain('plugins:pstack:unslop')
    expect(names).not.toContain('plugins:workspace')
    expect(matchCommands('uns').map((c) => c.name)).toEqual(['pstack:unslop'])
    off()
  })

  test('a plugin command goes to the addressed mate as typed', async () => {
    const c = ctx()
    await passthrough('pstack:unslop', '', 'plugins').run('the readme', c)
    expect(c.sent).toEqual(['/pstack:unslop the readme'])
    expect(await passthrough('x', '', 'p').run('', ctx({ targets: [] }))).toEqual({ error: expect.stringContaining('Pick a mate') })
  })

  test('/workspace create opens the form; ttyld picks the number, with no cap', async () => {
    const ws = allCommands().find((c) => c.name === 'workspace')!
    const c = ctx({ workspaces: [1, 2, 3, 4, 5, 6, 7, 8, 9] })
    await ws.run('create Heater', c)
    expect(c.forms).toEqual([{ kind: 'workspace', name: 'Heater' }])
    expect(ws.complete!('cr', c).map((s) => s.value)).toEqual(['create '])
    expect(ws.complete!('re', ctx({ workspaces: [1, 2, 4] })).map((s) => s.value)).toEqual(['remove 2', 'remove 4'])
  })

  test('/workspace N switches to an existing workspace only', async () => {
    const ws = allCommands().find((c) => c.name === 'workspace')!
    const c = ctx()
    expect(await ws.run('2', c)).toEqual({ note: expect.stringContaining('workspace 2') })
    expect(c.active).toBe(2)
    expect(await ws.run('7', c)).toEqual({ error: expect.stringContaining('no workspace 7') })
    const many = ctx({ workspaces: [1, 12] })
    expect(await ws.run('12', many)).toEqual({ note: expect.stringContaining('workspace 12') })
    expect(many.active).toBe(12)
  })

  test('/helper takes a model first, then the task, and starts it on the addressed mate', async () => {
    expect(parseHelper('codex fix the build')).toEqual({ model: 'codex', task: 'fix the build' })
    expect(parseHelper('codex/gpt-5.5 fix it')).toEqual({ model: 'codex/gpt-5.5', task: 'fix it' })
    expect(parseHelper('haiku')).toEqual({ task: 'haiku' })
    expect(parseHelper('Fix the flaky tests')).toEqual({ task: 'Fix the flaky tests' })
    const calls: unknown[] = []
    const bridge = { api: async (...a: unknown[]) => (calls.push(a), { number: 10, name: 'fix' }) } as unknown as CommandContext['bridge']
    const state = { mates: [{ id: 'c1' }], helpers: [] } as unknown as CommandContext['state']
    const helper = allCommands().find((c) => c.name === 'helper')!
    const out = await helper.run('sonnet fix the tests', ctx({ bridge, state }))
    expect(calls).toEqual([['POST', '/v1/mates/c1/helpers', { task: 'fix the tests', model: 'sonnet' }]])
    expect(out).toEqual({ note: expect.stringContaining('#10 fix') })
    expect(await helper.run('x', ctx({ bridge, state, targets: [] }))).toEqual({ error: expect.stringContaining('Address one mate') })
  })
})

describe('/view', () => {
  test('parses stream, term and nvim, and refuses an unknown view', () => {
    expect(parseView('stream')).toBe('stream')
    expect(parseView(' term ')).toBe('terminal')
    expect(parseView('NVIM')).toBe('nvim')
    expect(parseView('browser')).toBeNull()
    expect(parseView('constructor')).toBeNull()
    expect(parseView('')).toBeNull()
  })

  test('asks the addressed box for the view and leaves the keyboard in the bar', async () => {
    const calls: unknown[] = []
    const bridge = { askView: async (...a: unknown[]) => void calls.push(a) } as unknown as CommandContext['bridge']
    const state = { mates: [{ id: 'c1' }, { id: 'c2' }] } as unknown as CommandContext['state']
    const view = allCommands().find((c) => c.name === 'view')!
    expect(await view.run('nvim', ctx({ bridge, state }))).toBeUndefined()
    expect(calls).toEqual([['c1', 'nvim', { keep: true }]])
    expect(await view.run('browser', ctx({ bridge, state }))).toEqual({ error: expect.stringContaining('/view browser?') })
    expect(await view.run('term', ctx({ bridge, state, targets: [] }))).toEqual({ error: expect.stringContaining('Address one mate') })
    expect(await view.run('term', ctx({ bridge, state, targets: ['c1', 'c2'] }))).toEqual({ error: expect.stringContaining('Address one mate') })
    expect(calls).toHaveLength(1)
    expect(view.complete!('n', ctx()).map((s) => s.value)).toEqual(['nvim'])
  })
})

describe('/branch', () => {
  test('groups folders by what happened and names the stale ones', async () => {
    const { branchNote } = await import('./commands-builtin.ts')
    expect(
      branchNote({
        branch: 'ttyl/x',
        repos: [
          { folder: 'api', outcome: 'created' },
          { folder: 'web', outcome: 'created', stale: true },
          { folder: 'infra', outcome: 'kept' },
        ],
      }),
    ).toBe("On ttyl/x in api, web (created); infra (kept). Couldn't fetch web: started from what was there.")
  })
})

describe('/host', () => {
  const host = () => allCommands().find((c) => c.name === 'host')!
  const hosts = [
    { id: 'linux-box', name: 'linux-box', online: true },
    { id: 'mac-mini', name: 'Mac mini', online: false },
  ]

  test('picks a peer by id or name, or here; refuses an offline one', async () => {
    let chosen = null as string | null
    const c = ctx({ hosts, hereName: 'studio', chooseHost: (id) => void (chosen = id) })
    expect(await host().run('linux-box', c)).toEqual({ note: 'The next new mate runs on linux-box.' })
    expect(chosen).toBe('linux-box')
    expect(await host().run('auto', c)).toEqual({ note: 'The next new mate runs on the least busy host.' })
    expect(chosen).toBe('auto')
    expect(await host().run('here', c)).toEqual({ note: 'The next new mate runs here.' })
    expect(chosen).toBe('')
    expect(await host().run('mac mini', c)).toEqual({ error: 'Mac mini is offline.' })
    expect((await host().run('nope', c)) as { error: string }).toHaveProperty('error')
    expect(host().complete!('', c).map((s) => s.value)).toEqual(['auto', 'here', 'linux-box', 'mac-mini'])
  })

  test('with one host it says how to add one', async () => {
    expect(((await host().run('x', ctx())) as { error: string }).error).toContain('Settings › Hosts')
  })
})
