import { expect, test } from 'bun:test'
import { AGENT_ICONS } from './agent-icons.ts'
import { AGENTS, agentOf, modelLabel } from './agents.ts'

test('a model names its agent', () => {
  expect(agentOf('opus').agent.id).toBe('claude')
  expect(agentOf(null).agent.id).toBe('claude')
  expect(agentOf('codex')).toEqual({ agent: AGENTS[1], model: null })
  expect(agentOf('codex/gpt-5.5').model).toBe('gpt-5.5')
  expect(agentOf('claude-opus-5-5').agent.id).toBe('claude')
})

test('labels', () => {
  expect(modelLabel(null)).toBe('Default')
  expect(modelLabel('opus')).toBe('Opus')
  expect(modelLabel('codex')).toBe('Codex')
  expect(modelLabel('codex/gpt-5.5')).toBe('Codex · gpt-5.5')
  expect(modelLabel('gemini')).toBe('Gemini')
})

test('every agent has its icon', () => {
  for (const a of AGENTS) expect(AGENT_ICONS[a.id]).toContain('<svg')
})
