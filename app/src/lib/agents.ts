// The agents a mate can run on (docs/SPEC.md, "Other agents"). A mate's
// model names its agent: `opus` is Claude, `codex` is Codex on its default
// model, `codex/gpt-5.5` is Codex on that model. Mirrors
// channel/src/agents.ts and crates/ttyld/src/agents.rs.

import { t } from './i18n/index.ts'

export interface AgentInfo {
  id: string
  label: string
  maker: string
  /** Models the picker offers; `null` is the agent's own default. */
  models: { id: string | null; label: string; hint: string }[]
  /** Whether the effort setting reaches it. */
  effort: boolean
}

export const AGENTS: AgentInfo[] = [
  {
    id: 'claude',
    label: 'Claude',
    maker: 'Anthropic',
    effort: true,
    models: [
      { id: null, label: t('Default'), hint: t("the profile's model") },
      { id: 'opus', label: 'Opus', hint: t('most capable') },
      { id: 'sonnet', label: 'Sonnet', hint: t('fast and capable') },
      { id: 'haiku', label: 'Haiku', hint: 'fastest' },
    ],
  },
  { id: 'codex', label: 'Codex', maker: 'OpenAI', effort: true, models: [{ id: 'codex', label: 'Codex', hint: t('its default model') }] },
  { id: 'antigravity', label: 'Antigravity', maker: 'Google', effort: false, models: [{ id: 'antigravity', label: 'Antigravity', hint: t('its default model') }] },
  { id: 'gemini', label: 'Gemini CLI', maker: 'Google', effort: false, models: [{ id: 'gemini', label: 'Gemini', hint: t('its default model') }] },
  { id: 'opencode', label: 'OpenCode', maker: 'SST', effort: false, models: [{ id: 'opencode', label: 'OpenCode', hint: t('its configured model') }] },
  { id: 'cursor', label: 'Cursor', maker: 'Anysphere', effort: false, models: [{ id: 'cursor', label: 'Cursor', hint: t('its default model') }] },
  { id: 'copilot', label: 'GitHub Copilot', maker: 'GitHub', effort: false, models: [{ id: 'copilot', label: 'Copilot', hint: t('its default model') }] },
  { id: 'goose', label: 'Goose', maker: 'Block', effort: false, models: [{ id: 'goose', label: 'Goose', hint: t('its configured model') }] },
  { id: 'qwen', label: 'Qwen Code', maker: 'Alibaba', effort: false, models: [{ id: 'qwen', label: 'Qwen', hint: t('its default model') }] },
  { id: 'kimi', label: 'Kimi Code', maker: 'Moonshot AI', effort: false, models: [{ id: 'kimi', label: 'Kimi', hint: t('its default model') }] },
]

/** What ttyld says about each agent (GET /v1/agents). */
export interface AgentView {
  id: string
  label: string
  maker: string
  installed: boolean
}

export const agentInfo = (id: string): AgentInfo => AGENTS.find((a) => a.id === id) ?? AGENTS[0]

/** The agent a model runs on, and the agent's own model id if one is named. */
export function agentOf(model: string | null | undefined): { agent: AgentInfo; model: string | null } {
  const m = (model ?? '').trim()
  const slash = m.indexOf('/')
  const head = slash >= 0 ? m.slice(0, slash) : m
  const agent = AGENTS.find((a) => a.id === head)
  if (!agent || agent.id === 'claude') return { agent: AGENTS[0], model: m || null }
  return { agent, model: slash >= 0 ? m.slice(slash + 1) || null : null }
}

/** The name shown for a model: `Opus`, `Codex`, `Codex · gpt-5.5`, `claude-opus-5-5`. */
export function modelLabel(id: string | null | undefined): string {
  const { agent, model } = agentOf(id)
  if (agent.id !== 'claude') return model ? `${agent.models[0].label} · ${model}` : agent.models[0].label
  return agent.models.find((m) => m.id === (id ?? null))?.label ?? id ?? 'Default'
}
