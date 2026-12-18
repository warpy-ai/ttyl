// The slash commands ttyl ships with (docs/DESIGN.md, "Slash commands").

import { agentOf, agentView, modelLabel, offeredAgents, say } from './agents.ts'
import type { PaneView } from './bridge.ts'
import { registerSource, type ArgSuggestion, type SlashCommand } from './commands.ts'
import type { PermissionMode } from './types.ts'
import { t, tn } from './i18n/index.ts'
import { keyLabel } from './keys.ts'
import { renameMate } from './names.ts'

export { modelLabel }

/** Effort levels; `null` is the model's default. */
export const EFFORTS: { id: string | null; label: string; hint: string }[] = [
  { id: null, label: t('Auto'), hint: t("the model's own") },
  { id: 'low', label: t('Low'), hint: t('quick answers') },
  { id: 'medium', label: t('Medium'), hint: '' },
  { id: 'high', label: t('High'), hint: t('thinks harder') },
  { id: 'xhigh', label: t('Extra high'), hint: '' },
  { id: 'max', label: t('Max'), hint: t('slowest, deepest') },
]

/** What a mate may do without asking. Full access is not offered. */
export const MODES: { id: PermissionMode; label: string; hint: string }[] = [
  { id: 'ask', label: t('Ask first'), hint: t('asks before edits and commands') },
  { id: 'accept_edits', label: t('Accept edits'), hint: t('edits files, asks before commands') },
  { id: 'plan', label: t('Plan only'), hint: t('reads and plans, changes nothing') },
  { id: 'auto', label: t('Auto'), hint: t('allows safe actions, asks about the rest') },
]

/** The bar's model button: `Opus`, `Opus · high`, `Opus · plan`. */
export function settingsLabel(model: string | null | undefined, effort?: string | null, mode?: PermissionMode): string {
  const parts = [modelLabel(model)]
  if (effort) parts.push(effort)
  if (mode && mode !== 'ask') parts.push(MODES.find((m) => m.id === mode)!.label.toLowerCase())
  return parts.join(' · ')
}


const workspace: SlashCommand = {
  name: 'workspace',
  description: t('Create, remove, open or switch workspaces'),
  usage: 'create | remove <n> | <n>',
  source: 'builtin',
  complete(args, ctx) {
    const [verb = '', rest = ''] = args.split(/\s+/, 2)
    const out: ArgSuggestion[] = []
    const others = ctx.workspaces.filter((n) => n !== 1)
    if (!args.includes(' ')) {
      out.push({ value: 'create ', label: 'create', hint: t('a new workspace, with its settings') })
      for (const n of others) out.push({ value: `remove ${n}`, label: `remove ${n}`, hint: t('its mates move to 1') })
      out.push({ value: 'settings', label: 'settings', hint: t("workspace {n}'s settings", { n: ctx.active }) })
      for (const n of ctx.workspaces) if (n !== ctx.active) out.push({ value: String(n), label: String(n), hint: t('switch to it') })
      return out.filter((o) => o.value.startsWith(verb.toLowerCase()))
    }
    if (verb === 'remove') return others.filter((n) => String(n).startsWith(rest)).map((n) => ({ value: `remove ${n}`, label: `remove ${n}`, hint: t('its mates move to 1') }))
    if (verb === 'settings') return ctx.workspaces.filter((n) => String(n).startsWith(rest)).map((n) => ({ value: `settings ${n}`, label: `settings ${n}` }))
    return out
  },
  async run(args, ctx) {
    const [verb = '', ...rest] = args.split(/\s+/).filter(Boolean)
    const arg = rest.join(' ')
    if (!verb || verb === 'create' || verb === 'new' || verb === 'add') {
      // ttyld picks the number when the form saves.
      ctx.openForm({ kind: 'workspace', name: arg || undefined })
      return
    }
    if (verb === 'remove' || verb === 'delete' || verb === 'rm') {
      const n = Number(arg)
      if (!n) return { error: t('Which one? /workspace remove <n>') }
      if (!ctx.workspaces.includes(n)) return { error: t("There's no workspace {n}.", { n }) }
      const out = await ctx.bridge.api<{ moved: string[] }>('DELETE', `/v1/workspaces/${n}`)
      if (ctx.active === n) ctx.setWorkspace(1)
      return {
        note: out.moved.length
          ? tn(out.moved.length, 'Workspace {ws} removed; {n} mate moved to 1.', 'Workspace {ws} removed; {n} mates moved to 1.', { ws: n })
          : t('Workspace {n} removed.', { n }),
      }
    }
    if (verb === 'settings') {
      const n = Number(arg) || ctx.active
      await ctx.bridge.showManage('workspaces', n)
      return
    }
    const n = Number(verb)
    if (Number.isInteger(n) && n >= 1) {
      if (!ctx.workspaces.includes(n)) return { error: t("There's no workspace {n}. /workspace create makes one.", { n }) }
      ctx.setWorkspace(n)
      return { note: t('In workspace {n}: new mates start here.', { n }) }
    }
    return { error: t('/workspace {verb}? Try create, remove <n>, settings or a number.', { verb }) }
  },
}

