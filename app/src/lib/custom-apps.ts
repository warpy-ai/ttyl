// "Add custom app" in the Apps tab (docs/SPEC.md, "Integrations"): reading
// what a vendor's docs give you (an `mcpServers` block, a VS Code or Zed
// config, or a `claude mcp add` line) into the form, and the form into the
// request ttyld takes. Kept apart from the view so it can be tested.

import { t } from './i18n/index.ts'

/** The form's way in: a remote server, a command, or something pasted. */
export type CustomMode = 'url' | 'command' | 'paste'

/** One server read from pasted text, or the form as the owner fills it. */
export interface CustomServer {
  name: string
  url?: string
  /** The whole command line, words quoted where they need it. */
  command?: string
  /** `auto` asks the server whether it wants a sign-in. */
  signIn: 'auto' | 'browser' | 'none' | 'key'
  /** Header (for `url`) or variable (for `command`) rows. An empty value still needs filling. */
  keys: { name: string; value: string }[]
}

/** The body of `POST /v1/custom-apps`. */
export interface AddCustomApp {
  name: string
  url?: string
  command?: string
  args?: string[]
  sign_in?: 'browser' | 'none'
  headers?: Record<string, string>
  env?: Record<string, string>
  profiles?: string[]
}

/** Splits a command line like a shell does: spaces apart, quotes kept together. */
export function splitArgs(line: string): string[] {
  const out: string[] = []
  let cur = ''
  let quote: '"' | "'" | null = null
  let any = false
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!
    if (quote) {
      if (c === quote) quote = null
      else if (c === '\\' && quote === '"' && i + 1 < line.length) cur += line[++i]
      else cur += c
    } else if (c === '"' || c === "'") {
      quote = c
      any = true
    } else if (c === '\\' && i + 1 < line.length) {
      cur += line[++i]
      any = true
    } else if (/\s/.test(c)) {
      if (cur || any) out.push(cur)
      cur = ''
      any = false
    } else {
      cur += c
    }
  }
  if (cur || any) out.push(cur)
  return out
}

