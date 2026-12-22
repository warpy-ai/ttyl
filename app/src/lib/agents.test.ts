import { beforeEach, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { AGENT_ICONS } from './agent-icons.ts'
import { agentOf, agentView, catalogNote, catalogSync, modelHoldIn, modelLabel, modelUnverifiedIn, NO_CATALOG, offeredAgents, railModel, resetAgentsForTests, runningLabel, say, setAgents, type AgentCatalogView, type AgentView } from './agents.ts'
import { parseHelper } from './commands-builtin.ts'
import { DEMO_AGENTS } from './demo-agents.ts'

beforeEach(() => setAgents(DEMO_AGENTS))

test('a model names its agent', () => {
  expect(agentOf('opus')).toEqual({ id: 'claude', model: 'opus' })
  expect(agentOf(null)).toEqual({ id: 'claude', model: null })
  expect(agentOf('codex')).toEqual({ id: 'codex', model: null })
  expect(agentOf('codex/gpt-5.5').model).toBe('gpt-5.5')
  expect(agentOf('opencode/anthropic/claude-x')).toEqual({ id: 'opencode', model: 'anthropic/claude-x' })
  expect(agentOf('claude-opus-5-5').id).toBe('claude')
})

test('labels come from what the agent said', () => {
  expect(modelLabel(null)).toBe('Default')
  expect(modelLabel('opus')).toBe('Opus 5.5')
  expect(modelLabel('claude-opus-4-1')).toBe('claude-opus-4-1')
  expect(modelLabel('codex')).toBe('Codex')
  expect(modelLabel('codex/gpt-5.5')).toBe('Codex · GPT-5.5')
  expect(modelLabel('codex/o9')).toBe('Codex · o9')
  expect(modelLabel('gemini')).toBe('Gemini')
  expect(say('its default model')).toBe('its default model')
})

test('only agents this Mac has are offered, Claude always', () => {
  setAgents(DEMO_AGENTS.map((a) => ({ ...a, installed: a.id === 'gemini' })))
  expect(offeredAgents().map((a) => a.id)).toEqual(['claude', 'gemini'])
})

test('a helper takes a model an agent offers, or any under an agent', () => {
  expect(parseHelper('opus fix the tests')).toEqual({ model: 'opus', task: 'fix the tests' })
  expect(parseHelper('gemini/gemini-2.5-pro look')).toEqual({ model: 'gemini/gemini-2.5-pro', task: 'look' })
  expect(parseHelper('codex/Some-Model look')).toEqual({ model: 'codex/Some-Model', task: 'look' })
  expect(parseHelper('fix the tests')).toEqual({ task: 'fix the tests' })
})

test("every agent in ttyld's table has its mark", () => {
  const source = readFileSync(join(import.meta.dir, '../../../crates/ttyld/src/agents.rs'), 'utf8')
  const table = source.slice(source.indexOf('pub const AGENTS: &[Agent] = &['), source.indexOf('\n];', source.indexOf('pub const AGENTS')))
  const ids = [...table.matchAll(/^ {8}id: "([a-z]+)",$/gm)].map((m) => m[1]!)
  expect(ids).toEqual(DEMO_AGENTS.map((a) => a.id))
  for (const id of ids) expect(AGENT_ICONS[id]).toContain('<svg')
})

test('the footer names the model a session reports', () => {
  expect(runningLabel('claude-opus-5-5')).toBe('Opus 5.5')
  expect(runningLabel('claude-haiku-4-5-20251001')).toBe('Haiku 4.5')
  expect(runningLabel('claude-fable-5')).toBe('Fable 5')
  expect(runningLabel('gpt-9')).toBe('gpt-9')
})

test('railModel names a Gemini model by its words', () => {
  expect(railModel({ model: 'gemini/gemini-3' })?.name).toBe('Gemini 3 · ACP')
})

// The account-scoped catalog (crates/ttyl-api/src/api.rs `AgentCatalogView`):
// one shared list for every picker, reloaded by revision, and what it says
// about a model this login turned down or no longer lists.

/** A ttyld whose answer and stream we drive by hand. */
function fakeTtyld(list: AgentView[] = []) {
  const gets: string[] = []
  const events: ((ev: { type: string; revision?: number; epoch?: string }) => void)[] = []
  const conns: ((up: boolean) => void)[] = []
  let answer = list
  /** While set, a read waits here until `land`. */
  let waiting: ((l: AgentView[]) => void) | null = null
  let stalls = false
  let rejects = false
  return {
    gets,
    answers: (l: AgentView[]) => (answer = l),
    /** The next read hangs, as one over a connection about to drop does. */
    stall: () => (stalls = true),
    /** The next read rejects, as a daemon that can't answer makes it. */
    fails: () => (rejects = true),
    land: (l: AgentView[]) => (waiting?.(l), (waiting = null), (stalls = false)),
    api<T>(_method: string, path: string): Promise<T> {
      gets.push(path)
      if (rejects) {
        rejects = false
        return Promise.reject(new Error("ttyld didn't answer"))
      }
      if (stalls) return new Promise<T>((ok) => (waiting = (l) => ok(l as T)))
      return Promise.resolve(answer as T)
    },
    onEvent: (cb: (ev: { type: string; revision?: number; epoch?: string }) => void) => (events.push(cb), () => events.splice(events.indexOf(cb), 1)),
    onConnection: (cb: (up: boolean) => void) => (conns.push(cb), () => conns.splice(conns.indexOf(cb), 1)),
    event: (ev: { type: string; revision?: number; epoch?: string }) => events.forEach((f) => f(ev)),
    connection: (up: boolean) => conns.forEach((f) => f(up)),
  }
}

const withCatalog = (over: Partial<AgentCatalogView> = {}): AgentView[] => [
  { id: 'claude', label: 'Claude Code', maker: 'Anthropic', installed: true, effort: true, models: [{ id: null, label: 'Default', hint: '' }, { id: 'opus', label: 'Opus 5.5', hint: '' }], catalog: { ...NO_CATALOG, status: 'fresh', source: 'claude_initialize', account_known: true, revision: 7, ...over } },
]

test('one revision reloads the shared list once, an older one not at all', async () => {
  resetAgentsForTests()
  const ttyld = fakeTtyld(withCatalog())
  const stop = catalogSync(ttyld)
  ttyld.event({ type: 'agent_catalog', revision: 7 })
  await Promise.resolve()
  await Promise.resolve()
  expect(ttyld.gets).toEqual(['/v1/agents'])
  // The same revision again is the list already in hand: no provider work.
  ttyld.event({ type: 'agent_catalog', revision: 7 })
  ttyld.event({ type: 'agent_catalog', revision: 6 })
  expect(ttyld.gets.length).toBe(1)
  ttyld.answers(withCatalog({ revision: 8 }))
  ttyld.event({ type: 'agent_catalog', revision: 8 })
  await Promise.resolve()
  expect(ttyld.gets.length).toBe(2)
  stop()
})

test('a list still in the air when the connection drops is thrown away', async () => {
  resetAgentsForTests()
  const ttyld = fakeTtyld()
  ttyld.stall()
  const stop = catalogSync(ttyld)
  ttyld.event({ type: 'agent_catalog', revision: 3 })
  ttyld.connection(false)
  ttyld.land(withCatalog())
  await Promise.resolve()
  await Promise.resolve()
  // That answer spoke for the login that just went: the pickers keep nothing from it.
  expect(agentView('claude')).toBeUndefined()
  stop()
})

test('a new daemon epoch starts the revisions over', async () => {
  resetAgentsForTests()
  const ttyld = fakeTtyld(withCatalog({ revision: 5 }))
  const stop = catalogSync(ttyld)
  ttyld.event({ type: 'hello', epoch: 'e1' })
  await Promise.resolve()
  await Promise.resolve()
  expect(ttyld.gets.length).toBe(1)
  // A restarted daemon counts from its own start, so its low revisions are
  // news, not the old epoch's history.
  ttyld.answers(withCatalog({ revision: 1 }))
  ttyld.event({ type: 'hello', epoch: 'e2' })
  await Promise.resolve()
  await Promise.resolve()
  expect(ttyld.gets.length).toBe(2)
  ttyld.answers(withCatalog({ revision: 2 }))
  ttyld.event({ type: 'agent_catalog', revision: 2 })
  await Promise.resolve()
  expect(ttyld.gets.length).toBe(3)
  stop()
})

test('a denied model and a signed-out provider hold the next send', () => {
  const denied = withCatalog({ unavailable_models: ['opus'] })
  expect(modelHoldIn(denied, 'opus')).toContain('denied')
  expect(modelHoldIn(denied, null)).toBeUndefined()
  const gone = withCatalog({ status: 'disconnected' })
  // Signed out holds the provider's default too, as ttyld's own check does.
  expect(modelHoldIn(gone, null)).toContain('Reconnect')
  expect(modelHoldIn(gone, 'opus')).toContain('Reconnect')
  // A build with no catalog holds nothing.
  expect(modelHoldIn(DEMO_AGENTS, 'opus')).toBeUndefined()
})

test('a model this login stopped listing stays, unverified, not held', () => {
  const list = withCatalog()
  expect(modelUnverifiedIn(list, 'claude-opus-4-1')).toBe(true)
  expect(modelUnverifiedIn(list, 'opus')).toBe(false)
  // Nothing was read, so nothing is missing from anything.
  expect(modelUnverifiedIn(withCatalog({ status: 'unknown', source: 'built_in' }), 'claude-opus-4-1')).toBe(false)
  // A denial is a hold, not an omission.
  expect(modelUnverifiedIn(withCatalog({ unavailable_models: ['claude-opus-4-1'] }), 'claude-opus-4-1')).toBe(false)
})

test('the picker says how old a list is only when that matters', () => {
  expect(catalogNote(withCatalog()[0])).toBeUndefined()
  expect(catalogNote(withCatalog({ status: 'stale', last_success_at: Date.UTC(2026, 0, 2, 3, 4) })[0])).toContain('Claude Code')
  expect(catalogNote(withCatalog({ status: 'stale' })[0])).toContain('last list')
  expect(catalogNote(withCatalog({ status: 'disconnected' })[0])).toContain('signed out')
})

test('a login ttyl can no longer vouch for leaves no rows behind, even while the next read hangs', async () => {
  resetAgentsForTests()
  const ttyld = fakeTtyld(withCatalog())
  const stop = catalogSync(ttyld)
  ttyld.event({ type: 'hello', epoch: 'e1' })
  await Promise.resolve()
  await Promise.resolve()
  expect(agentView('claude')?.models.length).toBe(2)
  // The socket drops and the read that follows never lands: the pickers must
  // not go on offering, or taking picks from, the login that just went.
  ttyld.stall()
  ttyld.connection(false)
  expect(agentView('claude')).toBeUndefined()
  expect(offeredAgents()).toEqual([])
  ttyld.connection(true)
  expect(agentView('claude')).toBeUndefined()
  ttyld.land(withCatalog())
  await Promise.resolve()
  await Promise.resolve()
  expect(agentView('claude')?.models.length).toBe(2)
  stop()
})

test('a new daemon epoch clears the old one entirely, not just its revisions', async () => {
  resetAgentsForTests()
  const ttyld = fakeTtyld(withCatalog())
  const stop = catalogSync(ttyld)
  ttyld.event({ type: 'hello', epoch: 'e1' })
  await Promise.resolve()
  await Promise.resolve()
  expect(agentView('claude')).toBeDefined()
  ttyld.stall()
  ttyld.event({ type: 'hello', epoch: 'e2' })
  expect(agentView('claude')).toBeUndefined()
  ttyld.land(withCatalog())
  stop()
})

test('a read that fails leaves its revision worth asking for, and never blocks a newer one', async () => {
  resetAgentsForTests()
  const ttyld = fakeTtyld(withCatalog({ revision: 9 }))
  const stop = catalogSync(ttyld)
  ttyld.fails()
  ttyld.event({ type: 'agent_catalog', revision: 9 })
  await Promise.resolve()
  await Promise.resolve()
  expect(ttyld.gets.length).toBe(1)
  expect(agentView('claude')).toBeUndefined()
  // ttyld sends the same revision again: the list never landed, so ask again.
  ttyld.event({ type: 'agent_catalog', revision: 9 })
  await Promise.resolve()
  await Promise.resolve()
  expect(ttyld.gets.length).toBe(2)
  expect(agentView('claude')?.catalog?.revision).toBe(9)
  // And now that it landed, the same revision is the list in hand.
  ttyld.event({ type: 'agent_catalog', revision: 9 })
  expect(ttyld.gets.length).toBe(2)
  stop()
})

test('a newer revision reads while an older read is still out', async () => {
  resetAgentsForTests()
  const ttyld = fakeTtyld(withCatalog({ revision: 4 }))
  const stop = catalogSync(ttyld)
  ttyld.stall()
  ttyld.event({ type: 'agent_catalog', revision: 4 })
  expect(ttyld.gets.length).toBe(1)
  // The same revision again waits on the read already out.
  ttyld.event({ type: 'agent_catalog', revision: 4 })
  expect(ttyld.gets.length).toBe(1)
  ttyld.event({ type: 'agent_catalog', revision: 5 })
  expect(ttyld.gets.length).toBe(2)
  ttyld.land(withCatalog({ revision: 5 }))
  stop()
})
