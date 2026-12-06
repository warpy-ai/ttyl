import { afterAll, expect, test } from 'bun:test'
import { claudeCommands, FALLBACK } from './commands-claude.ts'
import { platform, setPlatformForTests } from './keys.ts'

// A Mac's keys and labels: lib/keys.test.ts covers every platform.
const desktop = platform
setPlatformForTests('mac')
afterAll(() => setPlatformForTests(desktop))

test('falls back to the common commands until a session reports its own', () => {
  expect(claudeCommands([]).map((c) => c.name)).toEqual(['goal', 'compact', 'context'])
  expect(FALLBACK).toContain('goal')
})

test('every open mate counts; plugin, terminal-only and ttyl-owned ones are left out', () => {
  const names = claudeCommands([
    { commands: ['compact', 'model', 'review', 'pstack:unslop', 'zeta'] },
    { commands: ['goal', 'login', 'compact'] },
  ]).map((c) => c.name)
  expect(names).toEqual(['goal', 'compact', 'review', 'zeta'])
})

test('a command needs a mate to go to', async () => {
  const [goal] = claudeCommands([{ commands: ['goal'] }])
  const sent: string[] = []
  const ctx = { targets: [], send: async (t: string) => void sent.push(t) } as never
  expect(await goal!.run('tests pass', ctx)).toEqual({ error: 'Pick a mate for /goal first: @name or ⌘number.' })
  const ctx2 = { targets: ['c1'], send: async (t: string) => void sent.push(t) } as never
  await goal!.run('all tests in packages/api pass', ctx2)
  expect(sent).toEqual(['/goal all tests in packages/api pass'])
})
