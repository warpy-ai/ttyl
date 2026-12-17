// The browser demo's GET /v1/agents: a Mac with Claude Code, Codex and
// Gemini CLI, each answering with its own models the way ttyld reports
// them (crates/ttyld/src/agents.rs).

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
    ],
  },
  { ...other('opencode', 'OpenCode', 'SST', 'OpenCode'), models: [{ id: 'opencode', label: 'OpenCode', hint: 'its configured model' }] },
  other('cursor', 'Cursor', 'Anysphere', 'Cursor'),
  other('copilot', 'GitHub Copilot', 'GitHub', 'Copilot'),
  { ...other('goose', 'Goose', 'Block', 'Goose'), models: [{ id: 'goose', label: 'Goose', hint: 'its configured model' }] },
  other('qwen', 'Qwen Code', 'Alibaba', 'Qwen'),
  other('kimi', 'Kimi Code', 'Moonshot AI', 'Kimi'),
]
