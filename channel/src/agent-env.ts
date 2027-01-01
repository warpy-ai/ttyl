// What a mate on another agent starts with: the agent's program, its
// environment and the persona it gets in place of Claude Code's CLAUDE.md.

import { accessSync, constants, existsSync, readFileSync } from 'node:fs'
import { delimiter, join, posix, win32 } from 'node:path'
import { searchDirs } from './agents.ts'
import { languageRule, memoryRules, TOOL_RULES } from './tools.ts'

export const VERSION = '0.1.0'

/** Extensions Windows runs as programs when a command has none, in PATHEXT's order. */
const DEFAULT_PATHEXT = '.COM;.EXE;.BAT;.CMD'

/**
 * The agent's program: on PATH, or where its installer usually puts it.
 * On Windows a program has an extension from PATHEXT (`codex.cmd`) and the
 * home folder is USERPROFILE. `exists` and `platform` are injectable for tests.
 */
export function findCommand(
  command: string,
  env: Record<string, string | undefined>,
  platform: NodeJS.Platform = process.platform,
  exists: (path: string) => boolean = existsSync,
): string | null {
  const win = platform === 'win32'
  const p = win ? win32 : posix
  if (command.includes('/') || (win && command.includes('\\'))) return exists(command) ? command : null
  const dirs = [...(env.PATH ?? env.Path ?? '').split(p.delimiter), ...searchDirs((win ? (env.USERPROFILE ?? env.HOME) : env.HOME) ?? '', platform)]
  const exts = win
    ? (env.PATHEXT ?? DEFAULT_PATHEXT).toLowerCase().split(';').filter(Boolean)
    : ['']
  // `codex` on Windows is the extensionless POSIX shim, which can't run; only `codex.cmd` can.
  const names = win && exts.some((e) => command.toLowerCase().endsWith(e)) ? [command] : exts.map((e) => command + e)
  for (const d of dirs) {
    if (!d) continue
    for (const name of names) {
      const path = p.join(d, name)
      if (win) {
        if (exists(path)) return path
        continue
      }
      try {
        accessSync(path, constants.X_OK)
        return path
      } catch {}
    }
  }
  return null
}

/** ttyl's variables naming the folders a mate writes in. */
const FOLDER_VARS = ['TTYL_ARTIFACTS', 'TTYL_PROJECT_MEMORY', 'TTYL_MATE_MEMORY']

/** The folder variables set in `base`, for a shell that inherits only core variables. */
export function folderEnv(base: Record<string, string | undefined>): Record<string, string> {
  return Object.fromEntries(FOLDER_VARS.flatMap((k) => (base[k] ? [[k, base[k]]] : [])))
}

/**
 * The environment the agent's process runs with: the owner's, plus the
 * workspace's variables (an agent's own API key can live there), without
 * ttyl's own keys or any Claude credential. Other mates on the same agent
 * and login share that process (src/pool.ts), so nothing of one mate's
 * goes in: each thread or session gets its folder, tools and settings.
 * TTYL_TOOLS_SOCKET is set but empty, so `ttyl` in its shell still refuses
 * the owner's commands; a command that needs a mate's tools names that
 * mate's socket (docs/MATE-CLI.md).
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
  env.TTYL_TOOLS_SOCKET = ''
  return env
}

/**
 * The same ttyl tools from the agent's shell, for when its MCP server is
 * down (docs/MATE-CLI.md). `socket` starts each command line when the
 * shell doesn't have the mate's own.
 */
function shellToolsRule(socket?: string): string {
  const ttyl = socket ? `TTYL_TOOLS_SOCKET='${socket}' ttyl` : 'ttyl'
  return [
    `If the ttyl MCP server is not available, handoff, read_box, show_box, studio and crew also work from your shell${socket ? ', each started with your own tools socket' : ''}:`,
    `\`${ttyl} handoff <name> "<one-line task>" --context "<details>"\`, \`${ttyl} read-box <name>\`, \`${ttyl} show-box <name>\`, \`${ttyl} studio <item> --note "<what changed>"\` and \`${ttyl} crew\` (the crew map, when this workspace has one).`,
    'Run each as a single command on its own, with no pipes or `&&`, so it needs no approval.',
  ].join(' ')
}

/**
 * How a mate publishes with no tool at all: ttyld publishes what it writes
 * in its own folder, TTYL_ARTIFACTS, when its turn ends. `named` says the
 * agent's shell has the variable.
 */
