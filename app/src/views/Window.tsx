// The one ttyl window (docs/DESIGN.md, "The one window"): workspaces as
// tabs along the top, the Inbox in a tall left column, every mate in the
// workspace as a session pane in a grid, and the input bar along the
// bottom talking to the focused session. A pane zooms to fill the grid
// (⌘⇧E) or tears off into its own floating box.

import { useEffect, useMemo, useRef, useState } from 'react'
import type { Bridge } from '../lib/bridge.ts'
import { label, useDaemon, useTarget, type DaemonState } from '../lib/store.ts'
import { GROUPS, groupMates, rowLine } from '../lib/inbox.ts'
import { Glyph } from '../lib/glyphs.tsx'
import type { MateView, WorkspaceView } from '../lib/types.ts'
import type { Target } from '../lib/routing.ts'
import { t } from '../lib/i18n/index.ts'
import { Bar } from './Bar.tsx'
import { SessionPane } from './SessionPane.tsx'

/** Columns for n panes: one row up to 2, then as square as it gets. */
export function gridColumns(n: number, width: number): number {
  if (n <= 1) return 1
  const max = Math.max(1, Math.floor(width / 380))
  const cols = n <= 2 ? n : Math.ceil(Math.sqrt(n))
  return Math.min(cols, max)
}

function useWorkspaces(bridge: Bridge): WorkspaceView[] {
  const [list, setList] = useState<Map<number, WorkspaceView>>(new Map())
  useEffect(() => {
    const put = (w: WorkspaceView) => setList((m) => new Map(m).set(w.n, w))
    bridge.api<WorkspaceView[]>('GET', '/v1/workspaces').then((ws) => ws.forEach(put), () => {})
    return bridge.onEvent((ev) => {
      if (ev.type === 'workspace') put(ev.workspace)
      if (ev.type === 'workspace_removed')
        setList((m) => {
          const next = new Map(m)
          next.delete(ev.n)
          return next
        })
    })
  }, [bridge])
  return [...list.values()].sort((a, b) => a.n - b.n)
}

interface Props {
  bridge: Bridge
  /** The session to show first (the shell's `mate`). */
  initial?: string | null
}

