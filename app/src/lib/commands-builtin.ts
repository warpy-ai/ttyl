// The slash commands ttyl ships with (docs/DESIGN.md, "Slash commands").

import { AGENTS, agentOf, modelLabel } from './agents.ts'
import { registerSource, type ArgSuggestion, type SlashCommand } from './commands.ts'
import type { PermissionMode } from './types.ts'

/** Claude's models in the picker; `null` is the profile's default. Other agents are in agents.ts. */
export const MODELS = AGENTS[0].models

export { modelLabel }

/** Effort levels; `null` is the model's default. */
export const EFFORTS: { id: string | null; label: string; hint: string }[] = [
  { id: null, label: 'Default', hint: "the model's own" },
  { id: 'low', label: 'Low', hint: 'quick answers' },
  { id: 'medium', label: 'Medium', hint: '' },
  { id: 'high', label: 'High', hint: 'thinks harder' },
  { id: 'xhigh', label: 'Extra high', hint: '' },
  { id: 'max', label: 'Max', hint: 'slowest, deepest' },
]

/** What a mate may do without asking. Full access is not offered. */
export const MODES: { id: PermissionMode; label: string; hint: string }[] = [
  { id: 'ask', label: 'Ask first', hint: 'asks before edits and commands' },
  { id: 'accept_edits', label: 'Accept edits', hint: 'edits files, asks before commands' },
  { id: 'plan', label: 'Plan only', hint: 'reads and plans, changes nothing' },
  { id: 'auto', label: 'Auto', hint: 'allows safe actions, asks about the rest' },
]

/** The bar's model button: `Opus`, `Opus · high`, `Opus · plan`. */
export function settingsLabel(model: string | null | undefined, effort?: string | null, mode?: PermissionMode): string {
  const parts = [modelLabel(model)]
  if (effort) parts.push(effort)
  if (mode && mode !== 'ask') parts.push(MODES.find((m) => m.id === mode)!.label.toLowerCase())
  return parts.join(' · ')
}


/** The lowest workspace number not in use. */
export function nextWorkspace(used: number[]): number | null {
  for (let n = 1; n <= 9; n++) if (!used.includes(n)) return n
  return null
}

const workspace: SlashCommand = {
  name: 'workspace',
  description: 'Create, remove, open or switch workspaces',
  usage: 'create | remove <n> | <n>',
  source: 'builtin',
  complete(args, ctx) {
    const [verb = '', rest = ''] = args.split(/\s+/, 2)
    const out: ArgSuggestion[] = []
    const others = ctx.workspaces.filter((n) => n !== 1)
    const free = nextWorkspace(ctx.workspaces)
    if (!args.includes(' ')) {
      if (free) out.push({ value: 'create ', label: 'create', hint: `new workspace ${free}, with its settings` })
      for (const n of others) out.push({ value: `remove ${n}`, label: `remove ${n}`, hint: 'its mates move to 1' })
      out.push({ value: 'settings', label: 'settings', hint: `workspace ${ctx.active}'s settings` })
      for (const n of ctx.workspaces) if (n !== ctx.active) out.push({ value: String(n), label: String(n), hint: 'switch to it' })
      return out.filter((o) => o.value.startsWith(verb.toLowerCase()))
    }
    if (verb === 'remove') return others.filter((n) => String(n).startsWith(rest)).map((n) => ({ value: `remove ${n}`, label: `remove ${n}`, hint: 'its mates move to 1' }))
    if (verb === 'settings') return ctx.workspaces.filter((n) => String(n).startsWith(rest)).map((n) => ({ value: `settings ${n}`, label: `settings ${n}` }))
    return out
  },
  async run(args, ctx) {
    const [verb = '', ...rest] = args.split(/\s+/).filter(Boolean)
    const arg = rest.join(' ')
    if (!verb || verb === 'create' || verb === 'new' || verb === 'add') {
      const n = nextWorkspace(ctx.workspaces)
      if (!n) return { error: 'All 9 workspaces exist. Remove one first: /workspace remove <n>' }
      ctx.openForm({ kind: 'workspace', n, name: arg || undefined })
      return
    }
    if (verb === 'remove' || verb === 'delete' || verb === 'rm') {
      const n = Number(arg)
      if (!n) return { error: 'Which one? /workspace remove <n>' }
      if (!ctx.workspaces.includes(n)) return { error: `There's no workspace ${n}.` }
      const out = await ctx.bridge.api<{ moved: string[] }>('DELETE', `/v1/workspaces/${n}`)
      if (ctx.active === n) ctx.setWorkspace(1)
      return { note: out.moved.length ? `Workspace ${n} removed; ${out.moved.length} mate${out.moved.length > 1 ? 's' : ''} moved to 1.` : `Workspace ${n} removed.` }
    }
    if (verb === 'settings') {
      const n = Number(arg) || ctx.active
      await ctx.bridge.showManage('workspaces', n)
      return
    }
    const n = Number(verb)
    if (n >= 1 && n <= 9) {
      if (!ctx.workspaces.includes(n)) return { error: `There's no workspace ${n}. /workspace create makes one.` }
      ctx.setWorkspace(n)
      return { note: `In workspace ${n}: new mates start here.` }
    }
    return { error: `/workspace ${verb}? Try create, remove <n>, settings or a number.` }
  },
}

