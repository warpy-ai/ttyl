// The slash commands ttyl ships with (docs/DESIGN.md, "Slash commands").

import { registerSource, type ArgSuggestion, type SlashCommand } from './commands.ts'
import type { PermissionMode } from './types.ts'

/** The models the picker offers; `null` is the profile's default. */
export const MODELS: { id: string | null; label: string; hint: string }[] = [
  { id: null, label: 'Default', hint: "the profile's model" },
  { id: 'opus', label: 'Opus', hint: 'most capable' },
  { id: 'sonnet', label: 'Sonnet', hint: 'fast and capable' },
  { id: 'haiku', label: 'Haiku', hint: 'fastest' },
]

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

/** The name shown for a model id, e.g. `opus` → `Opus`. */
export function modelLabel(id: string | null | undefined): string {
  return MODELS.find((m) => m.id === (id ?? null))?.label ?? id ?? 'Default'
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
  usage: 'opus | sonnet | haiku',
  source: 'builtin',
  complete(args) {
    const q = args.toLowerCase()
    return MODELS.map((m) => ({ value: m.id ?? 'default', label: m.id ?? 'default', hint: m.hint })).filter((m) => m.value.startsWith(q))
  },
  async run(args, ctx) {
    const raw = args.trim().toLowerCase()
    if (!raw) return { error: 'Which model? /model opus, sonnet, haiku or default' }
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
    return ['team', 'workspaces', 'plugins', 'routines', 'profiles', 'integrations', 'voice', 'phone'].filter((t) => t.startsWith(args)).map((t) => ({ value: t, label: t }))
  },
  async run(args, ctx) {
    const tab = (args.trim() || 'team') as Parameters<typeof ctx.bridge.showManage>[0]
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

/** Of these mates, the ones with a turn to stop. */
export function runningOf(ids: string[], mates: { id: string; status: string }[]): string[] {
  return ids.filter((id) => {
    const s = mates.find((c) => c.id === id)?.status
    return s === 'running' || s === 'stalled'
  })
}

registerSource('builtin', () => [workspace, model, stop, settings])