export function artifactsRule(dir: string | undefined, named = true): string[] {
  if (!dir) return []
  return [
    `To make something the person will open again (a doc, table, diagram or page, as the artifact tool says), you can write it into ${named ? `the folder in $TTYL_ARTIFACTS (${dir})` : dir} instead of calling artifact; each file there is published as an artifact when the write completes (at the latest when your turn ends), and writing the same file again makes the next version.`,
  ]
}

/**
 * What Claude Code loads from the memory folders (each CLAUDE.md and the
 * mate's `@JOURNAL.md` import), by the variable naming the folder. Other
 * agents get them as text.
 */
const MEMORY_FILES = [
  ['TTYL_PROJECT_MEMORY', 'CLAUDE.md'],
  ['TTYL_MATE_MEMORY', 'CLAUDE.md'],
  ['TTYL_MATE_MEMORY', 'JOURNAL.md'],
] as const

/** Each memory file that exists, under a heading with its path. */
function memoryFiles(env: Record<string, string | undefined>): string[] {
  return MEMORY_FILES.flatMap(([v, file]) => {
    const dir = env[v]
    if (!dir) return []
    const path = join(dir, file)
    const text = existsSync(path) ? readFileSync(path, 'utf8').trim() : ''
    return text ? ['', `# ${path}`, '', text] : []
  })
}

/**
 * The profile's persona and memory index, then the project's and the mate's
 * memory, with how ttyl shows replies and the mate tools. `env` names the
 * folders ttyld gave the mate (`TTYL_ARTIFACTS`, `TTYL_PROJECT_MEMORY`,
 * `TTYL_MATE_MEMORY`). `shellSocket` is for an agent whose shell has none of
 * ttyl's variables (an ACP agent, whose one environment serves every mate
 * on it): the folders go by their paths, and the mate's tools socket starts
 * each `ttyl` command.
 */
export function agentInstructions(profileDir: string, locale?: string, env: Record<string, string | undefined> = {}, shellSocket?: string): string {
  const path = join(profileDir, 'CLAUDE.md')
  const persona = existsSync(path) ? readFileSync(path, 'utf8').trim() : ''
  const named = !shellSocket
  return [
    'You are a mate in ttyl, a desktop app where the person talks to several agents from one input bar.',
    'Your last message in each turn is shown to the person as your reply, in a small box, so keep it short and plain.',
    'You can also answer with the reply tool of the ttyl MCP server, passing msg_id; your last message is then not sent as well.',
    'Messages that come from ttyl itself, a routine or another mate arrive wrapped in <channel source="ttyl" ...> tags.',
    `The ttyl MCP server's tools are how you act in the app. ${TOOL_RULES}`,
    `Your profile folder is ${profileDir}: memory files the persona below mentions are there.`,
    ...artifactsRule(env.TTYL_ARTIFACTS, named),
    ...memoryRules(env, profileDir, named),
    languageRule(locale),
    shellToolsRule(shellSocket),
    ...(persona ? ['', persona] : []),
    ...memoryFiles(env),
  ].join('\n')
}

/** Why a retry happened, by HTTP status, said about the agent's maker. */
const STATUS: Record<string, (maker: string) => string> = {
  '429': (m) => `${m} is rate limiting it`,
  '500': (m) => `${m}'s servers had an error`,
  '502': (m) => `${m}'s servers had an error`,
  '503': (m) => `${m}'s servers are busy`,
  '504': (m) => `${m}'s servers timed out`,
}

/**
 * The lines of an agent's stderr worth showing in the box while a turn
 * waits: retries (Gemini CLI prints `Attempt 3 failed with status 503.
 * Retrying with backoff...`) and quota errors. Everything else stays in
 * ttyld.log only.
 */
export function agentNotices(agent: { label: string; maker: string }, stderr: string): string[] {
  const out: string[] = []
  for (const line of stderr.split('\n')) {
    const retry = /\bAttempt (\d+) failed(?: with status (\d{3}))?\. Retrying/.exec(line)
    if (retry) {
      const [, n, status] = retry
      const why = status
        ? (STATUS[status]?.(agent.maker) ?? `it got error ${status}`)
        : /fetch failed|ENOTFOUND|ECONNRE/i.test(line)
          ? `it can't reach ${agent.maker}`
          : 'it hit an error'
      out.push(`${agent.label}: ${why}, retrying (attempt ${n})`)
    } else if (/exhausted your (daily )?quota|RESOURCE_EXHAUSTED|quota exceeded/i.test(line)) {
      out.push(`${agent.label}: out of quota on this model`)
    }
  }
  return [...new Set(out)]
}
