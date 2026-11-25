import { describe, expect, test } from 'bun:test'
import { allCommands, matchCommands, parseCommand, passthrough, registerSource, type CommandContext } from './commands.ts'
import { nextWorkspace } from './commands-builtin.ts'
import { parseEnvLines } from '../views/NewWorkspace.tsx'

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
  test('a line splits into name and arguments', () => {
    expect(parseCommand('/workspace create Heater app')).toEqual({ name: 'workspace', args: 'create Heater app' })
    expect(parseCommand('/pstack:unslop')).toEqual({ name: 'pstack:unslop', args: '' })
    expect(parseCommand('hello /there')).toBeNull()
    expect(parseCommand('/ nope')).toBeNull()
  })

  test('built-ins come first and keep their name', () => {
    const off = registerSource('plugins', () => [passthrough('workspace', 'shadow', 'plugins'), passthrough('pstack:unslop', 'Unslop', 'plugins')])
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

  test('/workspace create opens the form on the next free number', async () => {
    const ws = allCommands().find((c) => c.name === 'workspace')!
    const c = ctx({ workspaces: [1, 2, 4] })
    await ws.run('create Heater', c)
    expect(c.forms).toEqual([{ kind: 'workspace', n: 3, name: 'Heater' }])
    expect(ws.complete!('re', c).map((s) => s.value)).toEqual(['remove 2', 'remove 4'])
    expect(nextWorkspace([1, 2, 3, 4, 5, 6, 7, 8, 9])).toBeNull()
  })

  test('/workspace N switches to an existing workspace only', async () => {
    const ws = allCommands().find((c) => c.name === 'workspace')!
    const c = ctx()
    expect(await ws.run('2', c)).toEqual({ note: expect.stringContaining('workspace 2') })
    expect(c.active).toBe(2)
    expect(await ws.run('7', c)).toEqual({ error: expect.stringContaining('no workspace 7') })
  })
})

describe('environment lines', () => {
  test('KEY=value per line, comments and blanks skipped', () => {
    expect(parseEnvLines('API_BASE=http://x?a=b\n\n# note\nTOKEN = abc')).toEqual({ env: { API_BASE: 'http://x?a=b', TOKEN: 'abc' } })
    expect(parseEnvLines('oops').error).toContain('KEY=value')
  })
})