const model: SlashCommand = {
  name: 'model',
  description: t('Pick the model for the addressed mate (or the next new one)'),
  usage: 'opus | sonnet | haiku | codex | codex/<model> | gemini | …',
  source: 'builtin',
  complete(args) {
    const q = args.toLowerCase()
    return offeredAgents()
      .flatMap((a) =>
        a.models.map((m) => ({
          value: m.id ?? 'default',
          label: m.id ?? 'default',
          hint: a.id === 'claude' ? say(m.hint) : t('{agent} by {maker}', { agent: a.label, maker: a.maker }),
        })),
      )
      .filter((m) => m.value.toLowerCase().startsWith(q))
  },
  async run(args, ctx) {
    // An agent's own model id keeps its case; Claude's are lowercase.
    const raw = args.trim().includes('/') ? args.trim() : args.trim().toLowerCase()
    if (!raw) return { error: t('Which model? /model opus, sonnet, haiku, default, or an agent such as codex or gemini') }
    const id = raw === 'default' ? null : raw
    await ctx.chooseModel(id)
    return { note: ctx.targets.length ? t('Model: {model}.', { model: modelLabel(id) }) : t('Model: {model} for the next new mate.', { model: modelLabel(id) }) }
  },
}

const settings: SlashCommand = {
  name: 'settings',
  description: t('Open settings'),
  usage: '[tab]',
  source: 'builtin',
  complete(args) {
    return ['general', 'workspaces', 'skills', 'routines', 'profiles', 'apps', 'look', 'voice', 'router', 'phone', 'hosts'].filter((t) => t.startsWith(args)).map((t) => ({ value: t, label: t }))
  },
  async run(args, ctx) {
    // The coding team lives in each workspace's settings now.
    const raw = args.trim()
    const asked = raw === 'integrations' ? 'apps' : raw === 'team' ? 'workspaces' : raw
    const tab = (asked || 'general') as Parameters<typeof ctx.bridge.showManage>[0]
    await ctx.bridge.showManage(tab, tab === 'workspaces' ? ctx.active : undefined)
  },
}

const stop: SlashCommand = {
  name: 'stop',
  needsMate: true,
  description: t('Stop what the addressed mate is doing ({key}). Messages queued behind it still run.', { key: keyLabel('Mod+.') }),
  source: 'builtin',
  async run(_args, ctx) {
    const running = runningOf(ctx.targets, ctx.state.mates)
    if (!running.length) return { error: ctx.targets.length ? t("It isn't working on anything.") : t('Pick a mate to stop first: @name or {mod}number.', { mod: keyLabel('Mod+') }) }
    await Promise.all(running.map((id) => ctx.bridge.api('POST', `/v1/mates/${id}/stop`)))
    return { note: running.length > 1 ? t('Stopped {n} mates.', { n: running.length }) : t('Stopped.') }
  },
}

