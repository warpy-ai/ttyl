// A mate's web search, in its box: Rare UI's web search pill. It shimmers
// while the search runs and opens onto the sources once they land. Sources
// open in the system browser; their titles and URLs are plain text.

import { useState } from 'react'
import { OpenSourceContext, WebSearch, type WebSource } from './rare/web-search.tsx'
import type { SearchView } from '../lib/types.ts'

/** Only http(s) links are offered, and never more than twelve. */
export function toSources(search: SearchView): WebSource[] {
  return search.sources
    .filter((s) => /^https?:\/\//i.test(s.url))
    .slice(0, 12)
    .map((s, i) => ({ id: `${i}:${s.url}`, title: s.title.trim() || s.url, url: s.url }))
}

export function Search({ search, onOpen }: { search: SearchView; onOpen(url: string): void }) {
  // Results stay folded once a search is done, so a box with many searches
  // stays short; a click opens them.
  const [open, setOpen] = useState(false)
  const sources = toSources(search)
  return (
    <OpenSourceContext.Provider value={onOpen}>
      <WebSearch
        className="mate-search"
        sources={sources}
        status={search.status}
        query={search.query}
        open={open}
        onOpenChange={setOpen}
      />
    </OpenSourceContext.Provider>
  )
}
