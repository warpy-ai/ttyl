import { describe, expect, test } from 'bun:test'
import { modelPick, pickModel } from './InlineComposer.tsx'

describe('the Captain pick (#1012)', () => {
  test('a model round-trips through the pick as a mate names it', () => {
    for (const m of ['haiku', 'claude-opus-5-5', 'codex/gpt-6.2-sol', 'gemini/gemini-3.5-flash-lite', 'opencode/anthropic/claude-sonnet-4']) {
      expect(pickModel(modelPick(m))).toBe(m)
    }
    expect(modelPick(null)).toBeNull()
    expect(pickModel(null)).toBeNull()
  })

  test('a pick ttyld stored qualified, or a bare one, reads the same and is never double-prefixed', () => {
    expect(pickModel({ agent: 'codex', model: 'codex/gpt-6.2-sol' })).toBe('codex/gpt-6.2-sol')
    expect(pickModel({ agent: 'codex', model: 'gpt-6.2-sol' })).toBe('codex/gpt-6.2-sol')
    expect(pickModel({ agent: 'opencode', model: 'opencode/anthropic/claude-sonnet-4' })).toBe('opencode/anthropic/claude-sonnet-4')
    expect(pickModel({ agent: 'codex', model: null })).toBe('codex')
  })

  test('a qualified model is sent whole, under its agent', () => {
    expect(modelPick('codex/gpt-6.2-sol')).toEqual({ agent: 'codex', model: 'codex/gpt-6.2-sol' })
  })
})