/** `/helper [model] task`: the model when the first word names one. */
export function parseHelper(args: string): { model?: string; task: string } {
  const text = args.trim()
  const [first = '', ...rest] = text.split(/\s+/)
  const word = first.toLowerCase()
  const agent = agentOf(first).id
  // A model an agent offers, or any model under an agent's name.
  const known = offeredAgents().some((a) => a.models.some((m) => m.id?.toLowerCase() === word)) || (first.includes('/') && agent !== 'claude' && !!agentView(agent))
  if (known && rest.length) return { model: first.includes('/') ? first : word, task: text.slice(first.length).trim() }
  return { task: text }
}

const helper: SlashCommand = {
  name: 'helper',
  needsMate: true,
  description: t('Start a helper for the addressed mate: its own session, in the side panel on its box'),
  usage: '[model] <task>',
  source: 'builtin',
  complete(args) {
    if (args.includes(' ')) return []
    const q = args.toLowerCase()
    return offeredAgents()
      .flatMap((a) => a.models.flatMap((m) => (m.id ? [{ value: `${m.id} `, label: m.id, hint: t('a {model} helper', { model: a.id === 'claude' ? say(m.label) : a.label }) }] : [])))
      .filter((m) => m.label.toLowerCase().startsWith(q))
  },
  async run(args, ctx) {
    const { model, task } = parseHelper(args)
    const parents = ctx.targets.filter((id) => ctx.state.mates.some((m) => m.id === id))
    if (parents.length !== 1) return { error: t('Address one mate first (@name or {mod}number), then /helper <task>.', { mod: keyLabel('Mod+') }) }
    if (!task) return { error: t('Say what the helper should do: /helper [model] <task>') }
    const v = await ctx.bridge.api<{ number: number; name: string | null }>('POST', `/v1/mates/${parents[0]}/helpers`, { task, ...(model ? { model } : {}) })
    const who = `#${v.number}${v.name ? ` ${v.name}` : ''}`
    return {
      note: model
        ? t("Started helper {who} on {agent}. It's in the side panel on its parent's box.", { who, agent: agentView(agentOf(model).id)?.label ?? agentOf(model).id })
        : t("Started helper {who}. It's in the side panel on its parent's box.", { who }),
    }
  },
}

/** What `/branch` reports: `On ttyl/x in api, web (created).` */
export function branchNote(r: { branch: string; repos: { folder: string; outcome: string; stale?: boolean }[] }): string {
  const by = new Map<string, string[]>()
  for (const b of r.repos) by.set(b.outcome, [...(by.get(b.outcome) ?? []), b.folder])
  const parts = [...by].map(([outcome, folders]) => `${folders.join(', ')} (${outcome})`)
  const stale = r.repos.filter((b) => b.stale).map((b) => b.folder)
  const on = t('On {branch} in {repos}.', { branch: r.branch, repos: parts.join('; ') })
  return stale.length ? `${on} ${t("Couldn't fetch {repos}: started from what was there.", { repos: stale.join(', ') })}` : on
}

const branch: SlashCommand = {
  name: 'branch',
  needsMate: true,
  description: t('Cut one branch across every repository the addressed mate has a worktree of'),
  usage: '<name>',
  source: 'builtin',
  async run(args, ctx) {
    const name = args.trim()
    const ids = ctx.targets.filter((id) => ctx.state.mates.some((m) => m.id === id))
    if (ids.length !== 1) return { error: t('Address one mate first (@name or {mod}number), then /branch <name>.', { mod: keyLabel('Mod+') }) }
    if (!name) {
      const current = ctx.state.mates.find((m) => m.id === ids[0])?.branch
      return current ? { note: t("It's on {branch}. /branch <name> to cut another.", { branch: current }) } : { error: t('Name the branch: /branch ttyl/receipts-export') }
    }
    const r = await ctx.bridge.api<{ branch: string; repos: { folder: string; outcome: string; stale?: boolean }[] }>('POST', `/v1/mates/${ids[0]}/branch`, { name })
    return { note: branchNote(r) }
  },
}

