// The browser demo's GET /v1/agents: a Mac with Claude Code, Codex, Gemini
// CLI, OpenCode, Cursor and Copilot, each answering with its own models
// the way ttyld reports them (crates/ttyld/src/agents.rs). The list is
// real-sized, over 30 models across six providers, with versions that share
// a family word, so the steer wheel is never checked on a toy list.

import type { AgentView } from './agents.ts'

const other = (id: string, label: string, maker: string, own: string, installed = false): AgentView => ({
  id,
  label,
  maker,
  installed,
  effort: false,
  models: [{ id, label: own, hint: 'its default model' }],
  keeps_history: true,
})

export const DEMO_AGENTS: AgentView[] = [
  {
    id: 'claude',
    label: 'Claude Code',
    maker: 'Anthropic',
    installed: true,
    effort: true,
    models: [
      { id: null, label: 'Default', hint: "the profile's model" },
      { id: 'opus', label: 'Opus 5.5', hint: 'Best for everyday, complex tasks', speed: 3, intelligence: 4 },
      { id: 'fable', label: 'Fable 5.2', hint: 'Most capable for your hardest and longest-running tasks', speed: 2, intelligence: 5 },
      { id: 'sonnet', label: 'Sonnet 5.5', hint: 'Efficient for routine tasks', speed: 4, intelligence: 3 },
      { id: 'haiku', label: 'Haiku 5.5', hint: 'Fastest for quick answers', speed: 5, intelligence: 2 },
      { id: 'claude-opus-4-7', label: 'Opus 4.7', hint: 'The previous Opus' },
      { id: 'claude-opus-4-6', label: 'Opus', hint: 'An older Opus' },
      { id: 'claude-sonnet-4-5', label: 'Sonnet', hint: 'The previous Sonnet' },
      { id: 'claude-haiku-4-5-20251001', label: 'Haiku 4.5', hint: 'The previous Haiku' },
    ],
  },
  {
    id: 'codex',
    label: 'Codex',
    maker: 'OpenAI',
    installed: true,
    effort: true,
    models: [
      { id: 'codex', label: 'Codex', hint: 'its default model' },
      { id: 'codex/gpt-5.5', label: 'GPT-5.5', hint: 'Latest frontier agentic coding model', speed: 3, intelligence: 4 },
      { id: 'codex/gpt-5.5-codex-mini', label: 'GPT-5.5 Codex Mini', hint: 'Cheaper, faster, less capable', speed: 5, intelligence: 2 },
      { id: 'codex/gpt-5.4', label: 'GPT-5.4', hint: 'The previous frontier model' },
      { id: 'codex/gpt-5.3-codex', label: 'GPT-5.3 Codex', hint: 'An older coding model' },
    ],
  },
  { ...other('antigravity', 'Antigravity', 'Google', 'Antigravity'), router: false },
  {
    ...other('gemini', 'Gemini CLI', 'Google', 'Gemini', true),
    models: [
      { id: 'gemini', label: 'Gemini', hint: 'its default model' },
      { id: 'gemini/auto', label: 'Auto', hint: 'Let Gemini CLI decide the best model for the task' },
      { id: 'gemini/gemini-2.5-pro', label: 'gemini-2.5-pro', hint: '' },
      { id: 'gemini/gemini-3-flash-preview', label: 'gemini-3-flash-preview', hint: '' },
      { id: 'gemini/gemini-3-pro-preview', label: 'gemini-3-pro-preview', hint: '' },
      { id: 'gemini/gemini-2.5-flash', label: 'gemini-2.5-flash', hint: '' },
    ],
  },
  {
    ...other('opencode', 'OpenCode', 'SST', 'OpenCode', true),
    models: [
      { id: 'opencode', label: 'OpenCode', hint: 'its configured model' },
      { id: 'opencode/anthropic/claude-sonnet-4-5', label: 'Claude Sonnet 4.5', hint: '' },
      { id: 'opencode/openai/gpt-5.4', label: 'GPT-5.4', hint: '' },
      { id: 'opencode/opencode/grok-code', label: 'Grok Code Fast 1', hint: '' },
    ],
  },
  {
    ...other('cursor', 'Cursor', 'Anysphere', 'Cursor', true),
    models: [
      { id: 'cursor', label: 'Cursor', hint: 'its default model' },
      { id: 'cursor/auto', label: 'Auto', hint: '' },
      { id: 'cursor/composer-1', label: 'Composer 1', hint: '' },
      { id: 'cursor/sonnet-4.5', label: 'Sonnet 4.5', hint: '' },
      { id: 'cursor/gpt-5.5', label: 'GPT-5.5', hint: '' },
    ],
  },
  {
    ...other('copilot', 'GitHub Copilot', 'GitHub', 'Copilot', true),
    models: [
      { id: 'copilot', label: 'Copilot', hint: 'its default model' },
      { id: 'copilot/claude-sonnet-4.5', label: 'Claude Sonnet 4.5', hint: '' },
      { id: 'copilot/gpt-5', label: 'GPT-5', hint: '' },
      { id: 'copilot/gemini-2.5-pro', label: 'Gemini 2.5 Pro', hint: '' },
    ],
  },
  { ...other('goose', 'Goose', 'Block', 'Goose'), models: [{ id: 'goose', label: 'Goose', hint: 'its configured model' }] },
  other('qwen', 'Qwen Code', 'Alibaba', 'Qwen'),
  other('kimi', 'Kimi Code', 'Moonshot AI', 'Kimi'),
]
