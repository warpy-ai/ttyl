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
  /** What the daemon's current connection to this agent could read; older builds leave it out. */
  catalog?: AgentCatalogView
}

/** How fresh an agent's model list is, as the daemon read it. */
export type CatalogStatus = 'unknown' | 'fresh' | 'stale' | 'disconnected'
/** Where the list came from; everything but `built_in` is an advisory listing from the agent itself. */
export type CatalogSource = 'built_in' | 'claude_initialize' | 'codex_model_list' | 'cli' | 'acp_session' | 'acp_options'

/**
 * `AgentView.catalog`: what the daemon's live connection says about this
 * agent's models (crates/ttyl-api/src/api.rs). `revision` is shared by every
 * row and scoped to the daemon's epoch; the `agent_catalog` stream event
 * carries it so both pickers reload the one shared list once.
 */
export interface AgentCatalogView {
  revision: number
  status: CatalogStatus
  source: CatalogSource
  /** Whether the adapter named an identity for its current login. No account or credential ever reaches here. */
  account_known: boolean
  /** When this connection last read a whole list, in ms. */
  last_success_at?: number | null
  /** Fully qualified mate model ids this connection turned down. */
  unavailable_models: string[]
}

/** What a build that predates the catalog says, and what a row without one means: nothing known yet. */
export const NO_CATALOG: AgentCatalogView = { revision: 0, status: 'unknown', source: 'built_in', account_known: false, unavailable_models: [] }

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
/**
 * Which login the list in hand belongs to. A new daemon epoch, a dropped
 * connection or a provider sign-in or sign-out starts another one, and an
 * answer from an older one is thrown away rather than shown to this one.
 */
let generation = 0
/**
 * The catalog revision the list in hand was read at; revisions belong to one
 * epoch, so a new epoch starts over. Only a list that landed moves it, so a
 * read that fails leaves the revision it was for still worth asking for.
 */
let revision = -1
/** The revision a read is out for, so the same one doesn't fire several reads at once. */
let asked = -1
/** Reads in order, so two that overlap can't land older-last. */
let reads = 0
let applied = 0

/** Keeps ttyld's list; every picker and label reads it. */
export function setAgents(list: AgentView[]) {
  agents = list.map((a) => ({ ...a, effort: !!a.effort, models: a.models ?? [], catalog: a.catalog ? { ...NO_CATALOG, ...a.catalog, unavailable_models: a.catalog.unavailable_models ?? [] } : undefined }))
  revision = Math.max(revision, ...agents.map((a) => a.catalog?.revision ?? 0))
  for (const l of listeners) l()
}

/**
 * Asks ttyld again; when it can't answer, the last list stays. A read from a
 * login that has since gone, or one overtaken by a later read, is dropped
 * rather than shown: no picker ever draws a previous login's models.
 */
export function loadAgents(ttyld: { api<T>(method: string, path: string): Promise<T> }): Promise<void> {
  const mine = generation
  const seq = ++reads
  return ttyld.api<AgentView[]>('GET', '/v1/agents').then((l) => {
    if (mine !== generation || seq <= applied || !Array.isArray(l)) return
    applied = seq
    setAgents(l)
  }, () => {})
}

/** The daemon epoch the revisions in hand belong to. */
let epoch = ''

/**
 * Keeps the one shared list current for every picker: the `agent_catalog`
 * event when the daemon read the models again, a fresh read whenever ttyld
 * comes back, and a clean slate on a new daemon epoch. No picker calls a
 * provider itself.
 */
