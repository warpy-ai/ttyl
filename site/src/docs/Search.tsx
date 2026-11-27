// The ⌘K search modal: results grouped by page, matches highlighted, driven
// from the keyboard (↑ ↓ to move, ⏎ to open, esc to close).

import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { CornerDownLeft, Search as SearchIcon } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { escape, search, snippet, words } from './search.ts'
import { t, tx } from '@/i18n.ts'

export function Highlight({ text, ws }: { text: string; ws: string[] }): ReactNode {
  if (!ws.length) return text
  const re = new RegExp(`(${ws.map(escape).sort((a, b) => b.length - a.length).join('|')})`, 'gi')
  return text.split(re).map((part, i) =>
    i % 2 ? (
      <mark key={i} className="rounded-[3px] bg-[color-mix(in_srgb,var(--tint-7)_28%,transparent)] px-px text-ink">
        {part}
      </mark>
    ) : (
      part
    ),
  )
}

const SUGGESTIONS = [t('inbox'), 'workspace', t('approval'), 'plugin', 'ttyl mcp', t('focus mode'), t('voice'), t('routines')]

export function SearchModal({ open, onClose, go }: { open: boolean; onClose: () => void; go: (href: string) => void }) {
  const [q, setQ] = useState('')
  const [active, setActive] = useState(0)
  const input = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const reduced = useReducedMotion()

  const ws = useMemo(() => words(q), [q])
  const groups = useMemo(() => search(q), [q])
  const flat = useMemo(() => groups.flatMap((g) => g.hits.map((h) => ({ ...h, href: `${h.page.href}${h.id ? `#${h.id}` : ''}` }))), [groups])

  useEffect(() => {
    if (open) {
      setActive(0)
      requestAnimationFrame(() => input.current?.select())
    }
  }, [open])
  useEffect(() => setActive(0), [q])

  useEffect(() => {
    list.current?.querySelector(`[data-i="${active}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [active])

  const pick = (href: string) => {
    onClose()
    go(href)
  }

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setActive((a) => Math.min(flat.length - 1, a + 1))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setActive((a) => Math.max(0, a - 1))
    } else if (e.key === 'Enter') {
      e.preventDefault()
      const hit = flat[active]
      if (hit) pick(hit.href)
    } else if (e.key === 'Escape') {
      e.preventDefault()
      onClose()
    }
  }

  let i = -1
  return (
    <AnimatePresence>
      {open && (
        <motion.div
          className="fixed inset-0 z-[100] flex items-start justify-center px-3 pt-[12vh] sm:px-6"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: reduced ? 0 : 0.14 }}
        >
          <div className="absolute inset-0 bg-[color-mix(in_srgb,var(--bg)_55%,transparent)] backdrop-blur-[3px]" onClick={onClose} aria-hidden />
          <motion.div
            role="dialog"
            aria-modal="true"
            aria-label={t('Search the docs')}
            className="relative flex max-h-[min(640px,76vh)] w-full max-w-[640px] flex-col overflow-hidden rounded-2xl border border-line bg-[var(--solid)] shadow-[0_30px_80px_rgba(0,0,0,0.45)]"
            initial={{ y: reduced ? 0 : -8, scale: reduced ? 1 : 0.985 }}
            animate={{ y: 0, scale: 1 }}
            exit={{ y: reduced ? 0 : -6, scale: reduced ? 1 : 0.985 }}
            transition={{ type: 'spring', stiffness: 520, damping: 38 }}
          >
            <div className="flex items-center gap-3 border-b border-line px-4">
              <SearchIcon size={18} className="shrink-0 text-faint" aria-hidden />
              <input
                ref={input}
                value={q}
                onChange={(e) => setQ(e.target.value)}
                onKeyDown={onKey}
                placeholder={t('Search the docs')}
                spellCheck={false}
                autoComplete="off"
                role="combobox"
                aria-expanded={flat.length > 0}
                aria-controls="docs-search-results"
                aria-activedescendant={flat.length ? `docs-hit-${active}` : undefined}
                className="h-14 min-w-0 flex-1 bg-transparent text-[18px] text-ink outline-none placeholder:text-faint"
              />
              <button onClick={onClose} className="rounded-md px-1.5 py-0.5 font-mono text-[12px] text-faint hover:text-ink">
                esc
              </button>
            </div>

            <div ref={list} id="docs-search-results" role="listbox" className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-2">
              {!ws.length && (
                <div className="px-3 py-4">
                  <div className="font-mono text-[11.5px] tracking-wide text-faint uppercase">{t('Try')}</div>
                  <div className="mt-3 flex flex-wrap gap-2">
                    {SUGGESTIONS.map((s) => (
                      <button key={s} onClick={() => setQ(s)} className="rounded-full bg-fill px-3 py-1 font-mono text-[12.5px] text-dim hover:bg-fill-strong hover:text-ink">
                        {s}
                      </button>
                    ))}
                  </div>
                </div>
              )}
              {ws.length > 0 && !flat.length && (
                <div className="px-3 py-10 text-center text-[14px] text-dim">
                  {tx('Nothing for “{q}”. Try fewer words, or a shortcut like {key}.', { q, key: <span className="font-mono text-ink">⌘0</span> })}
                </div>
              )}
              {groups.map((g) => (
                <div key={g.page.slug} className="mb-1">
                  <div className="px-3 pt-3 pb-1.5 text-[12.5px] text-faint">
                    <span className="opacity-70">{g.page.group} ›</span> {g.page.title}
                  </div>
                  {g.hits.map((h) => {
                    i++
                    const me = i
                    const on = me === active
                    const href = `${h.page.href}${h.id ? `#${h.id}` : ''}`
                    return (
                      <a
                        key={href}
                        id={`docs-hit-${me}`}
                        data-i={me}
                        role="option"
                        aria-selected={on}
                        href={href}
                        onMouseMove={() => setActive(me)}
                        onClick={(e) => {
                          if (e.metaKey || e.ctrlKey || e.shiftKey) return
                          e.preventDefault()
                          pick(href)
                        }}
                        className={`relative block rounded-xl px-3 py-2.5 transition-colors ${on ? 'bg-fill-strong' : ''}`}
                      >
                        <div className="pr-8 text-[15px] font-medium text-ink">
                          <Highlight text={h.heading} ws={ws} />
                        </div>
                        {h.text && (
                          <div className="mt-0.5 line-clamp-2 pr-8 text-[13.5px] leading-[1.55] text-dim">
                            <Highlight text={snippet(h.text, ws)} ws={ws} />
                          </div>
                        )}
                        {on && <CornerDownLeft size={14} className="absolute top-3 right-3 text-faint" aria-hidden />}
                      </a>
                    )
                  })}
                </div>
              ))}
            </div>

            <div className="flex items-center gap-4 border-t border-line px-4 py-2 font-mono text-[11.5px] text-faint">
              <span>{t('↑ ↓ move')}</span>
              <span>{t('⏎ open')}</span>
              <span>{t('esc close')}</span>
              <span className="ml-auto">{flat.length ? `${flat.length} result${flat.length === 1 ? '' : 's'}` : ''}</span>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  )
}
