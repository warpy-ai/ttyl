// The docs at /docs/: a collapsible sidebar of groups (each one Rare UI's hook
// sidebar), the page in the middle, Rare UI's rail TOC on the right and a ⌘K
// search over every page. Navigation stays in the page (history.pushState),
// so the sidebar's rail can glide from page to page.

import { ChevronDown, ChevronLeft, ChevronRight, Menu, PanelLeft, Search as SearchIcon, X } from 'lucide-react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { Mark, Wordmark } from '@/components/brand.tsx'
import { GitHubIcon, REPO } from '@/components/chrome.tsx'
import { HookSidebar } from '@/components/rare/hook-sidebar.tsx'
import { RailToc } from '@/components/rare/rail-toc.tsx'
import { Markdown } from './markdown.tsx'
import { GROUPS, PAGES, pageFor } from './pages.ts'
import { SearchModal } from './Search.tsx'
import { href, t, tx } from '@/i18n.ts'

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent)
const MOD = isMac ? '⌘' : 'Ctrl '

function load<T>(key: string, fallback: T): T {
  try {
    const v = localStorage.getItem(key)
    return v === null ? fallback : (JSON.parse(v) as T)
  } catch {
    return fallback
  }
}
function save(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    /* private mode */
  }
}

function usePath() {
  const [path, setPath] = useState(() => location.pathname)
  useEffect(() => {
    const on = () => setPath(location.pathname)
    window.addEventListener('popstate', on)
    return () => window.removeEventListener('popstate', on)
  }, [])
  const go = useCallback((href: string) => {
    const url = new URL(href, location.href)
    if (url.pathname !== location.pathname || url.hash !== location.hash) history.pushState(null, '', url.pathname + url.hash)
    setPath(url.pathname)
    // after the new page renders
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        const el = url.hash ? document.getElementById(decodeURIComponent(url.hash.slice(1))) : null
        if (el) el.scrollIntoView({ behavior: 'instant' as ScrollBehavior, block: 'start' })
        else window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior })
        if (el) {
          el.classList.add('docs-flash')
          setTimeout(() => el.classList.remove('docs-flash'), 1400)
        }
      }),
    )
  }, [])
  return { path, go }
}

