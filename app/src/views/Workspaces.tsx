// The workspaces: mate icons gathered into numbered boxes, beside the input
// bar (docs/DESIGN.md, "Workspaces"). Each workspace shows up to three
// icons, then "+N". Clicking a workspace's number shows its mates' boxes
// and tucks the rest away. Lives in the bar's window, so its clickable
// parts are reported with the bar's.

import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Bridge } from '../lib/bridge.ts'
import { Glyph, tintVar } from '../lib/glyphs.tsx'
import type { Target } from '../lib/routing.ts'
import { ago, label, type DaemonState } from '../lib/store.ts'
import type { MateView, WorkspaceView } from '../lib/types.ts'
import { StatusRing } from '../components/StatusRing.tsx'
import { MateStatus } from '../components/MateStatus.tsx'

const DAY = 24 * 3600_000
/** Icons a workspace shows before the rest fold into "+N". */
export const SHOWN = 3

/** A workspace box's width in px with `shown` icons and `hidden` folded into "+N" (styles.css, .ws). */
export function workspaceWidth(shown: number, hidden: number): number {
  const parts = 1 + shown + (hidden > 0 ? 1 : 0)
  return 3 + 7 + 18 + 40 * shown + (hidden > 0 ? 30 : 0) + 9 * (parts - 1)
}

/** The row's width: 2 px padding each side and 4 px between boxes. */
export function rowWidth(boxes: { shown: number; count: number }[]): number {
  return 4 + boxes.reduce((s, b) => s + workspaceWidth(b.shown, b.count - b.shown), 0) + 4 * Math.max(0, boxes.length - 1)
}

/**
 * How many icons each workspace shows so the row fits in `room` px: up to
 * three each, then the busiest boxes fold icons into "+N" first, the
 * current workspace last. If even numbers alone don't fit, the row wraps
 * upward (styles.css) instead of running off the screen.
 */
export function fitWorkspaces(groups: { n: number; count: number }[], active: number, room: number): Map<number, number> {
  // Numbers alone overflow: the row wraps to two lines, so use both.
  if (rowWidth(groups.map((g) => ({ shown: 0, count: g.count }))) > room) room = room * 2 - 80
  const boxes = groups.map((g) => ({ n: g.n, count: g.count, shown: Math.min(SHOWN, g.count) }))
  while (rowWidth(boxes) > room) {
    const pick = [...boxes]
      .filter((b) => b.shown > 0)
      .sort((a, b) => b.shown - a.shown || Number(a.n === active) - Number(b.n === active) || b.n - a.n)[0]
    if (!pick) break
    pick.shown--
  }
  return new Map(boxes.map((b) => [b.n, b.shown]))
}

interface Props {
  bridge: Bridge
  state: DaemonState
  target: Target[]
  setTarget(t: Target[]): void
  /** The workspace new mates join: the one last picked or targeted. */
  active: number
  setActive(n: number): void
}

export interface Workspace {
  n: number
  mates: MateView[]
}

/**
 * Mates grouped by workspace, in workspace then mate order. `created` adds
 * the workspaces that exist with nobody in them yet.
 */
export function workspacesOf(mates: MateView[], created: Iterable<number> = []): Workspace[] {
  const by = new Map<number, MateView[]>()
  for (const n of created) by.set(n, [])
  for (const c of [...mates].sort((a, b) => a.number - b.number)) {
    const n = c.workspace ?? 1
    by.set(n, [...(by.get(n) ?? []), c])
  }
  return [...by.entries()].sort((a, b) => a[0] - b[0]).map(([n, mates]) => ({ n, mates }))
}

/** The lowest workspace number nobody uses, for "New workspace". */
export function freeWorkspace(mates: MateView[], created: Iterable<number> = []): number {
  const used = new Set([...mates.map((c) => c.workspace ?? 1), ...created])
  let n = 1
  while (used.has(n) && n < 9) n++
  return n
}

