// The shared browser panel: workspace n's browser as a tile beside the
// mates' boxes. The page runs in ttyld's headless Chromium (the mates'
// browser_* tools drive the same tabs); this panel shows its screencast
// and sends the person's clicks, scrolls and keys back, so the person and
// the mates see and use one page (lib/browser.ts).

import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Bridge } from '../lib/bridge.ts'
import { addressParts, fit, mouseButton, NO_PAGE, TOOLS, toPage, type Tool, type BrowserFrame, type BrowserIn, type BrowserPage } from '../lib/browser.ts'
import { t } from '../lib/i18n/index.ts'
import { Tile } from '../components/Tile.tsx'
import { label } from '../lib/store.ts'
import type { MateView } from '../lib/types.ts'
import { modDown, pageModifiers as modifiers, pageTakes } from '../lib/keys.ts'
import './browser.css'

interface Props {
  bridge: Bridge
  n: number
  ringed: boolean
  /** Every mate, for the ones on this page: their tiles and colours. */
  mates: MateView[]
}

/** What a tool does: its label and the line under the comments that says how to use it. */
function toolText(id: Tool): { label: string; hint: string } {
  switch (id) {
    case 'select':
      return { label: t('Select'), hint: t('Select: click anything on the page to pick it. Mates use the same tools.') }
    case 'hand':
      return { label: t('Hand'), hint: t('Hand: drag to move around the page without picking anything.') }
    case 'comment':
      return { label: t('Comment'), hint: t('Comment: click anything on the page to start a thread here.') }
    case 'pencil':
      return { label: t('Pencil'), hint: t('Pencil: draw over the page. Your marks show in white, each mate in its own colour.') }
    case 'shapes':
      return { label: t('Shapes'), hint: t('Shapes: drop a box, a circle or an arrow over the page.') }
    case 'text':
      return { label: t('Text'), hint: t('Text: click to type a label on the page.') }
    case 'notes':
      return { label: t('Notes'), hint: t('Notes: stick a note on the page for the mates.') }
    case 'artboard':
      return { label: t('Artboard'), hint: t('Artboard: frame part of the page so a mate can work on just that.') }
  }
}

/** The page's frames and state, live while the panel is open. */
function useBrowserView(bridge: Bridge, n: number, onFrame: (f: BrowserFrame) => void) {
  const [page, setPage] = useState<BrowserPage>(NO_PAGE)
  const [live, setLive] = useState(true)
  const frameRef = useRef(onFrame)
  frameRef.current = onFrame
  useEffect(() => {
    setLive(true)
    return bridge.browserAttach(n, (m) => {
      if (!m) return setLive(false)
      if (m.kind === 'page') setPage(m)
      else frameRef.current(m)
    })
  }, [bridge, n])
  return { page, live, send: (msg: BrowserIn) => bridge.browserSend(n, msg) }
}

