// Claude Code's own slash commands in the input bar's `/` menu (docs/DESIGN.md,
// "Slash commands"): /compact, /clear, /context, /goal and the rest each
// session reports it can run. The line goes to the addressed mates as typed,
// and Claude Code runs it.

import { commandsChanged, passthrough, registerSource, type SlashCommand } from './commands.ts'
import type { MateView } from './types.ts'
import { t } from './i18n/index.ts'

/** What each well-known command does, for the menu. */
export const DESCRIBED: Record<string, string> = {
  goal: t('Keep working across turns until a goal is met: /goal <criteria>, /goal to see it, /goal clear'),
  compact: t('Summarise the conversation so far to free up context'),
  clear: t('Start a fresh session (the box keeps its history)'),
  context: t('Show how much of the context window is used'),
  btw: t('Ask a quick side question without changing the task'),
  cost: t('Show what this session has used'),
  usage: t('Show your plan usage'),
  review: t('Review a pull request'),
  'security-review': t('Review the pending changes for security issues'),
  'pr-comments': t('Fetch the comments on a pull request'),
  init: t('Write a CLAUDE.md for the workspace'),
  todos: t("Show the session's to-do list"),
}

/** Shown before any session has reported its own list. */
export const FALLBACK = ['compact', 'clear', 'context', 'goal']

/**
 * Commands that make no sense through ttyl: interactive terminal screens,
 * sign-in, and ones ttyl has its own version of (/model, /rename).
 */
const HIDDEN = new Set([
  'model', 'exit', 'quit', 'login', 'logout', 'config', 'settings', 'vim', 'terminal-setup', 'ide', 'resume',
  'status', 'doctor', 'help', 'theme', 'permissions', 'agents', 'mcp', 'hooks', 'memory', 'bug', 'feedback',
  'release-notes', 'upgrade', 'add-dir', 'export', 'privacy-settings', 'statusline', 'output-style', 'plugin',
  'rewind', 'install-github-app', 'migrate-installer', 'stop', 'workspace', 'rename',
])

/**
 * The commands to offer: every open mate's reported ones (plugin commands
 * have their own source), or the fallback while none has reported. Known
 * ones first, in the order above, then the rest by name.
 */
export function claudeCommands(mates: Pick<MateView, 'commands'>[]): SlashCommand[] {
  const reported = new Set(mates.flatMap((m) => m.commands ?? []))
  const names = (reported.size ? [...reported] : FALLBACK).filter((n) => !n.includes(':') && !HIDDEN.has(n))
  const known = Object.keys(DESCRIBED)
  const rank = (n: string) => (known.includes(n) ? known.indexOf(n) : known.length)
  names.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b))
  return names.map((n) => passthrough(n, DESCRIBED[n] ?? t('Claude Code command'), 'claude'))
}

let current: SlashCommand[] = claudeCommands([])
let key = ''

/** Call with the open mates whenever they change; the menu follows. */
export function setClaudeMates(mates: Pick<MateView, 'commands'>[]) {
  const next = claudeCommands(mates)
  const k = next.map((c) => c.name).join(' ')
  if (k === key) return
  key = k
  current = next
  commandsChanged()
}

registerSource('claude', () => current)
