// Web searches a mate runs, for its box in the app (Rare UI's web search).
// Claude: a WebSearch tool call starts a search, and its tool result carries
// the sources. Codex: a finished webSearch item carries both. ACP: a tool
// call an agent titles as a web search, and its result's text. Each becomes
// `search` frames with the call's id, so ttyld keeps one message per search.

import type { Request } from './protocol.ts'

export interface Source {
  title: string
  url: string
}

export type SearchRequest = Extract<Request, { type: 'search' }>

const MAX_SOURCES = 12

/** Claude Code's web search tool. */
export const SEARCH_TOOL = 'WebSearch'

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null

function blocks(message: unknown): Record<string, unknown>[] {
  const content = isRecord(message) && isRecord(message.message) ? message.message.content : undefined
  return Array.isArray(content) ? content.filter(isRecord) : []
}

function clean(sources: Source[]): Source[] {
  const seen = new Set<string>()
  const out: Source[] = []
  for (const s of sources) {
    const url = s.url.trim()
    if (!/^https?:\/\/\S+$/i.test(url) || seen.has(url)) continue
    seen.add(url)
    out.push({ title: s.title.replace(/\s+/g, ' ').trim() || url, url })
    if (out.length === MAX_SOURCES) break
  }
  return out
}

function fromList(list: unknown): Source[] {
  if (!Array.isArray(list)) return []
  return list
    .filter(isRecord)
    .filter((x) => typeof x.url === 'string')
    .map((x) => ({ title: typeof x.title === 'string' ? x.title : '', url: x.url as string }))
}

function text(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .filter(isRecord)
    .map((c) => (typeof c.text === 'string' ? c.text : ''))
    .join('\n')
}

/**
 * Sources from a WebSearch result. Prefers the structured result the SDK
 * attaches (`tool_use_result`), then the `Links: [...]` list in the text
 * Claude Code hands the model, then bare markdown links.
 */
export function parseSources(content: unknown, structured?: unknown): Source[] {
  if (isRecord(structured) && Array.isArray(structured.results)) {
    const found = structured.results.flatMap((r) => (isRecord(r) ? fromList(r.content) : []))
    if (found.length) return clean(found)
  }
  const body = text(content)
  const out: Source[] = []
  for (const m of body.matchAll(/Links:\s*(\[[\s\S]*?\])\s*(?:\n|$)/g)) {
    try {
      out.push(...fromList(JSON.parse(m[1]!)))
    } catch {
      // Not JSON after all; the markdown fallback below may still find them.
    }
  }
  if (out.length === 0) {
    for (const m of body.matchAll(/\[([^\]\n]{1,200})\]\((https?:\/\/[^)\s]+)\)/g)) out.push({ title: m[1]!, url: m[2]! })
  }
  return clean(out)
}

/** Follows one session's stream and returns the frames to send for each message. */
export function searchTracker() {
  const open = new Map<string, string>()
  return (message: unknown): SearchRequest[] => {
    if (!isRecord(message)) return []
    // A subagent's searches belong to its own panel, not the mate's box.
    if (message.parent_tool_use_id != null) return []
    const out: SearchRequest[] = []
    if (message.type === 'assistant') {
      for (const b of blocks(message)) {
        if (b.type !== 'tool_use' || b.name !== SEARCH_TOOL || typeof b.id !== 'string') continue
        const query = isRecord(b.input) && typeof b.input.query === 'string' ? b.input.query.trim() : ''
        if (!query || open.has(b.id)) continue
        open.set(b.id, query)
        out.push({ type: 'search', id: b.id, query, status: 'searching', sources: [] })
      }
    } else if (message.type === 'user') {
      for (const b of blocks(message)) {
        if (b.type !== 'tool_result' || typeof b.tool_use_id !== 'string') continue
        const query = open.get(b.tool_use_id)
        if (query === undefined) continue
        open.delete(b.tool_use_id)
        // A refused or failed search ends with no sources.
        const sources = b.is_error ? [] : parseSources(b.content, message.tool_use_result)
        out.push({ type: 'search', id: b.tool_use_id, query, status: 'done', sources })
      }
    }
    return out
  }
}

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '')

