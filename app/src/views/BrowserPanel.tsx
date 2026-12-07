// The shared browser panel: workspace n's browser as a tile beside the
// mates' boxes. The page runs in ttyld's headless Chromium (the mates'
// browser_* tools drive the same tabs); this panel shows its screencast
// and sends the person's clicks, scrolls and keys back, so the person and
// the mates see and use one page (lib/browser.ts).

import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Bridge } from '../lib/bridge.ts'
import {
  addressParts,
  fit,
  mouseButton,
  NO_MARKS,
  NO_PAGE,
  PERSON,
  setBrowserAim,
  threads,
  TOOLS,
  toPage,
  type BrowserFrame,
  type BrowserIn,
  type BrowserMarks,
  type BrowserPage,
  type BrowserWho,
  type Mark,
  type MarkKind,
  type MarkTarget,
  type Tool,
} from '../lib/browser.ts'
import { tintVar } from '../lib/glyphs.tsx'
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
  const [marks, setMarks] = useState<BrowserMarks>(NO_MARKS)
  const [live, setLive] = useState(true)
  /** ttyld answered: the view is attached and takes input. */
  const [attached, setAttached] = useState(false)
  const frameRef = useRef(onFrame)
  frameRef.current = onFrame
  useEffect(() => {
    setLive(true)
    setAttached(false)
    return bridge.browserAttach(n, (m) => {
      if (!m) return setLive(false)
      setAttached(true)
      if (m.kind === 'page') setPage(m)
      else if (m.kind === 'marks') setMarks(m)
      else frameRef.current(m)
    })
  }, [bridge, n])
  return { page, marks, live, attached, send: (msg: BrowserIn) => bridge.browserSend(n, msg) }
}

