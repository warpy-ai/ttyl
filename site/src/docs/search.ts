// Full-text search over the docs, built in the browser from the same tokens
// the pages render from. Every page is split into sections at its ## and ###
// headings; a section matches when every word of the query is in its heading
// or its text.

import type { Token, Tokens } from 'marked'
import { plain, slugify } from './markdown.tsx'
import { PAGES, type DocPage } from './pages.ts'

export type Entry = {
  page: DocPage
  /** Heading id, '' for the top of the page. */
  id: string
  heading: string
  text: string
  hay: string
  headHay: string
}

function sections(page: DocPage): Entry[] {
  const out: Entry[] = []
  let cur = { id: '', heading: page.title, parts: [page.description] as string[] }
  let h = 0
  const flush = () => {
    const text = cur.parts.join(' ').replace(/\s+/g, ' ').trim()
    out.push({ page, id: cur.id, heading: cur.heading, text, hay: `${cur.heading} ${text}`.toLowerCase(), headHay: cur.heading.toLowerCase() })
  }
  for (const t of page.tokens as Token[]) {
    if (t.type === 'heading') {
      const hd = page.headings[h++]
      if ((t as Tokens.Heading).depth <= 3) {
        flush()
        cur = { id: hd?.id ?? slugify(plain((t as Tokens.Heading).tokens)), heading: hd?.text ?? '', parts: [] }
        continue
      }
    }
    // box-drawing diagrams read as noise in a snippet
    cur.parts.push(plain([t]).replace(/[\u2500-\u259F▶◀▲▼]+/g, ' '))
  }
  flush()
  return out
}

let INDEX: Entry[] | null = null
function index() {
  INDEX ??= PAGES.flatMap(sections)
  return INDEX
}

export type Group = { page: DocPage; hits: (Entry & { score: number })[]; score: number }

export function words(q: string) {
  return q
    .toLowerCase()
    .split(/\s+/)
    .map((w) => w.trim())
    .filter(Boolean)
}

export function search(q: string, perPage = 4): Group[] {
  const ws = words(q)
  if (!ws.length) return []
  const groups = new Map<string, Group>()
  for (const e of index()) {
    if (!ws.every((w) => e.hay.includes(w))) continue
    let score = 0
    for (const w of ws) {
      if (e.headHay.includes(w)) score += 10
      if (new RegExp(`(^|[^a-z0-9])${escape(w)}`).test(e.headHay)) score += 4
      if (e.page.title.toLowerCase().includes(w)) score += 3
      score += Math.min(3, count(e.hay, w))
    }
    if (!e.id) score += 2
    const g = groups.get(e.page.slug) ?? { page: e.page, hits: [], score: 0 }
    g.hits.push({ ...e, score })
    g.score = Math.max(g.score, score)
    groups.set(e.page.slug, g)
  }
  return [...groups.values()]
    .map((g) => {
      const hits = g.hits.sort((a, b) => b.score - a.score)
      // a page with several matching sections beats one lucky heading
      const rest = hits.slice(1).reduce((n, h) => n + h.score, 0)
      const about = ws.some((w) => `${g.page.title} ${g.page.description}`.toLowerCase().includes(w)) ? 6 : 0
      return { ...g, hits: hits.slice(0, perPage), score: g.score + Math.min(12, rest * 0.25) + about }
    })
    .sort((a, b) => b.score - a.score)
}

function count(hay: string, w: string) {
  let n = 0
  let i = hay.indexOf(w)
  while (i !== -1 && n < 10) {
    n++
    i = hay.indexOf(w, i + w.length)
  }
  return n
}

export function escape(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** About 160 characters of `text` around the first match. */
export function snippet(text: string, ws: string[], len = 160) {
  const low = text.toLowerCase()
  let at = -1
  for (const w of ws) {
    const i = low.indexOf(w)
    if (i !== -1 && (at === -1 || i < at)) at = i
  }
  if (at === -1 || text.length <= len) return text.length > len ? `${text.slice(0, len).trimEnd()}…` : text
  let start = Math.max(0, at - 50)
  if (start > 0) {
    const sp = text.indexOf(' ', start)
    if (sp !== -1 && sp < at) start = sp + 1
  }
  const end = Math.min(text.length, start + len)
  return `${start > 0 ? '…' : ''}${text.slice(start, end).trimEnd()}${end < text.length ? '…' : ''}`
}
