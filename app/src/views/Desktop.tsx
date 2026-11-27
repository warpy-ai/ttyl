// Demo only: every surface on one page over a fake desktop, so the design
// can be reviewed in a browser. The real app puts each in its own window.

import { useEffect, useRef, useState } from 'react'
import { GAP, MIN_W, PANEL_W, Tiling, type Edge, type Rect } from '../lib/tiling.ts'
import type { Bridge } from '../lib/bridge.ts'
import { demoWindows, type DemoWindows } from '../lib/demo.ts'
import { useActiveWorkspace, useDaemon, useTarget } from '../lib/store.ts'
import { Bar } from './Bar.tsx'
import { Box } from './Box.tsx'
import { Huddle, useHuddle } from './Huddle.tsx'
import { Manage } from './Manage.tsx'
import { Pill } from './Pill.tsx'
import { Workspaces, type RowStyle } from './Workspaces.tsx'

/** The macOS Dock, faked: 64 px tall, 6 px off the bottom. */
const MAC_DOCK = 76
/** Geometry shared with the app (app/src-tauri/src/windows.rs). */
const BAR_W = 720
const BAR_BOTTOM = 28
const BAR_H = 52
const PANEL_GAP = 10
const MARGIN = 12

export function Desktop({ bridge }: { bridge: Bridge }) {
  const state = useDaemon(bridge)
  const [target, setTarget] = useTarget(bridge)
  const [ws, setWs] = useActiveWorkspace(state, target)
  // ?row=uniform|focus tries the other workspace row designs.
  const rowStyle = (new URLSearchParams(location.search).get('row') ?? 'expand') as RowStyle
  const huddle = useHuddle(bridge)
  const [wins, setWins] = useState<DemoWindows>({ open: new Map(), focused: null, huddle: false, manage: null, manageWorkspace: null, bar: true, focus: null })
  // Every open box has a place, like the app (lib/tiling.ts).
  const tiling = useRef(new Tiling()).current
  const widened = useRef(new Set<string>())
  const [, relayout] = useState(0)
  const [view, setView] = useState({ w: innerWidth, h: innerHeight })
  const gesture = useRef<
    | { kind: 'drag'; id: string; dx: number; dy: number; x: number; y: number; target?: string; moved: boolean }
    | { kind: 'resize'; id: string; edge: Edge }
    | null
  >(null)
  const [active, setActive] = useState<typeof gesture.current>(null)
  useEffect(() => demoWindows.on(setWins), [])

  // Start with a couple of boxes open, like a lived-in desktop.
  useEffect(() => {
    const q = new URLSearchParams(location.search)
    const m = q.get('manage')
    const ws = Number(q.get('workspace'))
    if (ws) bridge.showManage('workspaces', ws)
    if (m === 'integrations' || m === 'apps') bridge.showManage('apps')
    if (m === 'team') bridge.showManage('workspaces', ws || 2)
    if (m === 'skills' || m === 'routines' || m === 'profiles' || m === 'voice' || m === 'phone' || m === 'about') bridge.showManage(m)
    if (q.has('closed')) bridge.hideBar()
    if (q.has('focus')) {
      bridge.openBox('c_demo1', { focus: false })
      bridge.openBox('c_demo3', { focus: true })
      bridge.toggleFocus('c_demo1')
    } else if (q.has('team')) {
      // The coding team mid-run: pm and eng open, the stand-up up.
      bridge.openBox(q.get('box') ?? 'c_demo2', { focus: true })
      bridge.showHuddle()
    } else if (q.get('empty') == null) {
      bridge.openBox('c_demo1', { focus: false })
      bridge.openBox('c_demo3', { focus: true })
    }
  }, [bridge])

  useEffect(() => {
    const onResize = () => setView({ w: innerWidth, h: innerHeight })
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])
  // Under the menu bar, above the input bar and the macOS Dock.
  const bottom = view.h - MAC_DOCK
  const area: Rect = { x: MARGIN, y: 24 + MARGIN, w: Math.max(MIN_W, view.w - 2 * MARGIN), h: Math.max(240, bottom - 36 - 96) }
  // The panel above the bar: settings, setup and focus mode.
  const panelW = Math.min(BAR_W, view.w - 2 * MARGIN)
  const panel: Rect = {
    x: (view.w - panelW) / 2,
    y: 24 + MARGIN,
    w: panelW,
    h: Math.max(200, bottom - BAR_BOTTOM - BAR_H - PANEL_GAP - 24 - MARGIN),
  }

  // New boxes take a share; hidden ones give theirs back.
  for (const id of tiling.ids()) if (!wins.open.has(id)) tiling.remove(id), widened.current.delete(id)
  for (const id of wins.open.keys()) tiling.insert(id, area)
  // A box with its side panel open takes a wider column (tiling.rs, box_panel).
  for (const id of [...widened.current]) if (!wins.open.get(id)?.panel) widened.current.delete(id), tiling.widen(id, area, -PANEL_W)
  for (const [id, w] of wins.open) if (w.panel && !widened.current.has(id)) widened.current.add(id), tiling.widen(id, area, PANEL_W)
  const zoomed = [...wins.open.entries()].filter(([, w]) => w.expanded).pop()?.[0]
  const focus = wins.focus && wins.open.has(wins.focus) ? wins.focus : null

  useEffect(() => {
    const move = (e: MouseEvent) => {
      const g = gesture.current
      if (!g) return
      if (g.kind === 'drag') {
        const target = tiling.hit(area, e.clientX, e.clientY, g.id)
        gesture.current = { ...g, x: e.clientX - g.dx, y: e.clientY - g.dy, target, moved: true }
      } else {
        tiling.resize(area, g.id, g.edge, e.clientX, e.clientY)
      }
      setActive(gesture.current)
      relayout((n) => n + 1)
    }
    const up = () => {
      const g = gesture.current
      if (g?.kind === 'drag' && g.target) tiling.swap(g.id, g.target)
      gesture.current = null
      setActive(null)
      relayout((n) => n + 1)
    }
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
    return () => {
      window.removeEventListener('mousemove', move)
      window.removeEventListener('mouseup', up)
    }
  }, [tiling, area.w, area.h])

  const open = [...wins.open.entries()]
  return (
    <div className="desktop">
      <div className="menubar">
        <span style={{ fontWeight: 600 }}>Finder</span>
        <span
          style={{ marginLeft: 'auto', cursor: 'default' }}
          title="ttyl: click for routines and profiles"
          onClick={() => (wins.manage ? bridge.hideManage() : bridge.showManage('routines'))}
        >
          <TrayIcon count={[...state.mates, ...state.helpers].filter((c) => c.status === 'ask').length} />
        </span>
        <span>Wed 10:46</span>
      </div>
      <MacDock />
      {tiling.rects(area).map(([id, r]) => {
        // Mate boxes hide with the input bar (the pill shows instead).
        if (!wins.bar) return null
        // Focus mode: one box attached above the bar, the rest away.
        if (focus && id !== focus) return null
        const g = active?.kind === 'drag' && active.id === id && active.moved ? active : null
        const place = id === focus ? panel : id === zoomed ? area : r
        const at = g ? { left: g.x, top: g.y } : { left: place.x, top: place.y }
        return (
          <div
            key={id}
            className={`tile${g || active?.kind === 'resize' ? ' still' : ''}${active?.kind === 'drag' && active.target === id ? ' tile-drop' : ''}`}
            style={{ position: 'absolute', ...at, width: place.w, height: place.h, zIndex: g || id === zoomed ? 6 : wins.focused === id ? 3 : 2 }}
            onMouseDownCapture={(e) => {
              bridge.openBox(id, { focus: true })
              const el = e.target as HTMLElement
              if (id !== zoomed && id !== focus && el.closest('.box-header') && !el.closest('button, input') && e.detail < 2) {
                gesture.current = { kind: 'drag', id, dx: e.clientX - place.x, dy: e.clientY - place.y, x: place.x, y: place.y, moved: false }
              }
            }}
          >
            <Box bridge={bridge} state={state} mateId={id} focused={wins.focused === id} expanded={id === zoomed} focusMode={id === focus} />
          </div>
        )
      })}
      {wins.bar && !zoomed && !focus &&
        tiling.rects(area).flatMap(([id, r]) => {
          const edges = tiling.edges(id)
          const splits: [Edge, React.CSSProperties][] = []
          if (edges.right) splits.push(['right', { left: r.x + r.w, top: r.y, width: GAP, height: r.h }])
          if (edges.bottom) splits.push(['bottom', { left: r.x, top: r.y + r.h, width: r.w, height: GAP }])
          return splits.map(([edge, style]) => (
            <div
              key={`${id}-${edge}`}
              className={`tile-split ${edge === 'right' ? 'col' : 'row'}${active?.kind === 'resize' && active.id === id && active.edge === edge ? ' active' : ''}`}
              style={style}
              title="Drag to resize"
              onMouseDown={(e) => {
                e.preventDefault()
                gesture.current = { kind: 'resize', id, edge }
                setActive(gesture.current)
              }}
            />
          ))
        })}
      {wins.bar && wins.huddle && (
        <div style={{ position: 'absolute', left: '50%', bottom: MAC_DOCK + 100, width: BAR_W, transform: 'translateX(-50%)', zIndex: 8 }}>
          <Huddle bridge={bridge} state={state} view={huddle} />
        </div>
      )}
      {wins.manage && (
        <div style={{ position: 'absolute', left: panel.x, top: panel.y, width: panel.w, height: panel.h, zIndex: 10 }}>
          <Manage
            bridge={bridge}
            tab={wins.manage}
            setTab={(t) => bridge.showManage(t)}
            workspace={wins.manageWorkspace ?? 1}
            setWorkspace={(n) => bridge.showManage('workspaces', n)}
          />
        </div>
      )}
      {wins.bar ? (
        <div style={{ position: 'absolute', left: 0, right: 0, bottom: MAC_DOCK + BAR_BOTTOM - 8, zIndex: 9 }}>
          <Bar
            bridge={bridge}
            state={state}
            target={target}
            setTarget={setTarget}
            workspace={ws}
            setWorkspace={setWs}
            aside={<Workspaces bridge={bridge} state={state} target={target} setTarget={setTarget} active={ws} setActive={setWs} rowStyle={rowStyle} />}
          />
        </div>
      ) : (
        <div style={{ position: 'absolute', left: '50%', bottom: MAC_DOCK + BAR_BOTTOM - 14, width: 240, height: 44, transform: 'translateX(-50%)', zIndex: 9 }}>
          <Pill bridge={bridge} state={state} />
        </div>
      )}
    </div>
  )
}

/** The macOS Dock, faked so screenshots read like the real desktop. */
function MacDock() {
  const tiles = ['#3b82f6', '#f5f5f4', '#f97316', '#22c55e', '#10b981', '#18181b', '#a3e635', '#27272a', '#fafafa', '#7c3aed', '#0ea5e9', '#ef4444', '#e4e4e7']
  return (
    <div className="mac-dock" aria-hidden>
      {tiles.map((c, i) => (
        <span key={i} style={{ background: c }} />
      ))}
    </div>
  )
}

/** The ttyl mark's crescent; a template image in the app. */
export function TrayIcon({ count }: { count: number }) {
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
      <svg width="18" height="18" viewBox="0 0 18 18" fill="currentColor">
        <path d="M10.2 2.6a6.6 6.6 0 1 0 4.8 9.9 5.2 5.2 0 0 1-4.8-9.9z" />
        <circle cx="14" cy="4" r=".9" />
      </svg>
      {count > 0 && (
        <span style={{ background: 'var(--ask)', color: '#17171a', borderRadius: 7, font: '700 10px/14px var(--font)', padding: '0 4px' }}>{count}</span>
      )}
    </span>
  )
}