export function BrowserPanel({ bridge, n, ringed, mates }: Props) {
  const img = useRef<HTMLImageElement>(null)
  const [tool, setTool] = useState<Tool>('select')
  const drag = useRef<{ x: number; y: number } | null>(null)
  const area = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ w: 1280, h: 800 })
  const [box, setBox] = useState({ w: 0, h: 0 })
  const [scroll, setScroll] = useState({ x: 0, y: 0 })
  const { page, marks, live, attached, send } = useBrowserView(bridge, n, (f) => {
    if (img.current) img.current.src = `data:${f.mime ?? 'image/jpeg'};base64,${f.data}`
    setSize((s) => (s.w === f.w && s.h === f.h ? s : { w: f.w, h: f.h }))
    setScroll((s) => (s.x === (f.sx ?? 0) && s.y === (f.sy ?? 0) ? s : { x: f.sx ?? 0, y: f.sy ?? 0 }))
  })
  const [selected, setSelected] = useState<number | null>(null)
  const [shape, setShape] = useState<Shape>('box')
  /** A drawing under way, in document pixels. */
  const [sketch, setSketch] = useState<{ kind: MarkKind; points: [number, number][] } | null>(null)
  /** A text label or note being typed at a document spot. */
  const [typing, setTyping] = useState<{ kind: 'text' | 'note'; at: [number, number]; text: string } | null>(null)
  const [showResolved, setShowResolved] = useState(false)
  const thread = marks.marks.find((m) => m.id === selected && (m.kind === 'comment' || m.kind === 'note'))
  const myPick = marks.picks.find((p) => p.by.id === PERSON)
  // The bar's next message goes to the selected thread, or comments on the picked element.
  useEffect(() => {
    if (!ringed) return setBrowserAim(null)
    if (thread) setBrowserAim({ ws: n, thread: { id: thread.id, n: thread.n ?? 0, by: thread.by.id, selector: thread.target?.selector ?? '' } })
    else if (myPick && tool === 'comment') setBrowserAim({ ws: n, pick: myPick.target })
    else setBrowserAim(null)
  }, [ringed, n, thread?.id, thread?.n, myPick?.target.selector, tool])
  useEffect(() => () => setBrowserAim(null), [])
  const colorOf = (who: BrowserWho) => {
    const m = who.id === PERSON ? undefined : mates.find((x) => x.id === who.id)
    return m ? tintVar(m.slot) : '#ececee'
  }
  const nameOf = (who: BrowserWho) => (who.id === PERSON ? t('You') : (mates.find((x) => x.id === who.id)?.name ?? who.label))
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
  // Sent with no page open too, so a browser a mate starts later opens at this size.
  useEffect(() => {
    if (!box.w || !box.h || !attached) return
    const id = setTimeout(() => send({ kind: 'size', w: Math.round(box.w), h: Math.round(box.h) }), 150)
    return () => clearTimeout(id)
  }, [box.w, box.h, attached])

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
  const wheel = (e: WheelEvent) => {
    e.preventDefault()
    const p = at(e)
    send({ kind: 'wheel', x: p.x, y: p.y, dx: e.deltaX, dy: e.deltaY })
  }
  const wheelRef = useRef(wheel)
  wheelRef.current = wheel
  // The wheel listener is not passive, so the window doesn't scroll instead of the page.
  useEffect(() => {
    const el = img.current
    if (!el) return
    const onWheel = (e: WheelEvent) => wheelRef.current(e)
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [])

  /** A button let go, on the page or past its edge: ends a drag or drawing, or releases it in Chrome. */
  const release = (e: MouseEvent) => {
    drag.current = null
    if (!img.current) return
    if (sketch) {
      const [a, b] = [sketch.points[0]!, sketch.points.at(-1)!]
      if (Math.hypot(b[0] - a[0], b[1] - a[1]) > 4) {
        const points = sketch.kind === 'stroke' ? sketch.points : [a, b]
        send({ kind: 'mark', mark: { kind: sketch.kind, points } })
      }
      return setSketch(null)
    }
    if (tool !== 'select' || held.current === 'none') return
    flushMove()
    const p = at(e)
    send({ kind: 'mouse', action: 'up', ...p, button: mouseButton(e.button), clicks: e.detail || 1, modifiers: modifiers(e) })
    held.current = 'none'
  }
  const releaseRef = useRef(release)
  releaseRef.current = release
  // Watched on the window, so letting go outside the frame still ends what the press began.
  useEffect(() => {
    const up = (e: MouseEvent) => releaseRef.current(e)
    window.addEventListener('mouseup', up)
    return () => window.removeEventListener('mouseup', up)
  }, [])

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
              autoFocus={editing}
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
              const p = at(e)
              const doc: [number, number] = [p.x + scroll.x, p.y + scroll.y]
              if (tool === 'pencil' || tool === 'shapes' || tool === 'artboard') {
                return setSketch({ kind: tool === 'pencil' ? 'stroke' : tool === 'artboard' ? 'artboard' : shape, points: [doc, doc] })
              }
              if (tool === 'text' || tool === 'notes') return setTyping({ kind: tool === 'text' ? 'text' : 'note', at: doc, text: '' })
              if (tool === 'comment' || (tool === 'select' && e.button === 0)) {
                setSelected(null)
                send({ kind: 'pick', at: [p.x, p.y] })
                if (tool === 'comment') void bridge.focusBar()
              }
              if (tool !== 'select') return
              held.current = mouseButton(e.button)
              send({ kind: 'mouse', action: 'down', ...p, button: held.current, clicks: e.detail || 1, modifiers: modifiers(e) })
            }}
            onMouseMove={(e) => {
              const d = drag.current
              if (d) {
                const p = at(e)
                send({ kind: 'wheel', x: p.x, y: p.y, dx: (d.x - e.clientX) / view.scale, dy: (d.y - e.clientY) / view.scale })
                drag.current = { x: e.clientX, y: e.clientY }
                return
              }
              if (sketch) {
                const p = at(e)
                const doc: [number, number] = [p.x + scroll.x, p.y + scroll.y]
                setSketch({ ...sketch, points: sketch.kind === 'stroke' ? [...sketch.points, doc] : [sketch.points[0]!, doc] })
                return
              }
              if (tool !== 'select') return
              const p = at(e)
              if (!pendingMove.current) requestAnimationFrame(flushMove)
              pendingMove.current = { ...p, m: modifiers(e) }
            }}
            onContextMenu={(e) => e.preventDefault()}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && (selected != null || myPick)) {
                e.preventDefault()
                setSelected(null)
                if (myPick) send({ kind: 'pick' })
                return
              }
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
          {has && (
            <Overlay
              view={view}
              scroll={scroll}
              marks={marks}
              selected={selected}
              colorOf={colorOf}
              nameOf={nameOf}
              onPin={(id) => setSelected((s) => (s === id ? null : id))}
              sketch={sketch}
            />
          )}
          {typing && (
            <input
              className={`browser-typing ${typing.kind}`}
              autoFocus
              value={typing.text}
              placeholder={typing.kind === 'note' ? t('A note for the mates…') : t('Label…')}
              style={{ left: view.x + (typing.at[0] - scroll.x) * view.scale, top: view.y + (typing.at[1] - scroll.y) * view.scale }}
              onChange={(e) => setTyping({ ...typing, text: e.target.value })}
              onBlur={() => setTyping(null)}
              onKeyDown={(e) => {
                e.stopPropagation()
                if (e.key === 'Escape') return setTyping(null)
                if (e.key !== 'Enter' || !typing.text.trim()) return
                send({ kind: 'mark', mark: { kind: typing.kind, points: [typing.at], text: typing.text.trim() } })
                setTyping(null)
              }}
            />
          )}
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
                <button key={x.id} aria-label={name} title={name} aria-pressed={tool === x.id} className={tool === x.id ? 'on' : ''} onClick={() => (x.id === 'shapes' && tool === 'shapes' ? setShape(SHAPES[(SHAPES.indexOf(shape) + 1) % SHAPES.length]!) : setTool(x.id))}>
                  <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                    <path d={x.d} />
                  </svg>
                </button>
              )
            })}
          </div>
        </div>
        <div className="browser-side">
          <Comments
            marks={marks.marks}
            selected={selected}
            showResolved={showResolved}
            onShowResolved={setShowResolved}
            onSelect={(id) => (setSelected((s) => (s === id ? null : id)), void bridge.focusBar())}
            onResolve={(id, resolved) => send({ kind: 'resolve', id, resolved })}
            colorOf={colorOf}
            nameOf={nameOf}
            mates={mates}
          />
          <p className="browser-hint">{tool === 'shapes' ? shapeHint(shape) : toolText(tool).hint}</p>
        </div>
      </div>
    </div>
  )
}

