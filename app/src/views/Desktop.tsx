// Demo only: every surface on one page over a fake desktop, so the design
// can be reviewed in a browser. The real app puts each in its own window.

import { useEffect, useRef, useState } from 'react'
import type { Bridge } from '../lib/bridge.ts'
import { demoWindows, type DemoWindows } from '../lib/demo.ts'
import { useDaemon, useTarget } from '../lib/store.ts'
import { Bar } from './Bar.tsx'
import { Box } from './Box.tsx'
import { Dock } from './Dock.tsx'
import { Huddle, useHuddle } from './Huddle.tsx'
import { Manage } from './Manage.tsx'

export function Desktop({ bridge }: { bridge: Bridge }) {
  const state = useDaemon(bridge)
  const [target, setTarget] = useTarget(bridge)
  const huddle = useHuddle(bridge)
  const [wins, setWins] = useState<DemoWindows>({ open: new Map(), focused: null, huddle: false, manage: null })
  const [pos, setPos] = useState<Record<string, { x: number; y: number }>>({})
  const drag = useRef<{ id: string; dx: number; dy: number } | null>(null)

  useEffect(() => demoWindows.on(setWins), [])

  // Start with a couple of boxes open, like a lived-in desktop.
  useEffect(() => {
    const q = new URLSearchParams(location.search)
    const m = q.get('manage')
    if (m === 'team' || m === 'routines' || m === 'profiles' || m === 'integrations') bridge.showManage(m)
    if (q.has('team')) {
      // The coding team mid-run: pm and eng open, the stand-up up.
      bridge.openBox(q.get('box') ?? 'c_demo2', { focus: true })
      bridge.showHuddle()
    } else if (q.get('empty') == null) {
      bridge.openBox('c_demo1', { focus: false })
      bridge.openBox('c_demo3', { focus: true })
    }
  }, [bridge])

  useEffect(() => {
    const move = (e: MouseEvent) => {
      const d = drag.current
      if (d) setPos((p) => ({ ...p, [d.id]: { x: e.clientX - d.dx, y: e.clientY - d.dy } }))
    }
    const up = () => (drag.current = null)
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
    return () => {
      window.removeEventListener('mousemove', move)
      window.removeEventListener('mouseup', up)
    }
  }, [])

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
          <TrayIcon count={state.clippys.filter((c) => c.status === 'ask').length} />
        </span>
        <span>Wed 10:46</span>
      </div>
      <div style={{ position: 'absolute', top: 24, left: 0 }}>
        <Dock bridge={bridge} state={state} target={target} setTarget={setTarget} />
      </div>
      {open.map(([id, w], i) => {
        const p = pos[id] ?? { x: 360 + i * 460, y: 90 + i * 30 }
        const size = w.expanded ? { width: 720, height: 640 } : { width: 420, height: 520 }
        return (
          <div
            key={id}
            style={{ position: 'absolute', left: p.x, top: p.y, ...size, zIndex: wins.focused === id ? 5 : 2 }}
            onMouseDownCapture={(e) => {
              bridge.openBox(id, { focus: true })
              const header = (e.target as HTMLElement).closest('.box-header')
              if (header && !(e.target as HTMLElement).closest('button, input')) {
                drag.current = { id, dx: e.clientX - p.x, dy: e.clientY - p.y }
              }
            }}
          >
            <Box bridge={bridge} state={state} clippyId={id} focused={wins.focused === id} expanded={w.expanded} />
          </div>
        )
      })}
      {wins.huddle && (
        <div style={{ position: 'absolute', left: '50%', bottom: 100, width: 520, transform: 'translateX(-50%)', zIndex: 8 }}>
          <Huddle bridge={bridge} state={state} view={huddle} />
        </div>
      )}
      {wins.manage && (
        <div style={{ position: 'absolute', left: '50%', top: 80, width: 600, height: 560, transform: 'translateX(-50%)', zIndex: 10 }}>
          <Manage bridge={bridge} tab={wins.manage} setTab={(t) => bridge.showManage(t)} />
        </div>
      )}
      <div style={{ position: 'absolute', left: 0, right: 0, bottom: 20, zIndex: 9 }}>
        <Bar bridge={bridge} state={state} target={target} setTarget={setTarget} />
      </div>
    </div>
  )
}

/** The ttyl mark: a speech bubble with three typing dots; a template image in the app. */
export function TrayIcon({ count }: { count: number }) {
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
      <svg width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round">
        <path d="M4.5 2.5h9a3 3 0 0 1 3 3v4.5a3 3 0 0 1-3 3H7.5L4 15.5v-2.7A3 3 0 0 1 1.5 10V5.5a3 3 0 0 1 3-3z" />
        <circle cx="5.6" cy="7.75" r="1.15" fill="currentColor" stroke="none" />
        <circle cx="9" cy="7.75" r="1.15" fill="currentColor" stroke="none" />
        <circle cx="12.4" cy="7.75" r="1.15" fill="currentColor" stroke="none" />
      </svg>
      {count > 0 && (
        <span style={{ background: 'var(--ask)', color: '#17171a', borderRadius: 7, font: '700 10px/14px var(--font)', padding: '0 4px' }}>{count}</span>
      )}
    </span>
  )
}
