// The one ttyl window (docs/DESIGN.md, "The one window"): the desktop
// app, inside a window. The workspaces row sits in the title bar like
// tabs, the mates' boxes tile below it exactly as they tile on the
// desktop (drag a header to swap, drag a gap to resize, ⌘⇧E expand, ⌘⇧F
// focus, ⌘M / ⌘W put away, ⌥⌘A arrange, ⌥⌘M minimize all, ⌘` cycle),
// and the input bar runs along the bottom. Each box is a session with
// terminal tabs; its tear-off button floats it as its own window.

import { useEffect, useMemo, useRef, useState } from 'react'
import type { Bridge } from '../lib/bridge.ts'
import { createStage, type StageState } from '../lib/stage.ts'
import { useDaemon, useTarget } from '../lib/store.ts'
import { GAP, MIN_W, PANEL_W, Tiling, type Edge, type Rect } from '../lib/tiling.ts'
import { useWindowShortcuts } from '../lib/shortcuts.ts'
import { t } from '../lib/i18n/index.ts'
import { Bar } from './Bar.tsx'
import { Huddle, useHuddle } from './Huddle.tsx'
import { SessionPane } from './SessionPane.tsx'
import { Workspaces } from './Workspaces.tsx'

const TITLE_H = 52
const BAR_ROOM = 92
const MARGIN = 8

interface Props {
  bridge: Bridge
  /** The session to show first (the shell's `mate`). */
  initial?: string | null
}