export function catalogSync(ttyld: {
  api<T>(method: string, path: string): Promise<T>
  onEvent(cb: (ev: { type: string; revision?: number; epoch?: string }) => void): () => void
  onConnection(cb: (connected: boolean) => void): () => void
}): () => void {
  const off = ttyld.onEvent((ev) => {
    if (ev.type === 'hello') {
      if (ev.epoch !== epoch) {
        epoch = ev.epoch ?? ''
        newGeneration()
      }
      void loadAgents(ttyld)
    } else if (ev.type === 'agent_catalog') {
      // The revision only moves once a list carrying it lands: a read that
      // fails leaves this one askable again, and a newer one never waits.
      const r = ev.revision ?? 0
      if (r <= revision || r <= asked) return
      asked = r
      void loadAgents(ttyld).finally(() => {
        if (asked === r) asked = -1
      })
    }
  })
  const offConnection = ttyld.onConnection((up) => {
    // A dropped connection may have cost a login: nothing still out can speak for what comes back.
    if (!up) newGeneration()
    else void loadAgents(ttyld)
  })
  return () => {
    off()
    offConnection()
  }
}

/**
 * A login ttyl can no longer vouch for: drop every read still out, forget the
 * revision, and clear the rows. The pickers would otherwise keep offering a
 * previous login's models, and keep taking picks from them, for as long as
 * the next read takes.
 */
function newGeneration() {
  generation++
  revision = -1
  asked = -1
  if (!agents.length) return
  agents = []
  for (const l of listeners) l()
}

/** Test seam: the shared store as a fresh window has it. */
export function resetAgentsForTests() {
  agents = []
  generation++
  revision = -1
  asked = -1
  applied = reads
  epoch = ''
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

/** What the daemon's connection to this agent could read, or nothing known at all. */
export const catalogOf = (agent: string, list: AgentView[] = agents): AgentCatalogView => list.find((a) => a.id === agent)?.catalog ?? NO_CATALOG

/**
 * Why this connection won't take this model, in the words ttyld holds the
 * dispatch with (`Agents::model_access`). A model the agent simply stopped
 * listing is not one of these: that leaves a saved choice unverified, not
 * held. `undefined` means nothing stands in its way.
 */
export function modelHoldIn(list: AgentView[], model: string | null | undefined): string | undefined {
  const { id } = agentOf(model)
  const agent = list.find((a) => a.id === id)
  if (!agent?.catalog) return undefined
  if (agent.catalog.status === 'disconnected') return t('Reconnect {agent} or choose another provider to send this request.', { agent: agent.label })
  if (model && agent.catalog.unavailable_models.includes(model))
    return t('The current {agent} connection denied {model}. Choose another model or the provider default to send this request.', { agent: agent.label, model: modelLabel(model) })
  return undefined
}

/** `modelHoldIn` over the shared list. */
export const modelHold = (model: string | null | undefined): string | undefined => modelHoldIn(agents, model)

/**
 * A saved or hand-typed model this connection no longer lists, with no
 * denial of its own: it still dispatches, ttyl just can't vouch for it.
 */
export function modelUnverifiedIn(list: AgentView[], model: string | null | undefined): boolean {
  if (!model) return false
  const { id } = agentOf(model)
  const agent = list.find((a) => a.id === id)
  if (!agent?.catalog || agent.catalog.source === 'built_in' || agent.catalog.status === 'unknown') return false
  return !agent.models.some((m) => m.id === model) && !modelHoldIn(list, model)
}

/**
 * What to say under a picker about how current its list is: nothing while a
 * connection is reading fine, the last good read when ttyl couldn't reach the
 * provider this time, and the reconnect when the login is gone.
 */
export function catalogNote(agent: AgentView | undefined): string | undefined {
  const c = agent?.catalog
  if (!c || !agent) return undefined
  if (c.status === 'disconnected') return t('{agent} is signed out here. Its models are the ones ttyl ships with until you sign in again.', { agent: agent.label })
  if (c.status !== 'stale') return undefined
  return c.last_success_at
    ? t("Couldn't read {agent}'s models just now. This is the list from {time}.", { agent: agent.label, time: new Date(c.last_success_at).toLocaleTimeString() })
    : t("Couldn't read {agent}'s models just now. This is the last list ttyl read.", { agent: agent.label })
}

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
