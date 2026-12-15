// The side panel's Browser surface (#764, views/BrowserSurface.tsx): its
// pages are native webviews the app lays over the panel
// (app/src-tauri/src/pages.rs), not frames, and not ttyld's shared
// headless browser (lib/browser.ts). This is what the surface keeps: each
// Browser tab's pages, which one is in front, and the calls to the app.
//
// A Browser tab's pages are remembered per mate and tab, so they come back
// after a restart (loaded again, not as they were scrolled).

/** Where a page goes: logical points from the window's top left. */
export interface Rect {
  x: number
  y: number
  w: number
  h: number
}

/** What a page tells the surface (pages.rs `PageEvent`). */
export type PageEvent =
  | { kind: 'load'; id: string; url: string; loading: boolean }
  | { kind: 'title'; id: string; title: string }
  | { kind: 'popup'; id: string; url: string }

/** The app's native pages. The browser demo has none (`Bridge.pages` is null). */
export interface Pages {
  /** Opens page `id` on `url` at `r`, or shows it there if it is open. */
  open(id: string, url: string, r: Rect): Promise<void>
  place(id: string, r: Rect): Promise<void>
  /** Out of sight, still loaded. */
  hide(id: string): Promise<void>
  navigate(id: string, url: string): Promise<void>
  go(id: string, to: 'back' | 'forward' | 'reload'): Promise<void>
  close(id: string): Promise<void>
  /** Screenshots the page as it sits on screen now, into the bar as an attachment. */
  screenshot(id: string): Promise<void>
  onEvent(cb: (e: PageEvent) => void): () => void
}

export interface Page {
  id: string
  url: string
  title?: string
  loading?: boolean
}

export interface PageSet {
  pages: Page[]
  active: string | null
}

export const BLANK = 'about:blank'

export const newPageId = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`

/**
 * What the address bar means: a URL as typed (`https://…`), a host
 * (`localhost:3000` is http, the rest https), or words, which search.
 * Null for nothing at all.
 */
export function toUrl(input: string): string | null {
  const s = input.trim()
  if (!s) return null
  if (/^https?:\/\//i.test(s)) {
    try {
      return new URL(s).href
    } catch {
      return null
    }
  }
  if (s === BLANK) return s
  const local = /^(localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0)(:\d+)?(\/|$)/i.test(s)
  if (!/\s/.test(s) && (local || /^[^/\s]+\.[a-z]{2,}(:\d+)?(\/|$)/i.test(s) || /^[^/\s]+:\d+(\/|$)/.test(s))) {
    try {
      return new URL(`${local ? 'http' : 'https'}://${s}`).href
    } catch {
      // not a host after all: search it
    }
  }
  return `https://duckduckgo.com/?q=${encodeURIComponent(s)}`
}

/** The site's icon, for the tab strip; null for a page with no site. */
export function faviconUrl(url: string): string | null {
  try {
    const u = new URL(url)
    return u.protocol === 'http:' || u.protocol === 'https:' ? `${u.origin}/favicon.ico` : null
  } catch {
    return null
  }
}

/** A tab's label: its title, else its host, else "New tab" (the caller's words). */
export function pageLabel(p: Page, blank: string): string {
  if (p.title?.trim()) return p.title.trim()
  if (p.url === BLANK) return blank
  try {
    return new URL(p.url).host || p.url
  } catch {
    return p.url
  }
}

/** Applies a page's event to the set; the same set when it isn't one of its pages. */
export function applyEvent(set: PageSet, e: PageEvent): PageSet {
  if (e.kind === 'popup' || !set.pages.some((p) => p.id === e.id)) return set
  return {
    ...set,
    pages: set.pages.map((p) =>
      p.id !== e.id ? p : e.kind === 'title' ? { ...p, title: e.title } : { ...p, url: e.url, loading: e.loading, ...(e.url !== p.url && { title: undefined }) },
    ),
  }
}

/** Opens `url` as a new page after `after` (or last) and brings it in front. */
export function addPage(set: PageSet, url: string, after?: string | null): PageSet {
  const page: Page = { id: newPageId(), url }
  const at = after ? set.pages.findIndex((p) => p.id === after) : -1
  const pages = at < 0 ? [...set.pages, page] : [...set.pages.slice(0, at + 1), page, ...set.pages.slice(at + 1)]
  return { pages, active: page.id }
}

/** Closes a page; its neighbour takes the front if it was there. */
export function removePage(set: PageSet, id: string): PageSet {
  const i = set.pages.findIndex((p) => p.id === id)
  if (i < 0) return set
  const pages = set.pages.filter((p) => p.id !== id)
  const active = set.active === id ? (pages[Math.min(i, pages.length - 1)]?.id ?? null) : set.active
  return { pages, active }
}

/** Whether two spots are the same to the half point (no call for a sub-pixel jitter). */
export const sameRect = (a: Rect | null, b: Rect | null) =>
  !!a && !!b && Math.abs(a.x - b.x) < 0.5 && Math.abs(a.y - b.y) < 0.5 && Math.abs(a.w - b.w) < 0.5 && Math.abs(a.h - b.h) < 0.5

// ---- what each Browser tab holds, in memory and across restarts --------

const KEY = (mate: string, tab: string) => `ttyl.browser-pages.${mate}.${tab}`
const held = new Map<string, PageSet>()

/** Test-only: `bun test` shares this module across files, so a previous file's held pages would otherwise leak in. */
export const __resetHeldPagesForTests = () => held.clear()

export function loadPages(mate: string, tab: string): PageSet {
  const k = KEY(mate, tab)
  const mem = held.get(k)
  if (mem) return mem
  try {
    const raw = JSON.parse(localStorage.getItem(k) ?? 'null')
    const pages: Page[] = Array.isArray(raw?.pages)
      ? raw.pages
          .filter((p: unknown): p is Page => typeof (p as Page)?.id === 'string' && /^[\w-]{1,64}$/.test((p as Page).id) && typeof (p as Page).url === 'string')
          .map((p: Page) => ({ id: p.id, url: p.url, ...(typeof p.title === 'string' && { title: p.title }) }))
      : []
    const active = pages.some((p) => p.id === raw?.active) ? (raw.active as string) : (pages[0]?.id ?? null)
    return { pages, active }
  } catch {
    return { pages: [], active: null }
  }
}

export function savePages(mate: string, tab: string, set: PageSet) {
  const k = KEY(mate, tab)
  held.set(k, set)
  try {
    localStorage.setItem(k, JSON.stringify({ pages: set.pages.map(({ id, url, title }) => ({ id, url, title })), active: set.active }))
  } catch {}
}

/** The Browser tab closed: its pages close and are forgotten. */
export function dropPages(pages: Pages | null, mate: string, tab: string) {
  const set = loadPages(mate, tab)
  for (const p of set.pages) void pages?.close(p.id).catch(() => {})
  held.delete(KEY(mate, tab))
  try {
    localStorage.removeItem(KEY(mate, tab))
  } catch {}
}