export function Workspaces({ bridge, state, target, setTarget, active, setActive }: Props) {
  const [hover, setHover] = useState<{ c: MateView; x: number; y: number } | null>(null)
  const [menu, setMenu] = useState<{ c: MateView; x: number; y: number; confirm?: boolean } | null>(null)
  const [more, setMore] = useState<{ n: number; x: number; y: number } | null>(null)
  const [renaming, setRenaming] = useState<string | null>(null)
  const list = useWorkspaceList(bridge)
  const groups = workspacesOf(state.mates, list.keys())
  const names = new Map([...list.values()].filter((w) => w.name).map((w) => [w.n, w.name!]))
  const free = freeWorkspace(state.mates, list.keys())
  // The space between the bar and the screen's right edge.
  const strip = useRef<HTMLDivElement>(null)
  const [room, setRoom] = useState(10_000)
  useLayoutEffect(() => {
    const measure = () => {
      const el = strip.current
      if (el) setRoom(Math.max(120, Math.floor(window.innerWidth - el.getBoundingClientRect().left - 16)))
    }
    measure()
    window.addEventListener('resize', measure)
    return () => window.removeEventListener('resize', measure)
  })

  useEffect(() => {
    if (!menu && !more) return
    const close = () => (setMenu(null), setMore(null))
    // Enter confirms "Close mate"; any other key dismisses the menu.
    const onKey = (e: KeyboardEvent) => {
      if (menu?.confirm && e.key === 'Enter') return
      close()
    }
    window.addEventListener('blur', close)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('blur', close)
      window.removeEventListener('keydown', onKey)
    }
  }, [menu, more])

  const targeted = (id: string) => target.some((t) => t.kind === 'all' || (t.kind === 'mate' && t.id === id))

  function click(c: MateView, e: React.MouseEvent) {
    setMenu(null)
    setMore(null)
    setActive(c.workspace ?? 1)
    if (e.metaKey) {
      const has = target.some((t) => t.kind === 'mate' && t.id === c.id)
      const base = target.filter((t) => t.kind === 'mate')
      setTarget(has ? base.filter((t) => t.kind === 'mate' && t.id !== c.id) : [...base, { kind: 'mate', id: c.id }])
      return
    }
    setTarget([{ kind: 'mate', id: c.id }])
    bridge.openBox(c.id, { focus: true })
  }

  async function act(what: string, c: MateView) {
    // window.confirm() never shows in the app's webview, so closing asks
    // inside the menu instead.
    if (what === 'close') return setMenu((m) => (m ? { ...m, confirm: true } : m))
    setMenu(null)
    if (what === 'rename') setRenaming(c.id)
    if (what === 'minimize') bridge.hideBox(c.id)
    if (what.startsWith('move:')) {
      const n = Number(what.slice(5))
      await bridge.api('PATCH', `/v1/mates/${c.id}`, { workspace: n }).catch(() => {})
      setActive(n)
    }
    if (what === 'close-now') {
      await bridge.hideBox(c.id).catch(() => {})
      await bridge.api('DELETE', `/v1/mates/${c.id}`).catch(() => {})
    }
  }

  /** Shows a workspace's boxes and tucks the others' away. */
  async function show(w: Workspace) {
    setActive(w.n)
    setMenu(null)
    setMore(null)
    for (const c of state.mates) if ((c.workspace ?? 1) !== w.n) await bridge.hideBox(c.id).catch(() => {})
    for (const c of w.mates) await bridge.openBox(c.id, { focus: false }).catch(() => {})
  }

  const icon = (c: MateView) => {
    const dimmed = c.status === 'waiting' && Date.now() - c.status_since > DAY
    return (
      <button
        key={c.id}
        className={`dock-icon glass${targeted(c.id) ? ' targeted' : ''}${dimmed ? ' dimmed' : ''}`}
        aria-label={`ttyl ${c.number}, ${c.name ?? 'unnamed'}, ${c.status}${c.status_note ? `, ${c.status_note}` : ''}${c.status_emoji && c.status !== 'error' ? `, ${c.status_emoji}` : ''}`}
        onClick={(e) => click(c, e)}
        onDoubleClick={() => bridge.openBox(c.id, { focus: true, expand: true })}
        onContextMenu={(e) => {
          e.preventDefault()
          setHover(null)
          setMore(null)
          // Above the icon, and kept on screen at the right edge.
          const r = e.currentTarget.getBoundingClientRect()
          setMenu({ c, x: Math.min(e.clientX, innerWidth - 240), y: r.top - 6 })
        }}
        onMouseEnter={(e) => {
          // The label rises above the icon, clear of the bar.
          const r = e.currentTarget.getBoundingClientRect()
          setHover({ c, x: r.left, y: r.top - 10 })
        }}
      >
        <Glyph slot={c.slot} />
        <span className="num">{c.number}</span>
        <StatusRing status={c.status} />
        <Badge c={c} />
        {c.status === 'waiting' && c.unread > 0 && <span className="unread" style={{ background: tintVar(c.slot) }} />}
        {state.passed.has(c.id) && <span className="passed">✓</span>}
      </button>
    )
  }

  if (!groups.length) return null
  const fit = fitWorkspaces(
    groups.map((w) => ({ n: w.n, count: w.mates.length })),
    active,
    room,
  )
  const shownOf = (n: number) => fit.get(n) ?? SHOWN
  const opened = more && groups.find((g) => g.n === more.n)
  return (
    <div className="ws-strip" ref={strip} onMouseLeave={() => setHover(null)}>
      <div className="ws-row" role="toolbar" aria-label="Workspaces" style={{ maxWidth: room }}>
        {groups.map((w) => {
          const hidden = w.mates.slice(shownOf(w.n))
          // A workspace whose hidden mates need you says so on its "+N".
          const needs = hidden.some((c) => c.status === 'ask' || c.status === 'error')
          return (
            <div key={w.n} className={`ws${w.n === active ? ' active' : ''}`} aria-label={`Workspace ${w.n}`}>
              <button
                className="ws-num mono"
                title={`${names.get(w.n) ?? `Workspace ${w.n}`}: click to show its mates' boxes, right-click for its settings`}
                onClick={() => show(w)}
                onContextMenu={(e) => {
                  e.preventDefault()
                  setMenu(null)
                  setMore(null)
                  bridge.showManage('workspaces', w.n)
                }}
              >
                {w.n}
              </button>
              {w.mates.slice(0, shownOf(w.n)).map(icon)}
              {hidden.length > 0 && (
                <button
                  className={`ws-more mono${needs ? ' needs' : ''}`}
                  title={hidden.map((c) => label(c)).join(', ')}
                  onClick={(e) => {
                    const r = e.currentTarget.getBoundingClientRect()
                    setMenu(null)
                    setMore(more?.n === w.n ? null : { n: w.n, x: r.left, y: r.top - 10 })
                  }}
                >
                  +{hidden.length}
                </button>
              )}
            </div>
          )
        })}
      </div>

      {opened && (
        <div className="ws-pop glass" style={{ left: more.x, top: more.y }} role="group" aria-label={`More in workspace ${opened.n}`}>
          {opened.mates.slice(shownOf(opened.n)).map(icon)}
        </div>
      )}

      {hover && !menu && (
        <div className="dock-label glass" style={{ left: hover.x, top: hover.y, transform: 'translateY(-100%)' }}>
          {(() => {
            const c = state.mates.find((x) => x.id === hover.c.id) ?? hover.c
            return (
              <>
                <div>
                  <span className="mono">#{c.number}</span> {c.name ?? 'unnamed'} · {c.status} · {ago(c.status_since)}
                </div>
                {c.status === 'running' || c.status === 'stalled' ? (
                  <MateStatus mate={c} className="mate-status" />
                ) : (
                  c.status_note && <div className="note">{c.status_note}</div>
                )}
              </>
            )
          })()}
        </div>
      )}

      {menu && (
        <div className="menu glass" style={{ left: menu.x, bottom: innerHeight - menu.y + 4 }} role="menu">
          {menu.confirm ? (
            <>
              <div className="menu-note">
                Close <b>{label(menu.c)}</b>? It saves its memory, then its session ends.
              </div>
              <button className="danger" autoFocus onClick={() => act('close-now', menu.c)}>
                Close mate
              </button>
              <button onClick={() => setMenu(null)}>Cancel</button>
            </>
          ) : (
            <>
              <button onClick={() => act('rename', menu.c)}>Rename…</button>
              <button onClick={() => act('minimize', menu.c)}>Minimize</button>
              <hr />
              <div className="menu-head">Move to workspace</div>
              {groups
                .filter((w) => w.n !== (menu.c.workspace ?? 1))
                .map((w) => (
                  <button key={w.n} onClick={() => act(`move:${w.n}`, menu.c)}>
                    <span className="mono">{w.n}</span> · {names.get(w.n) ?? (w.mates.map((c) => label(c)).join(', ') || 'empty')}
                  </button>
                ))}
              {free !== (menu.c.workspace ?? 1) && <button onClick={() => act(`move:${free}`, menu.c)}>New workspace</button>}
              <hr />
              <button onClick={() => act('close', menu.c)}>Close mate…</button>
            </>
          )}
        </div>
      )}

      {renaming && (
        <RenameField
          mate={state.mates.find((c) => c.id === renaming)!}
          onDone={async (name) => {
            const id = renaming
            setRenaming(null)
            if (name !== null) await bridge.api('PATCH', `/v1/mates/${id}`, { name }).catch((e) => alert(String(e)))
          }}
        />
      )}
    </div>
  )
}

