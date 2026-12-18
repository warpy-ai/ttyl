// Slash commands typed in the input bar, Claude Code style (docs/DESIGN.md,
// "Slash commands"). A line that starts with `/` is a command, not a
// message. Built-in commands live here; other features (plugins) add theirs
// with `registerSource`, and the bar's menu lists everything registered.

import type { Bridge } from './bridge.ts'
import type { DaemonState } from './store.ts'
import { t } from './i18n/index.ts'
import { keyLabel } from './keys.ts'

/** What a command can reach when it runs. */
export interface CommandContext {
  bridge: Bridge
  state: DaemonState
  /** Ids of the mates the line is addressed to (the bar's target). */
  targets: string[]
  /** Sends a raw line to the addressed mates, as if typed as a message. */
  send(text: string): Promise<void>
  /** Opens one of the bar's inline forms (e.g. the new-workspace form). */
  openForm(form: CommandForm): void
  /** Workspaces that exist, in order, and the one you are in. */
  workspaces: number[]
  active: number
  setWorkspace(n: number): void
  /** Sets the model of the addressed mates, or of the next new mate. */
  chooseModel(model: string | null): Promise<void>
  /** The hub's peers (docs/HOSTS.md); none with one host. */
  hosts?: { id: string; name: string; online: boolean }[]
  /** This machine's name, which `/host` also takes for "here". */
  hereName?: string
  /** Where the next new mate runs: a peer's id, `''` for here. */
  chooseHost?(id: string): void
  /** Opens the Hosts panel over the bar. */
  openHosts?(): void
}

/** A form the bar shows above the input while a command needs details. */
export type CommandForm = { kind: 'workspace'; name?: string }

/** What the bar shows once a command ran: a note, or an error. */
export type CommandResult = { note?: string; error?: string } | void

/** One completion offered while typing a command's arguments. */
export interface ArgSuggestion {
  /** What replaces the arguments typed so far. */
  value: string
  label: string
  hint?: string
}

export interface SlashCommand {
  /** Without the slash: `workspace`, or `plugin:command` for plugins. */
  name: string
  description: string
  /** Shown after the name in the menu, e.g. `create | remove <n>`. */
  usage?: string
  /** Who added it, for grouping in the menu. */
  source: string
  /** It acts on a mate: a panel with none (the router's) leaves it out of its menu (#915). */
  needsMate?: boolean
  /** Completions for the text after the name. */
  complete?(args: string, ctx: CommandContext): ArgSuggestion[]
  run(args: string, ctx: CommandContext): Promise<CommandResult> | CommandResult
}

type Source = () => SlashCommand[]
const sources = new Map<string, Source>()
const listeners = new Set<() => void>()

/**
 * Adds (or replaces) a named group of commands. `list` is read every time
 * the menu opens, so a source can return what it fetched last. Call
 * `commandsChanged()` after it fetched something new.
 */
export function registerSource(id: string, list: Source): () => void {
  sources.set(id, list)
  commandsChanged()
  return () => {
    sources.delete(id)
    commandsChanged()
  }
}

export function commandsChanged() {
  for (const l of listeners) l()
}

export function onCommandsChanged(cb: () => void): () => void {
  listeners.add(cb)
  return () => listeners.delete(cb)
}

/** Every registered command, each name once. */
export function allCommands(): SlashCommand[] {
  const seen = new Set<string>()
  const out: SlashCommand[] = []
  // ttyl's own first, then Claude Code's, then plugins and the rest.
  const rank = (id: string) => (id === 'builtin' ? 0 : id === 'claude' ? 1 : 2)
  const ordered = [...sources.entries()].sort(([a], [b]) => rank(a) - rank(b)).map(([, l]) => l)
  for (const list of ordered)
    for (const c of list()) {
      if (seen.has(c.name)) continue
      seen.add(c.name)
      out.push(c)
    }
  return out
}

/** A line split into its command name and arguments, or null. */
export function parseCommand(line: string): { name: string; args: string } | null {
  const m = /^\/([a-z0-9][\w:.-]*)(?:\s+([\s\S]*))?$/i.exec(line.trim())
  return m ? { name: m[1].toLowerCase(), args: (m[2] ?? '').trim() } : null
}

/** Commands whose name starts with (then contains) what was typed. */
export function matchCommands(typed: string, list = allCommands()): SlashCommand[] {
  const q = typed.toLowerCase()
  const starts = list.filter((c) => c.name.startsWith(q))
  const has = list.filter((c) => !c.name.startsWith(q) && c.name.includes(q))
  return [...starts, ...has]
}

/**
 * A command that hands the line to the addressed mates unchanged, for
 * commands Claude Code itself runs (plugin commands and skills).
 */
export function passthrough(name: string, description: string, source: string): SlashCommand {
  return {
    name,
    description,
    source,
    needsMate: true,
    async run(args, ctx) {
      if (!ctx.targets.length) return { error: t('Pick a mate for /{name} first: @name or {mod}number.', { mod: keyLabel('Mod+'), name }) }
      await ctx.send(args ? `/${name} ${args}` : `/${name}`)
    },
  }
}