/**
 * A finished Codex webSearch item as a frame. Codex names the query only
 * when the item ends (item/started carries `query: ""`), so a search is one
 * frame. Opening a page or finding in one is no search, and an item with
 * no query (action `other`) has nothing to show.
 */
export function codexSearch(item: unknown): SearchRequest | null {
  if (!isRecord(item) || item.type !== 'webSearch' || typeof item.id !== 'string') return null
  const action = isRecord(item.action) ? item.action : {}
  if (action.type === 'openPage' || action.type === 'findInPage') return null
  const queries = Array.isArray(action.queries) ? action.queries.filter((q) => typeof q === 'string') : []
  const query = str(item.query) || str(action.query) || queries.join(', ').trim()
  if (!query) return null
  return { type: 'search', id: item.id, query, status: 'done', sources: clean(fromList(item.results)) }
}

/**
 * How each ACP agent titles a web search; a group, where there is one, holds
 * the query (test/fixtures/web-search.json). The tool kind can't say: grep,
 * glob and ls are `search` too, and OpenCode files its web search under `other`.
 */
const ACP_SEARCH_TITLES = [
  /^Searching the web for: "(.*)"$/s, // Gemini CLI
  /^"(.*)" on Web$/s, // Antigravity
  /^Web search: "?(.*?)"?$/is, // Cursor; OpenCode once it ends
  /^websearch$/, // OpenCode while it runs
]

/** A web search's query, '' while the agent hasn't said it; null for any other tool call. */
function acpQuery(u: Record<string, unknown>): string | null {
  const title = str(u.title)
  const m = ACP_SEARCH_TITLES.map((re) => re.exec(title)).find(Boolean)
  if (!m && u.name !== 'search_web') return null
  const raw = isRecord(u.rawInput) ? u.rawInput : {}
  return str(raw.query) || str(raw.searchTerm) || str(m?.[1])
}

/** Sources in a finished call's text: Exa's `Title:` and `URL:` lines (OpenCode), else links. */
function acpSources(u: Record<string, unknown>): Source[] {
  const body = (Array.isArray(u.content) ? u.content : [])
    .map((c) => (isRecord(c) && isRecord(c.content) && typeof c.content.text === 'string' ? c.content.text : ''))
    .join('\n')
  const pairs = [...body.matchAll(/^Title: (.*)\r?\nURL: (https?:\/\/\S+)/gm)].map((m) => ({ title: m[1]!, url: m[2]! }))
  return pairs.length ? clean(pairs) : parseSources(body)
}

/** Follows one ACP session's tool call updates and returns the frames to send for each. */
export function acpSearchTracker() {
  /** Open web searches by tool call id, with their query once the agent said it. */
  const open = new Map<string, string>()
  const done = (id: string, query: string, sources: Source[]): SearchRequest[] => (query ? [{ type: 'search', id, query, status: 'done', sources }] : [])
  return {
    update(u: unknown): SearchRequest[] {
      if (!isRecord(u) || typeof u.toolCallId !== 'string') return []
      if (u.sessionUpdate !== 'tool_call' && u.sessionUpdate !== 'tool_call_update') return []
      const id = u.toolCallId
      const said = acpQuery(u)
      if (said === null && !open.has(id)) return []
      const known = open.get(id) ?? ''
      const query = said || known
      if (u.status === 'completed' || u.status === 'failed') {
        open.delete(id)
        return done(id, query, u.status === 'completed' ? acpSources(u) : [])
      }
      open.set(id, query)
      return query && !known ? [{ type: 'search', id, query, status: 'searching', sources: [] }] : []
    },
    /** Ends the searches still open when the turn ends, so none keeps searching in the box. */
    end(): SearchRequest[] {
      const out = [...open].flatMap(([id, query]) => done(id, query, []))
      open.clear()
      return out
    },
  }
}