/**
 * The top-right corner badge. `error` is always the red "!" and `ask` keeps
 * its amber, so the two states that need the owner read at a glance; a
 * mate's emoji only changes what sits inside (docs/DESIGN.md, "Badge emoji").
 */
function Badge({ c }: { c: MateView }) {
  if (c.status === 'error') return <span className="badge error">!</span>
  const emoji = c.status_emoji
  if (c.status === 'ask') {
    return emoji ? (
      <span className="badge ask emoji" aria-hidden>
        {emoji}
      </span>
    ) : (
      <span className="badge ask">?</span>
    )
  }
  if (!emoji || c.status === 'stalled') return null
  return (
    <span className="badge emoji" aria-hidden>
      {emoji}
    </span>
  )
}

function RenameField({ mate, onDone }: { mate: MateView; onDone(name: string | null): void }) {
  const [value, setValue] = useState(mate?.name ?? '')
  if (!mate) return null
  return (
    <div className="menu glass ws-rename">
      <input
        autoFocus
        className="mono"
        value={value}
        maxLength={16}
        placeholder={`name for #${mate.number}`}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') onDone(value.trim())
          if (e.key === 'Escape') onDone(null)
        }}
        onBlur={() => onDone(null)}
        style={{ border: 0, outline: 'none', background: 'transparent', color: 'var(--text)', padding: '6px 8px', width: 170 }}
      />
    </div>
  )
}

/** Every workspace ttyld knows (with mates or created), kept current. */
export function useWorkspaceList(bridge: Bridge): Map<number, WorkspaceView> {
  const [list, setList] = useState(new Map<number, WorkspaceView>())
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
  return list
}