type View = ReturnType<typeof fit>
const SHAPES = ['box', 'circle', 'arrow'] as const
type Shape = (typeof SHAPES)[number]

function shapeHint(s: Shape): string {
  if (s === 'circle') return t('Shapes: drag to draw a circle. Click the tool again for an arrow.')
  if (s === 'arrow') return t('Shapes: drag to draw an arrow. Click the tool again for a box.')
  return t('Shapes: drag to draw a box. Click the tool again for a circle.')
}

/** A drawn mark in the frame's pixels. */
function Drawn({ m, view, scroll, color }: { m: Pick<Mark, 'kind' | 'points' | 'target' | 'text' | 'n'>; view: View; scroll: { x: number; y: number }; color: string }) {
  const px = ([x, y]: [number, number]): [number, number] => [(x - scroll.x) * view.scale, (y - scroll.y) * view.scale]
  const pts = (m.points ?? []).map(px)
  const box = m.target
    ? { x: (m.target.x - scroll.x) * view.scale, y: (m.target.y - scroll.y) * view.scale, w: m.target.w * view.scale, h: m.target.h * view.scale }
    : pts.length >= 2
      ? { x: Math.min(pts[0]![0], pts[1]![0]), y: Math.min(pts[0]![1], pts[1]![1]), w: Math.abs(pts[1]![0] - pts[0]![0]), h: Math.abs(pts[1]![1] - pts[0]![1]) }
      : null
  switch (m.kind) {
    case 'stroke':
      return <polyline points={pts.map((p) => p.join(',')).join(' ')} fill="none" stroke={color} strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round" />
    case 'box':
      return box ? <rect x={box.x} y={box.y} width={box.w} height={box.h} rx={4} fill="none" stroke={color} strokeWidth={2} /> : null
    case 'circle':
      return box ? <ellipse cx={box.x + box.w / 2} cy={box.y + box.h / 2} rx={box.w / 2} ry={box.h / 2} fill="none" stroke={color} strokeWidth={2} /> : null
    case 'arrow': {
      if (pts.length < 2) return null
      const [[x1, y1], [x2, y2]] = [pts[0]!, pts[1]!]
      const a = Math.atan2(y2 - y1, x2 - x1)
      const head = (d: number) => `${x2 - 12 * Math.cos(a + d)},${y2 - 12 * Math.sin(a + d)}`
      return (
        <g stroke={color} strokeWidth={2} strokeLinecap="round" fill="none">
          <line x1={x1} y1={y1} x2={x2} y2={y2} />
          <polyline points={`${head(0.45)} ${x2},${y2} ${head(-0.45)}`} />
        </g>
      )
    }
    case 'text':
      return pts[0] ? (
        <text x={pts[0][0]} y={pts[0][1]} fill={color} fontSize={15} fontWeight={600} dominantBaseline="hanging">
          {m.text}
        </text>
      ) : null
    case 'artboard':
      return box ? (
        <g>
          <rect x={box.x} y={box.y} width={box.w} height={box.h} fill={`color-mix(in srgb, ${color} 6%, transparent)`} stroke={color} strokeWidth={1.5} strokeDasharray="6 4" />
          <text x={box.x} y={box.y - 6} fill={color} fontSize={11} fontWeight={600}>
            {m.text || t('Artboard')}
          </text>
        </g>
      ) : null
    default:
      return null
  }
}

