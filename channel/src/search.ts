// Web searches a mate runs, for its box in the app (Rare UI's web search).
// The worker watches the SDK's message stream: a WebSearch tool call starts
// a search, and its tool result carries the sources. Both become `search`
// frames with the call's id, so ttyld keeps one message per search.

import type { Request } from './protocol.ts'

export interface Source {
  title: string
  url: string
}

type SearchRequest = Extract<Request, { type: 'search' }>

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
    out.push({ title: s.title.trim() || url, url })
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