export function Window({ bridge: outer, initial }: Props) {
  const state = useDaemon(outer)
  const mates = useRef(state.mates)
  mates.current = [...state.mates, ...state.helpers]
  const stage = useMemo(() => createStage(outer, () => mates.current), [outer])
  const bridge = stage.bridge
  const [s, setS] = useState<StageState>(stage.get())
  useEffect(() => stage.on(setS), [stage])
  const [target, setTarget] = useTarget(bridge)
  const huddle = useHuddle(bridge)
  useWindowShortcuts(bridge)

  // ⌘1–9 in the bar picks mate N; show its box here too.
  useEffect(() => {
    const ids = target.flatMap((x) => (x.kind === 'mate' ? [x.id] : []))
    if (ids.length === 1 && !s.open.has(ids[0]!)) void bridge.openBox(ids[0]!, { focus: false })
  }, [target])
  // The shell (menu bar, a notification) asked to show a mate here.
  useEffect(() => outer.onFocusSession((id) => void bridge.openBox(id, { focus: true })), [outer, bridge])
  useEffect(() => outer.onFocusBar(() => void bridge.focusBar()), [outer, bridge])
  useEffect(() => {
    if (initial) void bridge.openBox(initial, { focus: true })
  }, [initial, state.mates.length > 0])
  // Boxes of mates that closed go away.
  useEffect(() => {
    if (!state.connected) return
    for (const id of s.open.keys()) if (!mates.current.some((m) => m.id === id)) void bridge.hideBox(id)
  }, [state.mates, state.connected])

  const [view, setView] = useState({ w: innerWidth, h: innerHeight })
  useEffect(() => {
    const onResize = () => setView({ w: innerWidth, h: innerHeight })
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])
  const area: Rect = {
    x: MARGIN,
    y: TITLE_H,
    w: Math.max(MIN_W, view.w - 2 * MARGIN),
    h: Math.max(200, view.h - TITLE_H - BAR_ROOM),
  }
  // Focus mode: the box attached above the bar, bar-wide.
  const panelW = Math.min(760, area.w)
  const panel: Rect = { x: (view.w - panelW) / 2, y: area.y, w: panelW, h: area.h }

  // One tiling per workspace, like the shell's per-screen tilings.
  const tilings = useRef(new Map<number, Tiling>()).current
  const widened = useRef(new Set<string>()).current
  const arranged = useRef(0)
  const [, relayout] = useState(0)
  if (arranged.current !== s.arranged) {
    arranged.current = s.arranged
    tilings.clear()
    widened.clear()
  }
  const tiling = tilings.get(s.workspace) ?? tilings.set(s.workspace, new Tiling()).get(s.workspace)!
  const here = [...s.open.keys()].filter((id) => stage.workspaceOf(id) === s.workspace)
  for (const id of tiling.ids()) if (!here.includes(id)) tiling.remove(id), widened.delete(id)
  for (const id of here) tiling.insert(id, area)
  for (const id of [...widened]) if (tiling.contains(id) && !s.open.get(id)?.panel) widened.delete(id), tiling.widen(id, area, -PANEL_W)
  for (const id of here) if (s.open.get(id)?.panel && !widened.has(id)) widened.add(id), tiling.widen(id, area, PANEL_W)
  const zoomed = here.filter((id) => s.open.get(id)?.expanded).pop()
  const focus = s.focus && here.includes(s.focus) ? s.focus : null

  const gesture = useRef<
    | { kind: 'drag'; id: string; dx: number; dy: number; x: number; y: number; target?: string; moved: boolean }
    | { kind: 'resize'; id: string; edge: Edge }
    | null
  >(null)
  const [active, setActive] = useState<typeof gesture.current>(null)
  useEffect(() => {
    const move = (e: MouseEvent) => {
      const g = gesture.current
      if (!g) return
      if (g.kind === 'drag') {
        if (!g.moved && Math.hypot(e.clientX - g.dx - g.x, e.clientY - g.dy - g.y) < 4) return
        const over = tiling.hit(area, e.clientX, e.clientY, g.id)
        gesture.current = { ...g, x: e.clientX - g.dx, y: e.clientY - g.dy, target: over, moved: true }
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

  const rects = tiling.rects(area)
  return (
    <div className="window">
      <div className="window-title" data-tauri-drag-region>
        <div className="window-lights" data-tauri-drag-region />
        <div className="window-ws">
          <Workspaces bridge={bridge} state={state} target={target} setTarget={setTarget} active={s.workspace} setActive={stage.setWorkspace} />
        </div>
        <div className="window-title-end" data-tauri-drag-region>
          <button className="icon-btn" title={t('Settings')} aria-label={t('Settings')} onClick={() => void outer.showManage().catch(() => {})}>
            <svg width="13" height="13" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden>
              <circle cx="6" cy="6" r="1.8" />
              <path d="M6 1v1.4M6 9.6V11M1 6h1.4M9.6 6H11M2.5 2.5l1 1M8.5 8.5l1 1M9.5 2.5l-1 1M3.5 8.5l-1 1" strokeLinecap="round" />
            </svg>
          </button>
        </div>
      </div>

      {here.length === 0 && (
        <div className="window-empty" style={{ top: area.y, height: area.h }}>
          <div className="head">{t('No boxes open in this workspace')}</div>
          <div className="dim">{t('Click a mate above, press ⌘1–9, or type below to start one.')}</div>
        </div>
      )}
      {rects.map(([id, r]) => {
        const mate = state.mates.find((m) => m.id === id)
        if (!mate) return null
        // Focus mode: one box attached above the bar, the rest away.
        if (focus && id !== focus) return null
        const g = active?.kind === 'drag' && active.id === id && active.moved ? active : null
        const place = id === focus ? panel : id === zoomed ? area : r
        const at = g ? { left: g.x, top: g.y } : { left: place.x, top: place.y }
        return (
          <div
            key={id}
            className={`tile${g || active?.kind === 'resize' ? ' still' : ''}${active?.kind === 'drag' && active.target === id ? ' tile-drop' : ''}`}
            style={{ position: 'absolute', ...at, width: place.w, height: place.h, zIndex: g || id === zoomed ? 6 : s.focused === id ? 3 : 2 }}
            onMouseDownCapture={(e) => {
              if (s.focused !== id) void bridge.openBox(id, { focus: true })
              const el = e.target as HTMLElement
              if (id !== zoomed && id !== focus && el.closest('.box-header') && !el.closest('button, input') && e.detail < 2) {
                gesture.current = { kind: 'drag', id, dx: e.clientX - place.x, dy: e.clientY - place.y, x: place.x, y: place.y, moved: false }
              }
            }}
          >
            <SessionPane
              bridge={bridge}
              state={state}
              mate={mate}
              focused={s.focused === id}
              expanded={id === zoomed}
              focusMode={id === focus}
              onTearOff={() => {
                void bridge.hideBox(id)
                void outer.openBox(id, { focus: true }).catch(() => {})
              }}
            />
          </div>
        )
      })}
      {!zoomed &&
        !focus &&
        rects.flatMap(([id, r]) => {
          const edges = tiling.edges(id)
          const splits: [Edge, React.CSSProperties][] = []
          if (edges.right) splits.push(['right', { left: r.x + r.w, top: r.y, width: GAP, height: r.h }])
          if (edges.bottom) splits.push(['bottom', { left: r.x, top: r.y + r.h, width: r.w, height: GAP }])
          return splits.map(([edge, style]) => (
            <div
              key={`${id}-${edge}`}
              className={`tile-split ${edge === 'right' ? 'col' : 'row'}${active?.kind === 'resize' && active.id === id && active.edge === edge ? ' active' : ''}`}
              style={style}
              title={t('Drag to resize')}
              onMouseDown={(e) => {
                e.preventDefault()
                gesture.current = { kind: 'resize', id, edge }
                setActive(gesture.current)
              }}
            />
          ))
        })}
      {s.huddle && (
        <div className="window-huddle">
          <Huddle bridge={bridge} state={state} view={huddle} />
        </div>
      )}
      <div className="window-bar">
        <Bar bridge={bridge} state={state} target={target} setTarget={setTarget} workspace={s.workspace} setWorkspace={stage.setWorkspace} />
      </div>
    </div>
  )
}