/** A page box in the frame's pixels. */
function onFrame(t: MarkTarget, view: View, scroll: { x: number; y: number }) {
  return { left: (t.x - scroll.x) * view.scale, top: (t.y - scroll.y) * view.scale, width: t.w * view.scale, height: t.h * view.scale }
}

/** Pins on the threads' elements, and each picker's ring, over the page. */
function Overlay(p: {
  view: View
  scroll: { x: number; y: number }
  marks: BrowserMarks
  selected: number | null
  colorOf: (w: BrowserWho) => string
  nameOf: (w: BrowserWho) => string
  onPin: (id: number) => void
  sketch: { kind: MarkKind; points: [number, number][] } | null
}) {
  const { open } = threads(p.marks.marks)
  const drawn = p.marks.marks.filter((m) => m.kind !== 'comment' && m.kind !== 'note')
  const notes = open.filter((m) => !m.target && m.points?.length)
  return (
    <div className="browser-overlay" style={{ left: p.view.x, top: p.view.y, width: p.view.w, height: p.view.h }}>
      <svg className="browser-drawn" width={p.view.w} height={p.view.h}>
        {drawn.map((m) => (
          <Drawn key={m.id} m={m} view={p.view} scroll={p.scroll} color={p.colorOf(m.by)} />
        ))}
        {p.sketch && <Drawn m={p.sketch} view={p.view} scroll={p.scroll} color="#ececee" />}
      </svg>
      {notes.map((m) => (
        <div
          key={m.id}
          className={`browser-note${p.selected === m.id ? ' on' : ''}`}
          style={{ left: (m.points![0]![0] - p.scroll.x) * p.view.scale, top: (m.points![0]![1] - p.scroll.y) * p.view.scale, ['--who' as string]: p.colorOf(m.by) }}
          onClick={() => p.onPin(m.id)}
        >
          <span className="browser-pin small">{m.n}</span>
          <span className="text">{m.text}</span>
        </div>
      ))}
      {open.map((m) =>
        m.target ? (
          <div key={m.id} className={`browser-ring${p.selected === m.id ? ' on' : ''}`} style={{ ...onFrame(m.target, p.view, p.scroll), ['--who' as string]: p.colorOf(m.by) }}>
            <button className="browser-pin" aria-label={t('Comment {n}', { n: m.n ?? m.id })} onClick={() => p.onPin(m.id)}>
              {m.n}
            </button>
          </div>
        ) : null,
      )}
      {p.marks.picks.map((x) => (
        <div key={x.by.id} className="browser-ring picked" style={{ ...onFrame(x.target, p.view, p.scroll), ['--who' as string]: p.colorOf(x.by) }}>
          {x.by.id !== PERSON && (
            <span className="browser-tag">
              <svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
                <path d="M5 3l14 7-6 2-2 6L5 3z" />
              </svg>
              {p.nameOf(x.by)}
            </span>
          )}
        </div>
      ))}
    </div>
  )
}

