// What a mate on another agent starts with: the agent's program, its
// environment and the persona it gets in place of Claude Code's CLAUDE.md.

import { accessSync, constants, existsSync, readFileSync } from 'node:fs'
import { delimiter, join } from 'node:path'
import { searchDirs } from './agents.ts'
import { languageRule } from './tools.ts'

export const VERSION = '0.1.0'

/** The agent's program: on PATH, or where its installer usually puts it. */
export function findCommand(command: string, env: Record<string, string | undefined>): string | null {
  if (command.includes('/')) return existsSync(command) ? command : null
  const dirs = [...(env.PATH ?? '').split(delimiter), ...searchDirs(env.HOME ?? '')]
  for (const d of dirs) {
    if (!d) continue
    const p = join(d, command)
    try {
      accessSync(p, constants.X_OK)
      return p
    } catch {}
  }
  return null
}

/**
 * The environment the agent runs with: the owner's, plus the workspace's
 * variables (an agent's own API key can live there), without ttyl's own
 * keys or any Claude credential.
 */
export function agentEnv(base: Record<string, string | undefined>): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(base)) {
    if (v === undefined) continue
    if (k.startsWith('TTYL_') || k.startsWith('ANTHROPIC_') || k.startsWith('CLAUDE_')) continue
    env[k] = v
  }
  const home = env.HOME ?? ''
  env.PATH = [...(env.PATH ?? '').split(delimiter), ...searchDirs(home)].filter(Boolean).join(delimiter)
  return env
}

/** The profile's persona and memory index, with how ttyl shows replies. */
export function agentInstructions(profileDir: string, locale?: string): string {
  const path = join(profileDir, 'CLAUDE.md')
  const persona = existsSync(path) ? readFileSync(path, 'utf8').trim() : ''
  return [
    'You are a mate in ttyl, a desktop app where the person talks to several agents from one input bar.',
    'Your last message in each turn is shown to the person as your reply, in a small box, so keep it short and plain.',
    'Messages that come from ttyl itself, a routine or another mate arrive wrapped in <channel source="ttyl" ...> tags.',
    `Your profile folder is ${profileDir}: memory files the persona below mentions are there.`,
    languageRule(locale),
    ...(persona ? ['', persona] : []),
  ].join('\n')
}