export function BrowserPanel({ bridge, n, ringed, mates }: Props) {
  const img = useRef<HTMLImageElement>(null)
  const [tool, setTool] = useState<Tool>('select')
  const drag = useRef<{ x: number; y: number } | null>(null)
  const area = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ w: 1280, h: 800 })
  const [box, setBox] = useState({ w: 0, h: 0 })
  const { page, live, send } = useBrowserView(bridge, n, (f) => {
    if (img.current) img.current.src = `data:${f.mime ?? 'image/jpeg'};base64,${f.data}`
    setSize((s) => (s.w === f.w && s.h === f.h ? s : { w: f.w, h: f.h }))
  })
  const [address, setAddress] = useState('')
  const [editing, setEditing] = useState(false)
  useEffect(() => {
    if (!editing) setAddress(page.url && page.url !== 'about:blank' ? page.url : '')
  }, [page.url, editing])

  useLayoutEffect(() => {
    const el = area.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => setBox({ w: el.clientWidth, h: el.clientHeight }))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  const view = fit(size.w, size.h, box.w, box.h)
  useEffect(() => {
    if (!box.w || !box.h || page.tab == null) return
    const id = setTimeout(() => send({ kind: 'size', w: Math.round(box.w), h: Math.round(box.h) }), 150)
    return () => clearTimeout(id)
  }, [box.w, box.h, page.tab])

  /** A pointer event's spot on the page, in its CSS pixels. */
  const at = (e: { clientX: number; clientY: number }) => {
    const r = img.current!.getBoundingClientRect()
    return toPage(e.clientX - r.left, e.clientY - r.top, view.scale)
  }
  const held = useRef<ReturnType<typeof mouseButton>>('none')
  const pendingMove = useRef<{ x: number; y: number; m: number } | null>(null)
  const flushMove = () => {
    const p = pendingMove.current
    pendingMove.current = null
    if (p) send({ kind: 'mouse', action: 'move', x: p.x, y: p.y, button: held.current, clicks: 0, modifiers: p.m })
  }
  // The wheel listener is not passive, so the window doesn't scroll instead of the page.
  useEffect(() => {
    const el = img.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      const p = at(e)
      send({ kind: 'wheel', x: p.x, y: p.y, dx: e.deltaX, dy: e.deltaY })
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  })

  const has = page.tab != null
  const ownerIds = [...new Set(page.tabs.flatMap((x) => (x.owner_id ? [x.owner_id] : [])))]
  const here = ownerIds.flatMap((id) => mates.filter((m) => m.id === id))
  const { host, rest } = addressParts(page.url)
  return (
    <div className={`box glass pane browser-pane${ringed ? ' focused' : ''}`}>
      <div className="box-header browser-head">
        <span className="browser-globe" aria-hidden>
          <Globe size={14} />
        </span>
        <span className="title">{t('browser')}</span>
        <span className="browser-sub">{page.title || (has ? addressParts(page.url).host : t('No page open'))}</span>
        <span className="browser-who">
          <span className="browser-faces" aria-hidden>
            <span className="browser-you">{t('You').slice(0, 1)}</span>
            {here.map((m) => (
              <span key={m.id} className="browser-face" style={{ ['--size' as string]: '20px' }}>
                <Tile mate={m} emoji={false} />
              </span>
            ))}
          </span>
          {[t('You'), ...here.map(label)].join(', ')}
        </span>
      </div>
      <div className="browser-bar">
        <button className="browser-nav" aria-label={t('Back')} disabled={!page.back} onClick={() => send({ kind: 'go', to: 'back' })}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d="M15 6l-6 6 6 6" />
          </svg>
        </button>
        <button className="browser-nav" aria-label={t('Forward')} disabled={!page.forward} onClick={() => send({ kind: 'go', to: 'forward' })}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d="M9 6l6 6-6 6" />
          </svg>
        </button>
        <button className="browser-nav" aria-label={t('Reload')} disabled={!has} onClick={() => send({ kind: 'go', to: 'reload' })}>
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d="M20 12a8 8 0 1 1-2.5-5.8M20 4v5h-5" />
          </svg>
        </button>
        <label className="browser-address">
          <span className={`browser-dot${has && live ? ' on' : ''}`} aria-hidden />
          {editing || !host ? (
            <input
              value={address}
              placeholder={t('localhost:3000 or a URL')}
              aria-label={t('Address')}
              spellCheck={false}
              onFocus={(e) => (setEditing(true), e.target.select())}
              onBlur={() => setEditing(false)}
              onChange={(e) => setAddress(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') return (e.target as HTMLInputElement).blur()
                if (e.key !== 'Enter' || !address.trim()) return
                send({ kind: 'open', url: address.trim() })
                ;(e.target as HTMLInputElement).blur()
              }}
            />
          ) : (
            <button className="browser-url" onClick={() => setEditing(true)} title={page.url}>
              <span className="host">{host}</span>
              {rest}
            </button>
          )}
        </label>
        <div className="browser-width" role="group" aria-label={t('Page width')}>
          <button aria-label={t('Desktop width')} aria-pressed={!page.phone} className={page.phone ? '' : 'on'} disabled={!has} onClick={() => send({ kind: 'width', phone: false })}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <rect x="3" y="4" width="18" height="12" rx="2" />
              <path d="M8 20h8" />
            </svg>
          </button>
          <button aria-label={t('Phone width')} aria-pressed={!!page.phone} className={page.phone ? 'on' : ''} disabled={!has} onClick={() => send({ kind: 'width', phone: true })}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <rect x="7" y="3" width="10" height="18" rx="2.5" />
            </svg>
          </button>
        </div>
      </div>
      <div className="browser-body">
        <div className="browser-page" ref={area}>
          <img
            ref={img}
            className={`browser-frame tool-${tool}`}
            alt={page.title ?? ''}
            draggable={false}
            tabIndex={0}
            style={{ left: view.x, top: view.y, width: view.w, height: view.h, visibility: has ? 'visible' : 'hidden' }}
            onMouseDown={(e) => {
              e.preventDefault()
              e.currentTarget.focus()
              if (tool === 'hand') return void (drag.current = { x: e.clientX, y: e.clientY })
              if (tool !== 'select') return
              const p = at(e)
              held.current = mouseButton(e.button)
              send({ kind: 'mouse', action: 'down', ...p, button: held.current, clicks: e.detail || 1, modifiers: modifiers(e) })
            }}
            onMouseUp={(e) => {
              drag.current = null
              if (tool !== 'select') return
              flushMove()
              const p = at(e)
              send({ kind: 'mouse', action: 'up', ...p, button: mouseButton(e.button), clicks: e.detail || 1, modifiers: modifiers(e) })
              held.current = 'none'
            }}
            onMouseMove={(e) => {
              const d = drag.current
              if (d) {
                const p = at(e)
                send({ kind: 'wheel', x: p.x, y: p.y, dx: (d.x - e.clientX) / view.scale, dy: (d.y - e.clientY) / view.scale })
                drag.current = { x: e.clientX, y: e.clientY }
                return
              }
              if (tool !== 'select') return
              const p = at(e)
              if (!pendingMove.current) requestAnimationFrame(flushMove)
              pendingMove.current = { ...p, m: modifiers(e) }
            }}
            onContextMenu={(e) => e.preventDefault()}
            onKeyDown={(e) => {
              if (modDown(e) && e.key.toLowerCase() === 'v') {
                e.preventDefault()
                void bridge.pasteText().then((text) => text && send({ kind: 'text', text }))
                return
              }
              if (!pageTakes(e)) return
              e.preventDefault()
              e.stopPropagation()
              send({ kind: 'key', down: true, key: e.key, code: e.code, modifiers: modifiers(e) })
            }}
            onKeyUp={(e) => {
              if (!pageTakes(e)) return
              e.preventDefault()
              send({ kind: 'key', down: false, key: e.key, code: e.code, modifiers: modifiers(e) })
            }}
          />
          {!has && (
            <div className="browser-empty">
              <Globe size={22} />
              <div className="head">{live ? t('Nothing open yet') : t('ttyld is not answering')}</div>
              <div className="dim">{t('Type an address above, or ask a mate to open a page. You and the mates see the same page.')}</div>
            </div>
          )}
          <div role="toolbar" aria-label={t('Tools')} className="browser-tools">
            {TOOLS.map((x) => {
              const { label: name } = toolText(x.id)
              return (
                <button key={x.id} aria-label={name} title={name} aria-pressed={tool === x.id} className={tool === x.id ? 'on' : ''} onClick={() => setTool(x.id)}>
                  <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                    <path d={x.d} />
                  </svg>
                </button>
              )
            })}
          </div>
        </div>
        <div className="browser-side">
          <p className="browser-hint">{toolText(tool).hint}</p>
        </div>
      </div>
    </div>
  )
}

function Globe({ size }: { size: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <circle cx="12" cy="12" r="9" />
      <path d="M3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18" />
    </svg>
  )
}