const model: SlashCommand = {
  name: 'model',
  description: 'Pick the model for the addressed mate (or the next new one)',
  usage: 'opus | sonnet | haiku | codex | codex/<model> | gemini | …',
  source: 'builtin',
  complete(args) {
    const q = args.toLowerCase()
    return AGENTS.flatMap((a) =>
      a.models.map((m) => ({ value: m.id ?? 'default', label: m.id ?? 'default', hint: a.id === 'claude' ? m.hint : `${a.label} by ${a.maker}` })),
    ).filter((m) => m.value.startsWith(q))
  },
  async run(args, ctx) {
    const raw = args.trim().toLowerCase()
    if (!raw) return { error: 'Which model? /model opus, sonnet, haiku, default, or an agent such as codex or gemini' }
    const id = raw === 'default' ? null : raw
    await ctx.chooseModel(id)
    return { note: `Model: ${modelLabel(id)}${ctx.targets.length ? '' : ' for the next new mate'}.` }
  },
}

const settings: SlashCommand = {
  name: 'settings',
  description: 'Open settings',
  usage: '[tab]',
  source: 'builtin',
  complete(args) {
    return ['workspaces', 'skills', 'routines', 'profiles', 'apps', 'voice', 'phone'].filter((t) => t.startsWith(args)).map((t) => ({ value: t, label: t }))
  },
  async run(args, ctx) {
    // The coding team lives in each workspace's settings now.
    const raw = args.trim()
    const asked = raw === 'integrations' ? 'apps' : raw === 'team' ? 'workspaces' : raw
    const tab = (asked || 'workspaces') as Parameters<typeof ctx.bridge.showManage>[0]
    await ctx.bridge.showManage(tab, tab === 'workspaces' ? ctx.active : undefined)
  },
}

const stop: SlashCommand = {
  name: 'stop',
  description: 'Stop what the addressed mate is doing (⌘.). Messages queued behind it still run.',
  source: 'builtin',
  async run(_args, ctx) {
    const running = runningOf(ctx.targets, ctx.state.mates)
    if (!running.length) return { error: ctx.targets.length ? "It isn't working on anything." : 'Pick a mate to stop first: @name or ⌘number.' }
    await Promise.all(running.map((id) => ctx.bridge.api('POST', `/v1/mates/${id}/stop`)))
    return { note: running.length > 1 ? `Stopped ${running.length} mates.` : 'Stopped.' }
  },
}

