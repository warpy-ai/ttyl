import { beforeEach, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { AGENT_ICONS } from './agent-icons.ts'
import { agentOf, modelLabel, offeredAgents, railModel, runningLabel, say, setAgents } from './agents.ts'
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