/** `/rename <name>` names the addressed mate; `/rename -` takes its name away. */
const rename: SlashCommand = {
  name: 'rename',
  needsMate: true,
  description: t('Rename the addressed mate'),
  usage: '<name> | -',
  source: 'builtin',
  complete(args, ctx) {
    const mate = ctx.state.mates.find((m) => ctx.targets.length === 1 && m.id === ctx.targets[0])
    const out: ArgSuggestion[] = []
    if (mate?.suggested_name && mate.suggested_name !== mate.name) out.push({ value: mate.suggested_name, label: mate.suggested_name, hint: t('the name it suggested') })
    if (mate?.name) out.push({ value: '-', label: '-', hint: t('back to #{n}', { n: mate.number }) })
    return out.filter((o) => o.value.startsWith(args.trim().toLowerCase()))
  },
  async run(args, ctx) {
    const ids = ctx.targets.filter((id) => ctx.state.mates.some((m) => m.id === id))
    if (ids.length !== 1) return { error: t('Address one mate first (@name or {mod}number), then /rename <name>.', { mod: keyLabel('Mod+') }) }
    const mate = ctx.state.mates.find((m) => m.id === ids[0])!
    const raw = args.trim()
    if (!raw) return mate.name ? { note: t("It's {name}. /rename <name> to change it, /rename - to clear it.", { name: mate.name }) } : { error: t('Name it: /rename scout') }
    const name = raw === '-' ? '' : raw.replace(/^[@`"']+|[`"'.!]+$/g, '')
    const err = await renameMate(ctx.bridge, mate, name, ctx.state.mates)
    if (err) return { error: err }
    return { note: name ? t('#{n} is {name} now.', { n: mate.number, name: name.toLowerCase() }) : t("#{n} has no name now.", { n: mate.number }) }
  },
}

/**
 * `/clear`: the addressed mates save the session they are in and start a
 * new one, whatever agent they run on. The box header's session menu
 * (Mod+Shift+S) resumes a saved one.
 */
const clear: SlashCommand = {
  name: 'clear',
  needsMate: true,
  description: t('Save the session and start a fresh one. {key} in the box resumes it.', { key: keyLabel('Mod+Shift+S') }),
  source: 'builtin',
  async run(_args, ctx) {
    const ids = ctx.targets.filter((id) => ctx.state.mates.some((m) => m.id === id))
    if (!ids.length) return { error: t('Pick a mate to clear first: @name or {mod}number.', { mod: keyLabel('Mod+') }) }
    await Promise.all(ids.map((id) => ctx.bridge.api('POST', `/v1/mates/${id}/clear`)))
    return { note: tn(ids.length, 'Saved, and started a fresh session.', 'Saved, and started {n} fresh sessions.') }
  },
}

const VIEWS = new Map<string, PaneView>([
  ['chat', 'stream'],
  ['stream', 'stream'],
  ['term', 'terminal'],
  ['terminal', 'terminal'],
  ['nvim', 'nvim'],
  ['neovim', 'nvim'],
])

/** `/view stream | term | nvim`: the panel view it names, or null. */
export function parseView(args: string): PaneView | null {
  return VIEWS.get(args.trim().toLowerCase()) ?? null
}

/** `/view`: the same switch as the box header's menu, with the keyboard left in the input bar. */
const view: SlashCommand = {
  name: 'view',
  needsMate: true,
  description: t("Show the addressed mate's stream, terminal or Neovim in its box"),
  usage: 'chat | term | nvim',
  source: 'builtin',
  complete(args) {
    const out: ArgSuggestion[] = [
      { value: 'chat', label: 'chat', hint: t('its replies') },
      { value: 'term', label: 'term', hint: t('its terminal, or a new one') },
      { value: 'nvim', label: 'nvim', hint: t('Neovim on its folder') },
    ]
    return out.filter((o) => o.value.startsWith(args.trim().toLowerCase()))
  },
  async run(args, ctx) {
    const ids = ctx.targets.filter((id) => ctx.state.mates.some((m) => m.id === id))
    if (ids.length !== 1) return { error: t('Address one mate first (@name or {mod}number), then /view stream, term or nvim.', { mod: keyLabel('Mod+') }) }
    const pane = parseView(args)
    if (!pane) return { error: args.trim() ? t('/view {view}? Try stream, term or nvim.', { view: args.trim() }) : t('Which view? /view stream, term or nvim') }
    await ctx.bridge.askView(ids[0]!, pane, { keep: true })
  },
}

/**
 * `/host linux-box`: where the next new mate runs (docs/HOSTS.md, "Host
 * picker"); `/host here` is this machine. `@linux-box` at the start of a
 * message does the same for that one message.
 */
const host: SlashCommand = {
  name: 'host',
  description: t('Pick the host the next new mate runs on'),
  usage: 'here | <host>',
  source: 'builtin',
  complete(args, ctx) {
    const q = args.trim().toLowerCase()
    const out: ArgSuggestion[] = [{ value: 'here', label: 'here', hint: ctx.hereName ?? t('this machine') }]
    for (const h of ctx.hosts ?? []) out.push({ value: h.id, label: h.id, hint: h.online ? h.name : t('{host} is offline', { host: h.name }) })
    return out.filter((o) => o.value.startsWith(q))
  },
  run(args, ctx) {
    const peers = ctx.hosts ?? []
    // A box (no host list) has no next new mate to place: that is the workspace bar's.
    if (!ctx.hosts) return { error: t('The next new mate is placed from the workspace bar: {key}, then /host.', { key: keyLabel('Mod+K') }) }
    if (!peers.length) return { error: t('Only this machine runs mates. Add a host in Settings › Hosts.') }
    const ref = args.trim().toLowerCase()
    if (!ref) return { error: t('Which host? /host here, or one of: {hosts}', { hosts: peers.map((h) => h.id).join(', ') }) }
    if (ref === 'here' || ref === 'local' || ref === ctx.hereName?.toLowerCase()) {
      ctx.chooseHost?.('')
      return { note: t('The next new mate runs here.') }
    }
    const h = peers.find((p) => p.id === ref || p.name.toLowerCase() === ref)
    if (!h) return { error: t('No host {host}. Try here, or one of: {hosts}', { host: args.trim(), hosts: peers.map((p) => p.id).join(', ') }) }
    if (!h.online) return { error: t('{host} is offline.', { host: h.name }) }
    ctx.chooseHost?.(h.id)
    return { note: t('The next new mate runs on {host}.', { host: h.name }) }
  },
}

/** `/hosts`: the Hosts panel, every machine and its mates. */
const hosts: SlashCommand = {
  name: 'hosts',
  description: t('Show every host and the mates it runs'),
  source: 'builtin',
  run(_args, ctx) {
    // A box has no host list of its own (hosts unset): the panel it opens says what there is.
    if (!ctx.openHosts || (ctx.hosts && !ctx.hosts.length)) return { error: t('Only this machine runs mates. Add a host in Settings › Hosts.') }
    ctx.openHosts?.()
  },
}

/** Of these mates, the ones with a turn to stop. */
export function runningOf(ids: string[], mates: { id: string; status: string }[]): string[] {
  return ids.filter((id) => {
    const s = mates.find((c) => c.id === id)?.status
    return s === 'running' || s === 'stalled'
  })
}

registerSource('builtin', () => [workspace, model, host, hosts, helper, branch, rename, clear, view, stop, settings])
