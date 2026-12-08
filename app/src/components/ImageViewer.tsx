// Images up close: a message's attachments or an image artifact, over the
// whole window rather than in the side panel. Esc closes; ← and → (or a
// swipe) step through; a click, the wheel or + and − zoom, and a drag pans
// the zoomed image. Everything shown is a data: URL, as the CSP asks.

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { createPortal } from 'react-dom'
import { ChevronLeft, ChevronRight, X, ZoomIn, ZoomOut } from 'lucide-react'
import { t } from '../lib/i18n/index.ts'
import './viewer.css'

export interface ViewerImage {
  /** The file name shown at the top. */
  name: string
  /** The image itself, or how to fetch it (a cached preview). */
  url?: string | null
  load?: () => Promise<string | null>
  /** Shown on hover over the name: the full path, say. */
  title?: string
}

export interface ViewerAction {
  label: string
  title?: string
  run: (i: number) => Promise<unknown> | void
}

const MIN = 1
const MAX = 8
const STEP = 1.5
/** How far a drag at fit size has to go to count as a swipe. */
const SWIPE = 60

type View = { s: number; x: number; y: number }
const FIT: View = { s: 1, x: 0, y: 0 }

/** `v` zoomed to `s`, keeping the point `p` (from the stage's centre) where it is. */
export function zoomAt(v: View, s: number, p: { x: number; y: number }): View {
  const next = Math.min(MAX, Math.max(MIN, s))
  if (next === MIN) return FIT
  const k = next / v.s
  return { s: next, x: p.x - k * (p.x - v.x), y: p.y - k * (p.y - v.y) }
}

