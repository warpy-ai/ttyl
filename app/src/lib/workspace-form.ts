// The pieces of the workspace form that aren't drawing: reading `.env`
// text, checking variable names the way ttyld does, and searching the
// GitHub repository list (docs/DESIGN.md, "New workspace").

import type { DetectedSource, GithubRepo, SourceKind, WorkspaceSource } from './types.ts'
import { t } from './i18n/index.ts'

/** ttyld's limits (crates/ttyld/src/core/workspaces.rs). */
export const MAX_ENV = 32
export const MAX_REPOS = 8

export interface EnvRow {
  key: string
  value: string
}

/**
 * `.env` text into rows: `KEY=value`, `export KEY=value`, single or double
 * quotes (double quotes understand `\n`), `# comments` after unquoted
 * values, blank lines and comment lines skipped. Lines that aren't
 * assignments are skipped too. A key set twice keeps its last value.
 */
export function parseDotenv(text: string): EnvRow[] {
  const out = new Map<string, string>()
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  for (let i = 0; i < lines.length; i++) {
    let line = lines[i]!.trim()
    if (!line || line.startsWith('#')) continue
    if (line.startsWith('export ')) line = line.slice(7).trimStart()
    const eq = line.indexOf('=')
    if (eq < 1) continue
    const key = line.slice(0, eq).trim()
    if (!/^[A-Za-z_][A-Za-z0-9_.-]*$/.test(key)) continue
    let value = line.slice(eq + 1).trim()
    const q = value[0]
    if (q === '"' || q === "'" || q === '`') {
      // A quoted value can run over several lines.
      let body = value.slice(1)
      let end = body.indexOf(q)
      while (end < 0 && i + 1 < lines.length) {
        body += '\n' + lines[++i]
        end = body.indexOf(q)
      }
      value = end < 0 ? body : body.slice(0, end)
      if (q === '"') value = value.replace(/\\n/g, '\n').replace(/\\"/g, '"')
    } else {
      const hash = value.search(/\s#/)
      if (hash >= 0) value = value.slice(0, hash).trimEnd()
    }
    out.set(key, value)
  }
  return [...out].map(([key, value]) => ({ key, value }))
}

/** Why ttyld would refuse this variable name, or null when it's fine. */
export function envKeyProblem(key: string): string | null {
  if (!key) return t('needs a name')
  if (!/^[A-Z_][A-Z0-9_]*$/.test(key) || key.length > 64) return t('use UPPER_SNAKE_CASE')
  if (/^(TTYL_|ANTHROPIC_|CLAUDE_)/.test(key) || ['HOME', 'PATH', 'USER', 'SHELL'].includes(key))
    return t('is reserved: ttyl and Claude Code set it themselves')
  return null
}

/** What a typed name becomes: upper case, anything else as `_`. */
export const normalizeKey = (raw: string) => raw.toUpperCase().replace(/[^A-Z0-9_]/g, '_')

/**
 * Merges imported rows into the editor's: an imported key replaces the
 * same key's value, new keys go at the end, empty rows are dropped. Keys
 * ttyld would refuse come back in `skipped`.
 */
export function mergeEnv(rows: EnvRow[], incoming: EnvRow[]): { rows: EnvRow[]; skipped: string[] } {
  const next = rows.filter((r) => r.key || r.value).map((r) => ({ ...r }))
  const skipped: string[] = []
  for (const { key, value } of incoming) {
    if (envKeyProblem(key)) {
      skipped.push(key)
      continue
    }
    const at = next.find((r) => r.key === key)
    if (at) at.value = value
    else next.push({ key, value })
  }
  return { rows: next, skipped }
}

/** Rows into `PutWorkspace.env`, or the first problem. */
export function rowsToEnv(rows: EnvRow[]): { env: Record<string, string>; error?: string } {
  const env: Record<string, string> = {}
  for (const { key, value } of rows) {
    if (!key && !value) continue
    const problem = envKeyProblem(key)
    if (problem) return { env, error: key ? `${key} ${problem}` : t('A variable with the value "{value}…" needs a name', { value: value.slice(0, 12) }) }
    if (key in env) return { env, error: t('{key} is set twice', { key }) }
    env[key] = value
  }
  if (Object.keys(env).length > MAX_ENV) return { env, error: t('A workspace takes at most {n} variables', { n: MAX_ENV }) }
  return { env }
}

/**
 * GitHub repositories matching a search, best first: the name starting
 * with it, then the name containing it, then the owner or description.
 * Every word must match somewhere.
 */
export function searchRepos(repos: GithubRepo[], query: string, limit = 50): GithubRepo[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length) return repos.slice(0, limit)
  const scored: [number, number, GithubRepo][] = []
  repos.forEach((r, i) => {
    const full = r.full_name.toLowerCase()
    const name = full.slice(full.indexOf('/') + 1)
    const desc = (r.description ?? '').toLowerCase()
    let score = 0
    for (const w of words) {
      if (name.startsWith(w)) score += 3
      else if (name.includes(w)) score += 2
      else if (full.includes(w)) score += 1
      else if (desc.includes(w)) score += 0.5
      else return
    }
    scored.push([score, i, r])
  })
  return scored
    .sort((a, b) => b[0] - a[0] || a[1] - b[1])
    .slice(0, limit)
    .map((x) => x[2])
}

/**
 * A repository the form will add: a local checkout, one to clone, or a
 * source (a folder of checkouts, a `.code-workspace` file) that ttyld
 * resolves to several. `found` is what the source held when last looked at.
 */
export type RepoChoice =
  | { kind: 'local'; path: string }
  | { kind: 'github'; full_name: string; private?: boolean }
  | { kind: 'source'; source: SourceKind; path: string; excluded: string[]; found?: DetectedSource }

export const repoKey = (r: RepoChoice) => (r.kind === 'github' ? `github:${r.full_name}` : `${r.kind}:${r.path}`)

/** The sources among the choices, as the API takes them. */
export const sourcesOf = (choices: RepoChoice[]): WorkspaceSource[] =>
  choices.flatMap((c) => (c.kind === 'source' ? [{ kind: c.source, path: c.path, excluded: c.excluded }] : []))

/** A detected folder or file as a choice: a lone checkout is just a repository. */
export function choiceOf(d: DetectedSource): RepoChoice {
  if (d.kind === 'repo') return { kind: 'local', path: d.path }
  return { kind: 'source', source: d.kind, path: d.path, excluded: [], found: d }
}

/** How many of a source's repositories are ticked, out of how many. */
export function sourceCount(c: Extract<RepoChoice, { kind: 'source' }>): { on: number; all: number } | null {
  if (!c.found) return null
  const all = c.found.repos.length
  return { on: c.found.repos.filter((r) => !c.excluded.includes(r.path)).length, all }
}

/** Whether two choice lists say the same (order and unticks included). */
export const sameChoices = (a: RepoChoice[], b: RepoChoice[]) =>
  JSON.stringify(a.map((c) => [repoKey(c), c.kind === 'source' ? c.excluded : []])) ===
  JSON.stringify(b.map((c) => [repoKey(c), c.kind === 'source' ? c.excluded : []]))

/** The folder's last part, for a chip: `~/code/app` is `app`. */
export const baseName = (path: string) => path.replace(/\/+$/, '').split('/').pop() || path
