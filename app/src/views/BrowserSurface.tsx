// The side panel's Browser surface (#764): a tab strip of pages, back,
// forward, reload, an address bar, open-in-browser and more, and the page
// itself edge to edge below them.
//
// The page is a native webview the app lays over the spot this view keeps
// for it (`.bsurf-page`, lib/pages.ts, src-tauri pages.rs): no frame. The
// spot is measured every frame and the page moved only when it moved; when
// something of the app's covers the spot (a menu, a sheet, the palette) or
// the view goes away, the page hides, since a native view would draw over it.
//
// Mates' `browser_open` tabs (ttyld's shared headless browser, lib/browser.ts)
// show in the strip too (#794): the panel polls them (no live screencast,
// `GET /v1/workspaces/{n}/browser/tabs`) and opening one copies its address
// into a page of its own, since the shared browser's tab isn't a native page.

import { useEffect, useRef, useState, type CSSProperties } from 'react'
import type { Bridge } from '../lib/bridge.ts'
import { addressParts, type BrowserTab } from '../lib/browser.ts'
import { tintVar } from '../lib/glyphs.tsx'
import { t } from '../lib/i18n/index.ts'
import type { MateView } from '../lib/types.ts'
import {
  BLANK,
  addPage,
  applyEvent,
  faviconUrl,
  loadPages,
  pageLabel,
  removePage,
  sameRect,
  savePages,
  toUrl,
  type PageSet,
  type Rect,
} from '../lib/pages.ts'
import { HeaderMenu } from './HeaderMenu.tsx'
import './browser.css'

interface Props {
  bridge: Bridge
  mate: string
  /** The side panel tab this surface is (`surface:browser[:n]`). */
  tab: string
  /** The workspace, for the mates' shared `browser_open` tabs shown beside its own. */
  n: number
  mates: MateView[]
  /** Its tab is the one in front: hidden, the page goes and the strip stops polling (#1086). */
  visible?: boolean
}

/** How often the panel checks for mates' `browser_open` tabs. */
const SHARED_POLL_MS = 4000

/** Whether the app's own page covers any of `el`'s spot: a menu or sheet over it. */
function covered(el: HTMLElement, r: DOMRect): boolean {
  const pts: [number, number][] = [
    [r.left + r.width / 2, r.top + r.height / 2],
    [r.left + 4, r.top + 4],
    [r.right - 4, r.top + 4],
    [r.left + 4, r.bottom - 4],
    [r.right - 4, r.bottom - 4],
  ]
  return pts.some(([x, y]) => {
    const hit = document.elementFromPoint(x, y)
    return hit != null && hit !== el && !el.contains(hit)
  })
}