export function Window({ bridge, initial }: Props) {
  const state = useDaemon(bridge)
  const [target, setTarget] = useTarget(bridge)
  const workspaces = useWorkspaces(bridge)
  const [ws, setWs] = useState(1)
  const [focus, setFocus] = useState<string | null>(initial ?? null)
  const [zoom, setZoom] = useState<string | null>(null)
  const [inbox, setInbox] = useState(true)
  const [now, setNow] = useState(Date.now())
  const grid = useRef<HTMLDivElement>(null)
  const [gridW, setGridW] = useState(1000)
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(id)
  }, [])
  useEffect(() => {
    const el = grid.current
    if (!el) return
    const ro = new ResizeObserver(() => setGridW(el.clientWidth))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const show = (m: MateView) => {
    setWs(m.workspace ?? 1)
    setFocus(m.id)
    if (zoom && zoom !== m.id) setZoom(m.id)
  }
  // The bar talks to the focused session.
  useEffect(() => {
    if (focus) setTarget([{ kind: 'mate', id: focus }])
  }, [focus])
  useEffect(() => bridge.onFocusSession((id) => {
    const m = state.mates.find((x) => x.id === id)
    if (m) show(m)
  }), [bridge, state.mates, zoom])

  // In this window, "open a mate's box" means show its session here, and
  // the bar is part of the window: no hit regions, nothing to hide.
  const here = useMemo<Bridge>(
    () => ({
      ...bridge,
      openBox: async (id) => {
        const m = state.mates.find((x) => x.id === id) ?? state.helpers.find((x) => x.id === id)
        const top = m?.parent ? state.mates.find((x) => x.id === m.parent) : m
        if (top) show(top)
      },
      setHitRegions: () => {},
      hideBar: async () => {},
      showBar: async () => {},
      focusBar: async () => document.querySelector<HTMLElement>('.window-bar textarea, .window-bar input')?.focus(),
    }),
    [bridge, state.mates, state.helpers, zoom],
  )

  const inWs = state.mates.filter((m) => !m.parent && (m.workspace ?? 1) === ws).sort((a, b) => a.number - b.number)
  const panes = zoom ? inWs.filter((m) => m.id === zoom) : inWs
  const cols = gridColumns(panes.length, gridW)
  const wsList = workspaces.length ? workspaces : [{ n: 1, name: null } as WorkspaceView]
  const counts = (n: number) => state.mates.filter((m) => !m.parent && (m.workspace ?? 1) === n)
  const groups = groupMates(state.mates, now)

  // ⌘1–9 a mate's session, ⌃1–9 a workspace, ⌘\ the Inbox column.
  // Capture phase, ahead of the floating-box shortcuts (lib/shortcuts.ts).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const digit = /^Digit([1-9])$/.exec(e.code)
      if (digit && e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault()
        e.stopImmediatePropagation()
        setWs(Number(digit[1]))
        setZoom(null)
        return
      }
      if (digit && e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey) {
        const m = state.mates.find((x) => x.number === Number(digit[1]) && !x.parent)
        e.preventDefault()
        e.stopImmediatePropagation()
        if (m) show(m)
        return
      }
      if (e.metaKey && e.code === 'Backslash') {
        e.preventDefault()
        setInbox((v) => !v)
      }
      if (e.key === 'Escape' && zoom && !(e.target as HTMLElement)?.closest?.('.xterm, textarea, input')) setZoom(null)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  })

  return (
    <div className="window">
      <div className="window-title" data-tauri-drag-region>
        <div className="window-lights" data-tauri-drag-region />
        <div className="window-tabs" role="tablist" aria-label={t('Workspaces')}>
          {wsList.map((w) => {
            const ms = counts(w.n)
            const asks = ms.filter((m) => m.status === 'ask' || m.status === 'error').length
            return (
              <button
                key={w.n}
                role="tab"
                aria-selected={w.n === ws}
                className={`window-tab${w.n === ws ? ' on' : ''}`}
                title={t('Workspace {n} (⌃{n})', { n: w.n })}
                onClick={() => (setWs(w.n), setZoom(null))}
              >
                <span className="mono dim">{w.n}</span>
                {w.name ?? (w.dir ? w.dir.split('/').pop() : t('Workspace {n}', { n: w.n }))}
                <span className="window-tab-count">{ms.length}</span>
                {asks > 0 && <span className="tab-dot ask" aria-label={t('needs you')} />}
              </button>
            )
          })}
          <button className="icon-btn" title={t('New workspace')} aria-label={t('New workspace')} onClick={() => void bridge.showManage('workspaces').catch(() => {})}>
            +
          </button>
        </div>
        <div className="window-title-end" data-tauri-drag-region>
          <button className={`icon-btn${inbox ? ' on' : ''}`} title={t('Inbox column (⌘\\)')} aria-pressed={inbox} onClick={() => setInbox((v) => !v)}>
            <svg width="13" height="13" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden>
              <rect x="1.5" y="1.8" width="9" height="8.4" rx="1.6" />
              <path d="M4.5 1.8v8.4" />
            </svg>
          </button>
          <button className="icon-btn" title={t('Settings')} aria-label={t('Settings')} onClick={() => void bridge.showManage().catch(() => {})}>
            <svg width="13" height="13" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden>
              <circle cx="6" cy="6" r="1.8" />
              <path d="M6 1v1.4M6 9.6V11M1 6h1.4M9.6 6H11M2.5 2.5l1 1M8.5 8.5l1 1M9.5 2.5l-1 1M3.5 8.5l-1 1" strokeLinecap="round" />
            </svg>
          </button>
        </div>
      </div>

      <div className="window-main">
        {inbox && <InboxColumn state={state} groups={groups} now={now} focus={focus} onPick={show} />}
        <div className="window-grid" ref={grid} style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}>
          {panes.length === 0 && (
            <div className="window-empty">
              <div className="head">{t('No mates in this workspace yet')}</div>
              <div className="dim">{t('Type below to start one, or /new <name>.')}</div>
            </div>
          )}
          {panes.map((m) => (
            <SessionPane
              key={m.id}
              bridge={here}
              state={state}
              mate={m}
              focused={focus === m.id}
              zoomed={zoom === m.id}
              onFocus={() => focus !== m.id && setFocus(m.id)}
              onZoom={() => setZoom((z) => (z === m.id ? null : m.id))}
              onTearOff={() => void bridge.openBox(m.id, { focus: true }).catch(() => {})}
            />
          ))}
        </div>
      </div>

      <div className="window-bar">
        <Bar bridge={here} state={state} target={target} setTarget={(x: Target[]) => setTarget(x)} workspace={ws} setWorkspace={setWs} />
      </div>
    </div>
  )
}

function InboxColumn({
  state,
  groups,
  now,
  focus,
  onPick,
}: {
  state: DaemonState
  groups: ReturnType<typeof groupMates>
  now: number
  focus: string | null
  onPick(m: MateView): void
}) {
  return (
    <aside className="window-inbox" aria-label={t('Inbox')}>
      {GROUPS.map((g) =>
        groups[g.id].length === 0 ? null : (
          <section key={g.id}>
            <div className="window-inbox-head">
              {g.label} <span className="dim">{groups[g.id].length}</span>
            </div>
            {groups[g.id].map((m) => (
              <button key={m.id} className={`window-inbox-row${focus === m.id ? ' on' : ''}`} onClick={() => onPick(m)}>
                <Glyph slot={m.slot} size={16} />
                <span className="who">
                  <span className="name">
                    <span className="mono dim">#{m.number}</span> {m.name ?? label(m)}
                    {(m.workspace ?? 1) !== 1 && <span className="ws-tag mono">ws{m.workspace}</span>}
                  </span>
                  <span className="line">{rowLine(m, now)}</span>
                </span>
                <span className={`status-dot ${m.status}`} />
              </button>
            ))}
          </section>
        ),
      )}
      {state.mates.length === 0 && <div className="dim" style={{ padding: 12, fontSize: 12 }}>{t('Nothing yet.')}</div>}
    </aside>
  )
}