export function ImageViewer({
  images,
  start = 0,
  actions = [],
  onClose,
}: {
  images: ViewerImage[]
  start?: number
  actions?: ViewerAction[]
  onClose: () => void
}) {
  const n = images.length
  const [i, setI] = useState(() => Math.min(Math.max(0, start), n - 1))
  const [urls, setUrls] = useState<Record<number, string | null>>({})
  const [view, setView] = useState<View>(FIT)
  const [error, setError] = useState<string | null>(null)
  const stage = useRef<HTMLDivElement>(null)
  const root = useRef<HTMLDivElement>(null)
  const drag = useRef<{ id: number; x: number; y: number; from: View; moved: boolean; onImage: boolean } | null>(null)

  const go = useCallback(
    (d: number) => {
      if (n < 2) return
      setI((c) => (c + d + n) % n)
      setView(FIT)
      setError(null)
    },
    [n],
  )

  // This image and its neighbours, so stepping through doesn't wait.
  useEffect(() => {
    let live = true
    for (const j of new Set([i, (i + 1) % n, (i - 1 + n) % n])) {
      const img = images[j]
      if (!img || j in urls) continue
      if (img.url !== undefined) setUrls((u) => ({ ...u, [j]: img.url ?? null }))
      else if (img.load) void img.load().then((u) => live && setUrls((x) => ({ ...x, [j]: u })), () => live && setUrls((x) => ({ ...x, [j]: null })))
    }
    return () => {
      live = false
    }
  }, [i, n, images, urls])

  const centre = () => {
    const r = stage.current?.getBoundingClientRect()
    return r ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : { x: 0, y: 0 }
  }
  const zoomBy = (k: number, at?: { x: number; y: number }) => setView((v) => zoomAt(v, v.s * k, at ?? { x: 0, y: 0 }))

  // Keys go to the viewer first, so Esc closes it and not the panel under it.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const k = e.key
      const handled =
        k === 'Escape' ? (onClose(), true)
        : k === 'ArrowRight' ? (go(1), true)
        : k === 'ArrowLeft' ? (go(-1), true)
        : k === '+' || k === '=' ? (zoomBy(STEP), true)
        : k === '-' || k === '_' ? (zoomBy(1 / STEP), true)
        : k === '0' ? (setView(FIT), true)
        : false
      if (handled) {
        e.preventDefault()
        e.stopPropagation()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [go, onClose])

  useLayoutEffect(() => {
    const was = document.activeElement as HTMLElement | null
    root.current?.focus()
    return () => was?.focus?.()
  }, [])

  // The wheel zooms around the pointer (a trackpad pinch arrives as a ctrl-wheel).
  useEffect(() => {
    const el = stage.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      const c = centre()
      const k = Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.002))
      setView((v) => zoomAt(v, v.s * k, { x: e.clientX - c.x, y: e.clientY - c.y }))
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [])

  const down = (e: ReactPointerEvent) => {
    if (e.button !== 0) return
    // Captured, the pointer's later events all land on the stage, so where it went down is kept now.
    drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, from: view, moved: false, onImage: (e.target as Element).tagName === 'IMG' }
    ;(e.currentTarget as Element).setPointerCapture?.(e.pointerId)
  }
  const move = (e: ReactPointerEvent) => {
    const d = drag.current
    if (!d || d.id !== e.pointerId) return
    const dx = e.clientX - d.x
    const dy = e.clientY - d.y
    if (Math.abs(dx) + Math.abs(dy) > 4) d.moved = true
    if (d.from.s > 1) setView({ ...d.from, x: d.from.x + dx, y: d.from.y + dy })
  }
  const up = (e: ReactPointerEvent) => {
    const d = drag.current
    drag.current = null
    if (!d || d.id !== e.pointerId) return
    const dx = e.clientX - d.x
    if (!d.moved) {
      // A click on the image zooms in there, or back out; on the backdrop, closes.
      if (!d.onImage) return onClose()
      const c = centre()
      setView((v) => (v.s > 1 ? FIT : zoomAt(v, 2.5, { x: e.clientX - c.x, y: e.clientY - c.y })))
    } else if (d.from.s === 1 && Math.abs(dx) > SWIPE && Math.abs(dx) > Math.abs(e.clientY - d.y)) {
      go(dx < 0 ? 1 : -1)
    }
  }

  const img = images[i]
  if (!img) return null
  const url = urls[i]
  const run = async (a: ViewerAction) => {
    setError(null)
    try {
      await a.run(i)
    } catch (e) {
      setError(String((e as Error).message ?? e))
    }
  }

  return createPortal(
    <div ref={root} className="viewer" role="dialog" aria-modal="true" aria-label={img.name} tabIndex={-1}>
      <div className="viewer-bar">
        <span className="viewer-name" title={img.title ?? img.name}>
          {img.name}
        </span>
        {n > 1 && <span className="viewer-count">{t('{i} of {n}', { i: i + 1, n })}</span>}
        <span style={{ flex: 1 }} />
        {error && <span className="viewer-error">{error}</span>}
        {actions.map((a) => (
          <button key={a.label} className="viewer-act" title={a.title} onClick={() => void run(a)}>
            {a.label}
          </button>
        ))}
        <button className="viewer-icon" aria-label={t('Zoom out')} title={t('Zoom out')} disabled={view.s <= MIN} onClick={() => zoomBy(1 / STEP)}>
          <ZoomOut size={16} />
        </button>
        <button className="viewer-zoom" title={t('Fit to window')} onClick={() => setView(FIT)}>
          {Math.round(view.s * 100)}%
        </button>
        <button className="viewer-icon" aria-label={t('Zoom in')} title={t('Zoom in')} disabled={view.s >= MAX} onClick={() => zoomBy(STEP)}>
          <ZoomIn size={16} />
        </button>
        <button className="viewer-icon" aria-label={t('Close')} title={t('Close')} onClick={onClose}>
          <X size={18} />
        </button>
      </div>
      <div
        ref={stage}
        className={`viewer-stage ${view.s > 1 ? 'zoomed' : ''}`}
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={() => (drag.current = null)}
      >
        {url ? (
          <img
            key={i}
            src={url}
            alt={img.name}
            draggable={false}
            className={/\.svg$/i.test(img.name) || url.startsWith('data:image/svg') ? 'vector' : undefined}
            style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.s})` }}
          />
        ) : (
          <div className="viewer-note">{url === null ? t('This image can’t be shown.') : t('Loading…')}</div>
        )}
      </div>
      {n > 1 && (
        <>
          <button className="viewer-nav prev" aria-label={t('Previous image')} onClick={() => go(-1)}>
            <ChevronLeft size={22} />
          </button>
          <button className="viewer-nav next" aria-label={t('Next image')} onClick={() => go(1)}>
            <ChevronRight size={22} />
          </button>
        </>
      )}
    </div>,
    document.body,
  )
}
