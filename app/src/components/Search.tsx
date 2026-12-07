// A mate's web search, in its reply: a well with the query, how many sources
// it found, and the first three of them; the rest fold behind "Show more".
// The header shimmers while the search runs. Sources open in the system
// browser; their titles and URLs come from the session and are plain text.

import { useState } from 'react'
import { t, tn } from '../lib/i18n/index.ts'
import type { SearchView } from '../lib/types.ts'

export interface Source {
  id: string
  title: string
  url: string
  /** The host, without `www.`. */
  site: string
}

/** The sources shown before "Show more". */
const FOLDED = 3

/** Only http(s) links are offered, and never more than twelve. */
export function toSources(search: SearchView): Source[] {
  return search.sources
    .filter((s) => /^https?:\/\//i.test(s.url))
    .slice(0, 12)
    .map((s, i) => ({ id: `${i}:${s.url}`, title: s.title.trim() || s.url, url: s.url, site: siteOf(s.url) }))
}

function siteOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return url
  }
}

/** The letter on a source's tile: the site's own name, so `developer.apple.com` is A. */
export function siteLetter(site: string): string {
  const labels = site.split('.')
  return (labels.length > 1 ? labels[labels.length - 2]! : labels[0]!).charAt(0).toUpperCase()
}

/** The header: what it searches for, or searched. */
export function searchLabel(search: SearchView): string {
  return search.status === 'searching' ? t('Searching “{query}”', { query: search.query }) : t('Searched “{query}”', { query: search.query })
}

export function Search({ search, onOpen }: { search: SearchView; onOpen(url: string): void }) {
  const [all, setAll] = useState(false)
  const sources = toSources(search)
  const shown = all ? sources : sources.slice(0, FOLDED)
  const more = sources.length - FOLDED
  const searching = search.status === 'searching'
  return (
    <div className="web-search reply-well" data-status={search.status} aria-busy={searching}>
      <p className="ws-head">
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden>
          <circle cx="12" cy="12" r="9" />
          <path d="M3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18" />
        </svg>
        <span className={`ws-query${searching ? ' shim' : ''}`}>{searchLabel(search)}</span>
        {sources.length > 0 && <span className="ws-count">{tn(sources.length, '{n} source', '{n} sources')}</span>}
      </p>
      {shown.length > 0 && (
        <ol className="ws-sources">
          {shown.map((s) => (
            <li key={s.id}>
              <button type="button" className="ws-source" title={s.url} onClick={() => onOpen(s.url)}>
                <span className="ws-tile" aria-hidden>
                  {siteLetter(s.site)}
                </span>
                <span className="ws-title">{s.title}</span>
                <span className="ws-site">{s.site}</span>
              </button>
            </li>
          ))}
        </ol>
      )}
      {more > 0 && (
        <button type="button" className="ws-more" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? t('Show fewer sources') : tn(more, 'Show {n} more source', 'Show {n} more sources')}
        </button>
      )}
    </div>
  )
}
