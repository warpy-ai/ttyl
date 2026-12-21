// The agents a mate can run on and their models, as ttyld lists them
// (GET /v1/agents, from crates/ttyld/src/agents.rs). A mate's model names
// its agent: `opus` is Claude, `codex` is Codex on its default model,
// `codex/gpt-5.5` is Codex on that model.

import { useSyncExternalStore } from 'react'
import { t } from './i18n/index.ts'

/** What ttyld says about each agent. */
export interface AgentView {
  id: string
  label: string
  maker: string
  installed: boolean
  /** Whether the effort setting reaches it. */
  effort: boolean
  /** Its own default first; what it said when ttyld last asked, else ttyl's defaults. */
  models: ModelView[]
  /** A quick call (the router's, a consult) leaves a session in its own history. */
  keeps_history?: boolean
  /** Whether ttyl may use this agent for internal router and classifier quick calls. */
  router?: boolean
}

export interface ModelView {
  /** A mate's whole model; `null` is Claude on the profile's model. */
  id: string | null
  label: string
  hint: string
  /** The picker's meters, 1 to 5, for a model ttyl knows. */
  speed?: number
  intelligence?: number
}

let agents: AgentView[] = []
const listeners = new Set<() => void>()

/** Keeps ttyld's list; every picker and label reads it. */
export function setAgents(list: AgentView[]) {
  agents = list.map((a) => ({ ...a, effort: !!a.effort, models: a.models ?? [] }))
  for (const l of listeners) l()
}

/** Asks ttyld again; when it can't answer, the last list stays. */
export function loadAgents(ttyld: { api<T>(method: string, path: string): Promise<T> }): Promise<void> {
  return ttyld.api<AgentView[]>('GET', '/v1/agents').then((l) => {
    if (Array.isArray(l)) setAgents(l)
  }, () => {})
}

const subscribe = (l: () => void) => {
  listeners.add(l)
  return () => listeners.delete(l)
}

/** ttyld's list, re-rendering when it changes. */
export const useAgents = (): AgentView[] => useSyncExternalStore(subscribe, () => agents)

export const agentView = (id: string): AgentView | undefined => agents.find((a) => a.id === id)

/** The agents to offer, each once: what this Mac has, Claude always, and `current` even when it is gone. */
export const offeredAgents = (list: AgentView[] = agents, current?: string): AgentView[] => list.filter((a) => a.installed || a.id === 'claude' || a.id === current)

/** The agents ttyl may use for internal router and classifier quick calls. */
export const routerAgents = (list: AgentView[] = agents): AgentView[] => list.filter((a) => a.router !== false)

/** Why an installed agent can appear in mate pickers but not for the Captain. */
export function routerAgentNotice(list: AgentView[]): string | undefined {
  const names = list.filter((a) => a.installed && a.router === false).map((a) => a.label)
  if (names.length) return t('The Captain needs quick calls. {names} can run mates only.', { names: names.join(', ') })
}

/** ttyld's own labels and hints in the page's language; an agent's own words stay as it said them. */
const BUILT_IN: Record<string, string> = {
  Default: t('Default'),
  "the profile's model": t("the profile's model"),
  'most capable': t('most capable'),
  'fast and capable': t('fast and capable'),
  'its default model': t('its default model'),
  'its configured model': t('its configured model'),
}
export const say = (s: string): string => BUILT_IN[s] ?? s

/** The agent a model runs on, and the agent's own model if one is named. */
export function agentOf(model: string | null | undefined): { id: string; model: string | null } {
  const m = (model ?? '').trim()
  const slash = m.indexOf('/')
  const head = slash >= 0 ? m.slice(0, slash) : m
  // ttyld only takes `agent/model` for an agent it knows.
  if (head !== 'claude' && (slash > 0 || agents.some((a) => a.id === head))) return { id: head, model: slash >= 0 ? m.slice(slash + 1) || null : null }
  return { id: 'claude', model: m || null }
}

/** The name shown for a model: `Opus 5.5`, `Codex`, `Codex · gpt-5.5`, `claude-opus-5-5`. */
/** A Claude model id as the footer names it: `claude-opus-5-5` is `Opus 5.5`,
 *  `claude-haiku-4-5-20251001` is `Haiku 4.5`. Anything else comes back as it is. */
export function runningLabel(id: string): string {
  const m = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?(?:\[.*\])?$/.exec(id)
  if (!m) return id
  const family = m[1]!.charAt(0).toUpperCase() + m[1]!.slice(1)
  return `${family} ${m[2]}${m[3] ? `.${m[3]}` : ''}`
}

export function modelLabel(id: string | null | undefined): string {
  const { id: agent, model } = agentOf(id)
  const a = agentView(agent)
  const known = a?.models.find((m) => m.id === (id ?? null))
  if (agent === 'claude') return known ? say(known.label) : (id ?? t('Default'))
  const name = a?.models[0]?.label ?? a?.label ?? agent
  if (!model) return name
  return `${name} · ${known?.label ?? model}`
}

/** `gemini-3` read as a name: `Gemini 3`. */
const words = (id: string) => id.replace(/[-_]+/g, ' ').replace(/\b[a-z]/g, (c) => c.toUpperCase())

/** A mate's model as the Router only rail words it: `Opus 5.5` for what it runs now, `GPT-5.5 · Codex`, `Gemini 3 · ACP`, with its family for the dot. */
export function railModel(m: { model?: string | null; model_running?: string | null }): { name: string; family: 'claude' | 'codex' | 'acp' } | null {
  const id = m.model_running || m.model
  if (!id) return null
  const { id: agent, model } = agentOf(id)
  if (agent === 'claude') return { name: m.model_running ? runningLabel(m.model_running) : modelLabel(id), family: 'claude' }
  const a = agentView(agent)
  const name = model ? (a?.models.find((x) => x.id === id)?.label ?? words(model)) : (a?.models[0]?.label ?? a?.label ?? agent)
  return { name: `${name} · ${agent === 'codex' ? 'Codex' : 'ACP'}`, family: agent === 'codex' ? 'codex' : 'acp' }
}