export function BrowserSurface({ bridge, mate, tab, n, mates, visible = true }: Props) {
  const pages = bridge.pages
  const [set, setSet] = useState<PageSet>(() => {
    const s = loadPages(mate, tab)
    return s.pages.length ? s : addPage(s, BLANK)
  })
  const [address, setAddress] = useState('')
  const [editing, setEditing] = useState(false)
  const [more, setMore] = useState(false)
  const [shared, setShared] = useState<BrowserTab[]>([])
  const spot = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const page = set.pages.find((p) => p.id === set.active) ?? null

  // Mates' browser_open tabs, polled rather than watched: a watch would
  // start the shared browser's screencast for a strip that never shows it.
  useEffect(() => {
    if (!visible) return
    let dead = false
    const poll = () =>
      void bridge
        .api<{ tabs?: BrowserTab[] }>('GET', `/v1/workspaces/${n}/browser/tabs`)
        .then((p) => dead || setShared(p.tabs?.filter((t) => t.owner_id) ?? []))
        .catch(() => {})
    poll()
    const id = setInterval(poll, SHARED_POLL_MS)
    return () => {
      dead = true
      clearInterval(id)
    }
  }, [bridge, n, visible])

  const update = (f: (s: PageSet) => PageSet) =>
    setSet((s) => {
      const next = f(s)
      if (next !== s) savePages(mate, tab, next)
      return next
    })
  useEffect(() => savePages(mate, tab, set), [mate, tab])

  // What the pages say: where they went, their titles, links for a new tab.
  useEffect(() => {
    if (!pages) return
    return pages.onEvent((e) => {
      if (e.kind === 'popup') update((s) => (s.pages.some((p) => p.id === e.id) ? addPage(s, e.url, e.id) : s))
      else update((s) => applyEvent(s, e))
    })
  }, [pages, mate, tab])

  // The page in front follows its spot; the others, and this one once the
  // view is gone or covered, hide. A new tab has no webview until it has
  // an address: the spot shows its note.
  const active = page?.id ?? null
  const web = !!page && page.url !== BLANK
  const activeUrl = useRef(page?.url ?? BLANK)
  activeUrl.current = page?.url ?? BLANK
  useEffect(() => {
    if (!pages || !active || !web || !visible) return
    let last: Rect | null = null
    let shown = false
    let frame = 0
    const tick = () => {
      frame = requestAnimationFrame(tick)
      const el = spot.current
      const r = el?.getBoundingClientRect()
      const onScreen = !!el && !!r && el.isConnected && r.width > 1 && r.height > 1 && !document.hidden && !covered(el, r)
      if (!onScreen) {
        if (shown) (void pages.hide(active).catch(() => {}), (shown = false))
        return
      }
      const now = { x: r.left, y: r.top, w: r.width, h: r.height }
      if (!shown) {
        shown = true
        last = now
        void pages.open(active, activeUrl.current, now).catch(() => {})
      } else if (!sameRect(last, now)) {
        last = now
        void pages.place(active, now).catch(() => {})
      }
    }
    tick()
    return () => {
      cancelAnimationFrame(frame)
      void pages.hide(active).catch(() => {})
    }
  }, [pages, active, web, visible])

  // Another tab in front: its address, or an empty bar ready for one.
  useEffect(() => {
    const blank = !page || page.url === BLANK
    setAddress(blank ? '' : page.url)
    setEditing(blank)
    if (blank) input.current?.focus()
  }, [active])

  const go = (to: 'back' | 'forward' | 'reload') => active && void pages?.go(active, to).catch(() => {})
  const navigate = (raw: string) => {
    const url = toUrl(raw)
    if (!url || !active) return
    update((s) => ({ ...s, pages: s.pages.map((p) => (p.id === active ? { ...p, url, title: undefined } : p)) }))
    void pages?.navigate(active, url).catch(() => {})
  }
  const newTab = () => update((s) => addPage(s, BLANK))
  const closeTab = (id: string) => {
    void pages?.close(id).catch(() => {})
    update((s) => {
      const next = removePage(s, id)
      return next.pages.length ? next : addPage(next, BLANK)
    })
  }
  // Not the shared browser's own tab: a page of ours, started at the same address.
  const openShared = (url: string) => update((s) => addPage(s, url))
  const { host, rest } = addressParts(web ? page.url : undefined)

  return (
    <div className="bsurf browser-pane">
      <div className="bsurf-tabs" role="tablist" aria-label={t('Pages')}>
        {set.pages.map((p) => {
          const icon = faviconUrl(p.url)
          const name = pageLabel(p, t('New tab'))
          return (
            <div key={p.id} role="tab" aria-selected={p.id === active} className={`bsurf-tab${p.id === active ? ' on' : ''}`} title={p.url === BLANK ? name : `${name}\n${p.url}`} onClick={() => update((s) => ({ ...s, active: p.id }))}>
              <span className="bsurf-icon" aria-hidden>
                {icon && <img src={icon} alt="" onError={(e) => (e.currentTarget.style.visibility = 'hidden')} />}
              </span>
              <span className="bsurf-name">{name}</span>
              <button
                className="bsurf-x"
                aria-label={t('Close {name}', { name })}
                onClick={(e) => {
                  e.stopPropagation()
                  closeTab(p.id)
                }}
              >
                <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden>
                  <path d="M6 6l12 12M18 6L6 18" />
                </svg>
              </button>
            </div>
          )
        })}
        {shared.length > 0 && <span className="bsurf-sep" aria-hidden />}
        {shared.map((st) => {
          const owner = mates.find((m) => m.id === st.owner_id)
          const icon = faviconUrl(st.url)
          const name = st.title || st.url
          return (
            <div
              key={st.id}
              role="tab"
              className="bsurf-tab shared"
              title={`${owner?.name ?? st.owner ?? ''}: ${name}\n${st.url}`}
              style={{ '--who': owner ? tintVar(owner.slot) : 'var(--text-dim)' } as CSSProperties}
              onClick={() => openShared(st.url)}
            >
              <span className="bsurf-icon" aria-hidden>
                {icon && <img src={icon} alt="" onError={(e) => (e.currentTarget.style.visibility = 'hidden')} />}
              </span>
              <span className="bsurf-name">{name}</span>
              <span className="bsurf-owner-dot" aria-hidden />
            </div>
          )
        })}
        <button className="browser-nav bsurf-new" aria-label={t('New tab')} title={t('New tab')} onClick={newTab}>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden>
            <path d="M12 5v14M5 12h14" />
          </svg>
        </button>
      </div>
      <div className="browser-bar bsurf-bar">
        <button className="browser-nav" aria-label={t('Back')} title={t('Back')} disabled={!web || !pages} onClick={() => go('back')}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d="M15 6l-6 6 6 6" />
          </svg>
        </button>
        <button className="browser-nav" aria-label={t('Forward')} title={t('Forward')} disabled={!web || !pages} onClick={() => go('forward')}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d="M9 6l6 6-6 6" />
          </svg>
        </button>
        <button className="browser-nav" aria-label={t('Reload')} title={t('Reload')} disabled={!web || !pages} onClick={() => go('reload')}>
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d="M20 12a8 8 0 1 1-2.5-5.8M20 4v5h-5" />
          </svg>
        </button>
        <label className="browser-address">
          <span className={`browser-dot${web && !page.loading ? ' on' : ''}`} aria-hidden />
          {editing || !host ? (
            <input
              ref={input}
              autoFocus={editing}
              value={address}
              placeholder={t('localhost:3000 or a URL')}
              aria-label={t('Address')}
              spellCheck={false}
              onFocus={(e) => (setEditing(true), e.target.select())}
              onBlur={() => setEditing(false)}
              onChange={(e) => setAddress(e.target.value)}
              onKeyDown={(e) => {
                const field = e.currentTarget
                if (e.key === 'Escape') return field.blur()
                if (e.key !== 'Enter' || !field.value.trim()) return
                navigate(field.value)
                field.blur()
              }}
            />
          ) : (
            <button className="browser-url" onClick={() => (setAddress(page!.url), setEditing(true))} title={page!.url}>
              <span className="host">{host}</span>
              {rest}
            </button>
          )}
        </label>
        <button className="browser-nav" aria-label={t('Screenshot')} title={t('Screenshot')} disabled={!web || !pages} onClick={() => page && void pages?.screenshot(page.id).catch(() => {})}>
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d="M4 8a2 2 0 0 1 2-2h1l1.2-1.6A2 2 0 0 1 9.8 3.6h4.4a2 2 0 0 1 1.6.8L17 6h1a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z" />
            <circle cx="12" cy="13" r="3.5" />
          </svg>
        </button>
        <button className="browser-nav" aria-label={t('Open in your browser')} title={t('Open in your browser')} disabled={!web || !page.url.startsWith('https://')} onClick={() => page && void bridge.openUrl(page.url).catch(() => {})}>
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" />
          </svg>
        </button>
        <HeaderMenu
          open={more}
          setOpen={setMore}
          className="bsurf-more"
          label={t('More')}
          title={t('More')}
          button={
            <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
              <circle cx="5" cy="12" r="1.8" />
              <circle cx="12" cy="12" r="1.8" />
              <circle cx="19" cy="12" r="1.8" />
            </svg>
          }
        >
          <button role="menuitem" disabled={!web} onClick={() => (setMore(false), page && void bridge.copyText(page.url).catch(() => {}))}>
            {t('Copy link')}
          </button>
          <button role="menuitem" onClick={() => (setMore(false), newTab())}>
            {t('New tab')}
          </button>
          <button role="menuitem" disabled={!page} onClick={() => (setMore(false), page && closeTab(page.id))}>
            {t('Close tab')}
          </button>
        </HeaderMenu>
      </div>
      <div ref={spot} className="bsurf-page">
        {!pages ? <div className="bsurf-note">{t('Pages open here in the ttyl app.')}</div> : !web && <div className="bsurf-note">{t('Type an address above to open a page.')}</div>}
      </div>
    </div>
  )
}