/** Joins words back into a line `splitArgs` reads the same way. */
export function joinArgs(words: string[]): string {
  return words.map((w) => (w && /^[\w@%+=:,./-]+$/.test(w) ? w : `'${w.replace(/'/g, `'\\''`)}'`)).join(' ')
}

/** A value the docs left for you to fill: `<YOUR_KEY>`, `${input:token}`, `your-api-key`. */
export function isPlaceholder(v: string): boolean {
  const s = v.trim()
  if (!s) return true
  if (/^<[^>]*>$/.test(s) || /\$\{[^}]*\}/.test(s) || /^\{\{.*\}\}$/.test(s)) return true
  return /\b(your|my)[-_ ]?(api[-_ ]?)?(key|token|secret)\b/i.test(s) || /^(x{4,}|\*{4,}|\.{3,})$/i.test(s)
}

/** A value with the docs' placeholder taken out: `Bearer <KEY>` → `Bearer `, `<KEY>` → ``. */
export function clearPlaceholder(v: string): string {
  if (isPlaceholder(v)) return ''
  const left = v.replace(/<[^>]*>|\$\{[^}]*\}|\{\{[^}]*\}\}/g, '')
  return left === v ? v : left.trim() ? `${left.trim()} ` : ''
}

/** A value that is only a scheme still needs its key: `Bearer`. */
const bareScheme = (v: string) => /^(bearer|token|basic|apikey)$/i.test(v.trim())

const keyRows = (o: unknown): { name: string; value: string }[] =>
  o && typeof o === 'object' && !Array.isArray(o)
    ? Object.entries(o as Record<string, unknown>).map(([name, v]) => {
        const value = typeof v === 'string' ? v : String(v ?? '')
        return { name, value: clearPlaceholder(value) }
      })
    : []

/** One server object from a config, whatever the app that wrote it calls things. */
function readServer(name: string, raw: unknown): CustomServer | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const o = raw as Record<string, unknown>
  const url = [o.url, o.serverUrl, o.httpUrl, o.uri].find((x): x is string => typeof x === 'string')
  if (url) {
    const keys = keyRows(o.headers)
    return { name, url: url.trim(), signIn: keys.length ? 'key' : 'auto', keys }
  }
  // Zed nests the command: { command: { path, args, env } }.
  const nested = o.command && typeof o.command === 'object' ? (o.command as Record<string, unknown>) : null
  const program = typeof o.command === 'string' ? o.command : typeof nested?.path === 'string' ? nested.path : null
  if (!program) return null
  const args = (Array.isArray(o.args) ? o.args : Array.isArray(nested?.args) ? nested!.args : []) as unknown[]
  const words = args.length ? [program, ...args.map(String)] : splitArgs(program)
  const keys = keyRows(o.env ?? nested?.env)
  return { name, command: joinArgs(words), signIn: keys.length ? 'key' : 'none', keys }
}

/** "github-mcp" → "Github MCP"; "notion" → "Notion". */
export function displayName(id: string): string {
  return id
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((w) => (/^(mcp|api|ai|db|sql|ui)$/i.test(w) ? w.toUpperCase() : w[0]!.toUpperCase() + w.slice(1)))
    .join(' ')
}

/** `claude mcp add [--transport http] [-e K=V] [-H "K: V"] name url-or-command…`. */
function readClaudeLine(line: string): CustomServer[] | string {
  const words = splitArgs(line.replace(/\\\n/g, ' '))
  const at = words.findIndex((w, i) => w === 'add' && words[i - 1] === 'mcp')
  if (at < 0) return t('Only `claude mcp add` lines can be read.')
  const rest = words.slice(at + 1)
  const env: { name: string; value: string }[] = []
  const headers: { name: string; value: string }[] = []
  const plain: string[] = []
  let transport = 'stdio'
  for (let i = 0; i < rest.length; i++) {
    const w = rest[i]!
    if (w === '--') {
      plain.push(...rest.slice(i + 1))
      break
    }
    const [flag, inline] = w.startsWith('--') && w.includes('=') ? [w.slice(0, w.indexOf('=')), w.slice(w.indexOf('=') + 1)] : [w, undefined]
    const value = () => inline ?? rest[++i] ?? ''
    if (flag === '-t' || flag === '--transport') transport = value()
    else if (flag === '-e' || flag === '--env') {
      const kv = value()
      const eq = kv.indexOf('=')
      if (eq > 0) env.push({ name: kv.slice(0, eq), value: clearPlaceholder(kv.slice(eq + 1)) })
    } else if (flag === '-H' || flag === '--header') {
      const kv = value()
      const colon = kv.indexOf(':')
      if (colon > 0) {
        const v = kv.slice(colon + 1).trim()
        headers.push({ name: kv.slice(0, colon).trim(), value: clearPlaceholder(v) })
      }
    } else if (flag === '-s' || flag === '--scope' || flag === '--client-id' || flag === '--client-secret' || flag === '--callback-port') value()
    else if (w.startsWith('-') && plain.length === 0) continue
    else plain.push(w)
  }
  const [id, ...target] = plain
  if (!id || target.length === 0) return t('The line needs a name and then the address or command.')
  if (transport === 'http' || transport === 'sse' || /^https?:\/\//.test(target[0]!)) {
    return [{ name: displayName(id), url: target[0], signIn: headers.length ? 'key' : 'auto', keys: headers }]
  }
  return [{ name: displayName(id), command: joinArgs(target), signIn: env.length ? 'key' : 'none', keys: env }]
}

/**
 * Reads the servers in what the owner pasted: an `mcpServers` block (Claude,
 * Cursor), `servers` (VS Code), `context_servers` (Zed), a map of servers, a
 * single server, or a `claude mcp add` line.
 */
export function parseServers(text: string): CustomServer[] | string {
  const raw = text.trim()
  if (!raw) return t('Paste a server’s JSON or a `claude mcp add` line first.')
  if (/^claude\s/.test(raw) || /\bclaude\s+mcp\s+add\b/.test(raw)) return readClaudeLine(raw)
  let v: unknown
  try {
    v = JSON.parse(raw)
  } catch {
    // Docs often show the inner part only: `"name": { … }`.
    try {
      v = JSON.parse(`{${raw.replace(/,\s*$/, '')}}`)
    } catch {
      return t('That isn’t JSON this can read. Paste the whole block from the docs, braces included.')
    }
  }
  if (!v || typeof v !== 'object' || Array.isArray(v)) return t('That JSON has no server in it.')
  const o = v as Record<string, unknown>
  const one = readServer('', o)
  if (one) return [one]
  const inner = (o.mcp as Record<string, unknown> | undefined)?.servers ?? o.mcpServers ?? o.servers ?? o.context_servers ?? o
  if (!inner || typeof inner !== 'object') return t('That JSON has no server in it.')
  const found = Object.entries(inner as Record<string, unknown>)
    .map(([id, raw]) => readServer(displayName(id), raw))
    .filter((s): s is CustomServer => s !== null)
  return found.length ? found : t('That JSON has no server in it.')
}

/** What's still missing before the form can be sent, or null. */
export function formProblem(s: CustomServer, mode: 'url' | 'command'): string | null {
  if (!s.name.trim()) return t('Give it a name.')
  if (mode === 'url') {
    const u = s.url?.trim() ?? ''
    if (!u) return t('Add the server’s address.')
    if (!/^https:\/\//.test(u) && !/^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/.test(u)) {
      return t('The address starts with https:// (http works only on this Mac).')
    }
  } else if (!splitArgs(s.command ?? '').length) return t('Add the command that starts the server.')
  if (s.signIn === 'key') {
    const rows = s.keys.filter((k) => k.name.trim() || k.value.trim())
    if (!rows.length) return mode === 'url' ? t('Add the header with your key.') : t('Add the variable with your key.')
    const empty = rows.find((k) => !k.name.trim() || !k.value.trim() || bareScheme(k.value))
    if (empty) return empty.name.trim() ? t('Fill in {name}.', { name: empty.name.trim() }) : t('Every key needs a name.')
  }
  return null
}

/** The form as the request ttyld takes. */
export function toRequest(s: CustomServer, mode: 'url' | 'command', profiles: string[] | undefined): AddCustomApp {
  const keys = s.signIn === 'key' ? Object.fromEntries(s.keys.filter((k) => k.name.trim()).map((k) => [k.name.trim(), k.value.trim()])) : {}
  const base: AddCustomApp = { name: s.name.trim(), ...(profiles ? { profiles } : {}) }
  if (mode === 'url') {
    return {
      ...base,
      url: s.url!.trim(),
      ...(s.signIn === 'browser' || s.signIn === 'none' ? { sign_in: s.signIn } : {}),
      ...(Object.keys(keys).length ? { headers: keys } : {}),
    }
  }
  const [command, ...args] = splitArgs(s.command ?? '')
  return { ...base, command, args, ...(Object.keys(keys).length ? { env: keys } : {}) }
}