/** `/helper [model] task`: the model when the first word names one. */
export function parseHelper(args: string): { model?: string; task: string } {
  const text = args.trim()
  const [first = '', ...rest] = text.split(/\s+/)
  const word = first.toLowerCase()
  const head = word.split('/')[0]!
  const known =
    AGENTS.some((a) => a.models.some((m) => m.id === word)) ||
    (word.includes('/') && AGENTS.some((a) => a.id === head && a.id !== 'claude'))
  if (known && rest.length) return { model: word, task: text.slice(first.length).trim() }
  return { task: text }
}

const helper: SlashCommand = {
  name: 'helper',
  description: 'Start a helper for the addressed mate: its own session, in the side panel on its box',
  usage: '[model] <task>',
  source: 'builtin',
  complete(args) {
    if (args.includes(' ')) return []
    const q = args.toLowerCase()
    return AGENTS.flatMap((a) => a.models.flatMap((m) => (m.id ? [{ value: `${m.id} `, label: m.id, hint: a.id === 'claude' ? `a ${m.label} helper` : `a ${a.label} helper` }] : []))).filter(
      (m) => m.label.startsWith(q),
    )
  },
  async run(args, ctx) {
    const { model, task } = parseHelper(args)
    const parents = ctx.targets.filter((id) => ctx.state.mates.some((m) => m.id === id))
    if (parents.length !== 1) return { error: 'Address one mate first (@name or ⌘number), then /helper <task>.' }
    if (!task) return { error: 'Say what the helper should do: /helper [model] <task>' }
    const v = await ctx.bridge.api<{ number: number; name: string | null }>('POST', `/v1/mates/${parents[0]}/helpers`, { task, ...(model ? { model } : {}) })
    const who = `#${v.number}${v.name ? ` ${v.name}` : ''}`
    return { note: `Started helper ${who}${model ? ` on ${agentOf(model).agent.label}` : ''}. It's in the side panel on its parent's box.` }
  },
}

/** What `/branch` reports: `On ttyl/x in api, web (created).` */
export function branchNote(r: { branch: string; repos: { folder: string; outcome: string; stale?: boolean }[] }): string {
  const by = new Map<string, string[]>()
  for (const b of r.repos) by.set(b.outcome, [...(by.get(b.outcome) ?? []), b.folder])
  const parts = [...by].map(([outcome, folders]) => `${folders.join(', ')} (${outcome})`)
  const stale = r.repos.filter((b) => b.stale).map((b) => b.folder)
  return `On ${r.branch} in ${parts.join('; ')}.${stale.length ? ` Couldn't fetch ${stale.join(', ')}: started from what was there.` : ''}`
}

const branch: SlashCommand = {
  name: 'branch',
  description: "Cut one branch across every repository the addressed mate has a worktree of",
  usage: '<name>',
  source: 'builtin',
  async run(args, ctx) {
    const name = args.trim()
    const ids = ctx.targets.filter((id) => ctx.state.mates.some((m) => m.id === id))
    if (ids.length !== 1) return { error: 'Address one mate first (@name or ⌘number), then /branch <name>.' }
    if (!name) {
      const current = ctx.state.mates.find((m) => m.id === ids[0])?.branch
      return current ? { note: `It's on ${current}. /branch <name> to cut another.` } : { error: 'Name the branch: /branch ttyl/receipts-export' }
    }
    const r = await ctx.bridge.api<{ branch: string; repos: { folder: string; outcome: string; stale?: boolean }[] }>('POST', `/v1/mates/${ids[0]}/branch`, { name })
    return { note: branchNote(r) }
  },
}

/** Of these mates, the ones with a turn to stop. */
export function runningOf(ids: string[], mates: { id: string; status: string }[]): string[] {
  return ids.filter((id) => {
    const s = mates.find((c) => c.id === id)?.status
    return s === 'running' || s === 'stalled'
  })
}

registerSource('builtin', () => [workspace, model, helper, branch, stop, settings])