function Sidebar({ path, go, onSearch, onHide }: { path: string; go: (h: string) => void; onSearch: () => void; onHide?: () => void }) {
  const current = pageFor(path)
  const [closed, setClosed] = useState<Record<string, boolean>>(() => load('docs.closedGroups', {}))
  const reduced = useReducedMotion()
  const toggle = (g: string) =>
    setClosed((c) => {
      const next = { ...c, [g]: !c[g] }
      save('docs.closedGroups', next)
      return next
    })
  const pathname = current?.href

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center gap-2 px-5 pt-6">
        <a href={href('/')} className="flex items-center gap-2" aria-label={t('ttyl home')}>
          <Mark size={30} />
          <Wordmark dots={false} className="text-[21px]" />
        </a>
        <span className="mt-0.5 rounded-full bg-fill px-2 py-0.5 font-mono text-[10.5px] tracking-wide text-dim uppercase">docs</span>
        {onHide && (
          <button
            onClick={onHide}
            className="ml-auto rounded-lg p-1.5 text-faint transition-colors hover:bg-fill hover:text-ink"
            aria-label={t('Hide the sidebar')}
            title={t('Hide the sidebar ({key})', { key: `${MOD}\\` })}
          >
            <PanelLeft size={16} />
          </button>
        )}
      </div>

      <button
        onClick={onSearch}
        className="mx-4 mt-6 flex h-10 items-center gap-2.5 rounded-xl border border-line bg-fill/40 px-3 text-[14px] text-faint transition-colors hover:border-edge hover:text-dim"
      >
        <SearchIcon size={15} aria-hidden />
        <span>{t('Search')}</span>
        <span className="ml-auto font-mono text-[12px]">{MOD}K</span>
      </button>

      <nav className="mt-5 min-h-0 flex-1 overflow-y-auto px-4 pb-8" aria-label={t('Docs')}>
        {GROUPS.map((g) => {
          const pages = g.slugs.map((s) => PAGES.find((p) => p.slug === s)!)
          const here = pages.some((p) => p.href === pathname)
          const isClosed = !!closed[g.label] && !here
          return (
            <div key={g.label} className="mt-4 first:mt-0">
              <button
                onClick={() => toggle(g.label)}
                aria-expanded={!isClosed}
                className="group flex w-full items-center gap-1 rounded-lg py-1.5 pr-2 pl-0.5 text-left text-[13.5px] text-faint transition-colors hover:text-dim"
              >
                <span>{g.label}</span>
                <ChevronDown
                  size={14}
                  className={`ml-auto opacity-0 transition-[opacity,transform] duration-200 group-hover:opacity-100 ${isClosed ? '-rotate-90 opacity-100' : ''}`}
                  aria-hidden
                />
              </button>
              <AnimatePresence initial={false}>
                {!isClosed && (
                  <motion.div
                    initial={{ height: 0, opacity: 0 }}
                    animate={{ height: 'auto', opacity: 1 }}
                    exit={{ height: 0, opacity: 0 }}
                    transition={reduced ? { duration: 0 } : { type: 'spring', stiffness: 380, damping: 36 }}
                    className="overflow-hidden"
                  >
                    <HookSidebar
                      className="pt-0.5"
                      color="var(--tint-1)"
                      items={pages.map((p) => ({ label: p.title, href: p.href }))}
                      pathname={pathname}
                      onNavigate={(href, e) => {
                        if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return
                        e.preventDefault()
                        go(href)
                      }}
                    />
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
          )
        })}
      </nav>

      <div className="flex items-center gap-3 border-t border-line px-5 py-3.5 font-mono text-[11.5px] text-faint">
        <a href={REPO} className="flex items-center gap-1.5 hover:text-ink">
          <GitHubIcon /> GitHub
        </a>
        <a href="https://rareui.com" className="ml-auto hover:text-ink">
          {t('Components by Rare UI')}
        </a>
      </div>
    </div>
  )
}

export function DocsApp() {
  const { path, go } = usePath()
  const page = pageFor(path)
  const [searchOpen, setSearchOpen] = useState(false)
  const [hidden, setHidden] = useState<boolean>(() => load('docs.sidebarHidden', false))
  const [drawer, setDrawer] = useState(false)
  const reduced = useReducedMotion()

  const setHide = useCallback((v: boolean) => {
    setHidden(v)
    save('docs.sidebarHidden', v)
  }, [])

  // ⌘K / Ctrl+K and / open search; ⌘\ hides the sidebar.
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      const typing = e.target instanceof HTMLElement && (e.target.isContentEditable || /INPUT|TEXTAREA|SELECT/.test(e.target.tagName))
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setSearchOpen((o) => !o)
      } else if (e.key === '/' && !typing && !e.metaKey && !e.ctrlKey) {
        e.preventDefault()
        setSearchOpen(true)
      } else if ((e.metaKey || e.ctrlKey) && e.key === '\\') {
        e.preventDefault()
        setHide(!hidden)
      }
    }
    window.addEventListener('keydown', on)
    return () => window.removeEventListener('keydown', on)
  }, [hidden, setHide])

  // Route plain clicks on /docs/ links inside the page.
  useEffect(() => {
    const on = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
      const a = (e.target as HTMLElement).closest('a')
      if (!a || a.target === '_blank') return
      const href = a.getAttribute('href')
      if (!href) return
      if (href.startsWith('#')) {
        e.preventDefault()
        go(location.pathname + href)
        return
      }
      if (!href.startsWith('/docs') && !href.startsWith('/pt-BR/docs')) return
      e.preventDefault()
      setDrawer(false)
      go(href)
    }
    document.addEventListener('click', on)
    return () => document.removeEventListener('click', on)
  }, [go])

  // Title, description and the first load's hash.
  useEffect(() => {
    document.title = page ? t('{title} · ttyl docs', { title: page.title }) : t('Not found · ttyl docs')
    document.querySelector('meta[name="description"]')?.setAttribute('content', page?.description ?? '')
    document.querySelector('link[rel="canonical"]')?.setAttribute('href', `https://www.ttyl.sh${page?.href ?? href('/docs/')}`)
  }, [page])
  useEffect(() => {
    if (location.hash) requestAnimationFrame(() => document.getElementById(decodeURIComponent(location.hash.slice(1)))?.scrollIntoView())
  }, [])

  useEffect(() => setDrawer(false), [path])

  const toc = useMemo(
    () => (page?.headings ?? []).filter((h) => h.depth === 2 || h.depth === 3).map((h) => ({ id: h.id, label: h.text, depth: h.depth - 2 })),
    [page],
  )
  const idx = page ? PAGES.indexOf(page) : -1
  const prev = idx > 0 ? PAGES[idx - 1] : undefined
  const next = idx >= 0 && idx < PAGES.length - 1 ? PAGES[idx + 1] : undefined

  return (
    <div className="min-h-screen">
      {/* Phone and tablet: a top bar with the drawer. */}
      <header className="glass sticky top-0 z-40 flex h-14 items-center gap-2 px-4 lg:hidden">
        <button onClick={() => setDrawer(true)} className="-ml-1.5 rounded-lg p-2 text-dim hover:text-ink" aria-label={t('Open the docs menu')}>
          <Menu size={18} />
        </button>
        <a href={href('/')} className="flex items-center gap-2" aria-label={t('ttyl home')}>
          <Mark size={24} />
          <Wordmark dots={false} className="text-[18px]" />
        </a>
        <span className="rounded-full bg-fill px-2 py-0.5 font-mono text-[10px] tracking-wide text-dim uppercase">docs</span>
        <button onClick={() => setSearchOpen(true)} className="ml-auto rounded-lg p-2 text-dim hover:text-ink" aria-label={t('Search the docs')}>
          <SearchIcon size={18} />
        </button>
      </header>
      <AnimatePresence>
        {drawer && (
          <motion.div className="fixed inset-0 z-50 lg:hidden" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
            <div className="absolute inset-0 bg-black/40" onClick={() => setDrawer(false)} aria-hidden />
            <motion.aside
              className="absolute inset-y-0 left-0 w-[290px] max-w-[85vw] border-r border-line bg-[var(--solid)]"
              initial={{ x: reduced ? 0 : -300 }}
              animate={{ x: 0 }}
              exit={{ x: reduced ? 0 : -300 }}
              transition={{ type: 'spring', stiffness: 420, damping: 40 }}
            >
              <button onClick={() => setDrawer(false)} className="absolute top-6 right-3 rounded-lg p-1.5 text-faint hover:text-ink" aria-label={t('Close the menu')}>
                <X size={16} />
              </button>
              <Sidebar path={path} go={go} onSearch={() => setSearchOpen(true)} />
            </motion.aside>
          </motion.div>
        )}
      </AnimatePresence>

      <div className="flex">
        {/* Desktop sidebar, hideable. */}
        <motion.aside
          className="sticky top-0 hidden h-screen shrink-0 overflow-hidden border-r border-line lg:block"
          initial={false}
          animate={{ width: hidden ? 0 : 280, opacity: hidden ? 0 : 1 }}
          transition={reduced ? { duration: 0 } : { type: 'spring', stiffness: 380, damping: 40 }}
          aria-hidden={hidden}
        >
          <div className="h-full w-[280px]">
            <Sidebar path={path} go={go} onSearch={() => setSearchOpen(true)} onHide={() => setHide(true)} />
          </div>
        </motion.aside>
        {hidden && (
          <div className="fixed top-5 left-4 z-30 hidden items-center gap-1 rounded-xl border border-line bg-[var(--solid)] p-1 shadow-lg lg:flex">
            <button
              onClick={() => setHide(false)}
              className="rounded-lg p-1.5 text-faint hover:bg-fill hover:text-ink"
              aria-label={t('Show the sidebar')}
              title={t('Show the sidebar ({key})', { key: `${MOD}\\` })}
            >
              <PanelLeft size={16} />
            </button>
            <button onClick={() => setSearchOpen(true)} className="rounded-lg p-1.5 text-faint hover:bg-fill hover:text-ink" aria-label={t('Search the docs')}>
              <SearchIcon size={16} />
            </button>
          </div>
        )}

        <div className="min-w-0 flex-1">
          <div className="mx-auto flex w-full max-w-[1180px] gap-12 px-5 sm:px-8 xl:px-12">
            <main className="min-w-0 flex-1 pt-10 pb-24 lg:pt-20" key={page?.slug ?? 'none'}>
              <div className="mx-auto max-w-[740px]">
                {page ? (
                  <>
                    <h1 className="font-display text-[34px] leading-[1.1] font-semibold tracking-[-0.03em] sm:text-[42px]">
                      <span className="text-faint">{page.group}</span>
                      <ChevronRight size={26} className="mx-1.5 inline-block -translate-y-0.5 text-faint/70" aria-hidden />
                      <span className="text-ink">{page.title}</span>
                    </h1>
                    {page.description && <p className="mt-5 text-[18px] leading-[1.6] text-dim">{page.description}</p>}
                    <div className="mt-8">
                      <Markdown tokens={page.tokens} ids={page.headings} />
                    </div>

                    <nav className="mt-16 grid gap-3 border-t border-line pt-8 sm:grid-cols-2" aria-label={t('More pages')}>
                      {prev ? (
                        <a href={prev.href} className="group rounded-xl border border-line px-4 py-3 transition-colors hover:border-edge hover:bg-fill/40">
                          <div className="flex items-center gap-1 font-mono text-[11.5px] text-faint">
                            <ChevronLeft size={13} /> {t('Previous')}
                          </div>
                          <div className="mt-1 text-[15px] text-ink">{prev.title}</div>
                        </a>
                      ) : (
                        <span />
                      )}
                      {next && (
                        <a href={next.href} className="group rounded-xl border border-line px-4 py-3 text-right transition-colors hover:border-edge hover:bg-fill/40">
                          <div className="flex items-center justify-end gap-1 font-mono text-[11.5px] text-faint">
                            {t('Next')} <ChevronRight size={13} />
                          </div>
                          <div className="mt-1 text-[15px] text-ink">{next.title}</div>
                        </a>
                      )}
                    </nav>
                    <div className="mt-8 flex flex-wrap items-center gap-x-5 gap-y-2 font-mono text-[11.5px] text-faint">
                      <a href={`${REPO}/blob/main/${page.source}`} className="hover:text-ink">
                        {t('Edit this page on GitHub')}
                      </a>
                      <span>{t('Runs Claude Code, Codex, Gemini CLI and more. Not affiliated with any agent maker.')}</span>
                      <a href="https://rareui.com" className="hover:text-ink sm:ml-auto">
                        {t('Components by Rare UI')}
                      </a>
                    </div>
                  </>
                ) : (
                  <div className="py-20">
                    <h1 className="font-display text-[40px] font-semibold tracking-[-0.03em]">{t('No page here')}</h1>
                    <p className="mt-4 text-dim">
                      {tx('Try {home} or press {key} to search.', {
                        home: (
                          <a href={href('/docs/')} className="text-ink underline">
                            {t('the docs home')}
                          </a>
                        ),
                        key: <span className="font-mono text-ink">{MOD}K</span>,
                      })}
                    </p>
                  </div>
                )}
              </div>
            </main>

            {page && toc.length > 1 && (
              <aside className="hidden w-[220px] shrink-0 xl:block">
                <div className="sticky top-20 max-h-[calc(100vh-6rem)] overflow-y-auto pt-0.5 pb-8">
                  <RailToc key={page.slug} items={toc} className="text-[13px]" offset={110} />
                </div>
              </aside>
            )}
          </div>
        </div>
      </div>

      <SearchModal open={searchOpen} onClose={() => setSearchOpen(false)} go={go} />
    </div>
  )
}