const clock = (at: number) => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false })

/** The page's threads: open ones, then resolved ones when asked for. */
function Comments(p: {
  marks: Mark[]
  selected: number | null
  showResolved: boolean
  onShowResolved: (v: boolean) => void
  onSelect: (id: number) => void
  onResolve: (id: number, resolved: boolean) => void
  colorOf: (w: BrowserWho) => string
  nameOf: (w: BrowserWho) => string
  mates: MateView[]
}) {
  const { open, resolved } = threads(p.marks)
  const shown = p.showResolved ? [...open, ...resolved] : open
  return (
    <div className="browser-comments">
      <div className="browser-comments-head">
        <span className="label">{t('Comments')}</span>
        <span className="open">{t('{n} open', { n: open.length })}</span>
        {resolved.length > 0 && (
          <button className="resolved" aria-pressed={p.showResolved} onClick={() => p.onShowResolved(!p.showResolved)}>
            {t('{n} resolved', { n: resolved.length })}
          </button>
        )}
      </div>
      {shown.length === 0 && <p className="browser-comments-none">{t('No comments yet. Pick the Comment tool and click anything on the page.')}</p>}
      {shown.map((m) => {
        const working = m.resolved
          ? undefined
          : p.mates.find((x) => x.status === 'running' && [m.by, ...(m.replies ?? []).map((r) => r.by)].some((w) => w.id === x.id))
        return (
          <div
            key={m.id}
            role="button"
            tabIndex={0}
            className={`browser-card${p.selected === m.id ? ' on' : ''}${m.resolved ? ' done' : ''}`}
            onClick={() => p.onSelect(m.id)}
            onKeyDown={(e) => e.key === 'Enter' && p.onSelect(m.id)}
          >
            <div className="row">
              <span className="browser-pin small" style={{ ['--who' as string]: p.colorOf(m.by) }}>
                {m.n}
              </span>
              <span className="who">{p.nameOf(m.by)}</span>
              {m.target && <span className="sel">{m.target.selector}</span>}
              <span className="at">{clock(m.at)}</span>
            </div>
            <div className="text">{m.text}</div>
            {(m.replies ?? []).map((r, i) => (
              <div key={i} className="reply">
                <span className="who" style={{ color: r.by.id === PERSON ? undefined : p.colorOf(r.by) }}>
                  {p.nameOf(r.by)}
                </span>{' '}
                {r.text}
              </div>
            ))}
            {working && (
              <div className="working">
                {t('Working')}
                {working.status_note ? ` · ${working.status_note}` : ''}
              </div>
            )}
            {p.selected === m.id && (
              <button className="resolve" onClick={(e) => (e.stopPropagation(), p.onResolve(m.id, !m.resolved))}>
                {m.resolved ? t('Open again') : t('Resolve')}
              </button>
            )}
          </div>
        )
      })}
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
