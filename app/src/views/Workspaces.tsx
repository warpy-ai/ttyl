// The workspaces: mate icons gathered into numbered boxes, beside the input
// bar (docs/DESIGN.md, "Workspaces"). Each workspace shows up to three
// icons, then "+N". Clicking a workspace's number shows its mates' boxes
// and tucks the rest away. Lives in the bar's window, so its clickable
// parts are reported with the bar's.

import { renameMate } from '../lib/names.ts'
import { attentionOf } from '../lib/inbox.ts'
import { AgentIcon } from '../components/AgentIcon.tsx'
import { statusLabel } from '../lib/status.ts'
import { agentOf } from '../lib/agents.ts'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Bridge } from '../lib/bridge.ts'
import { Glyph, tintVar } from '../lib/glyphs.tsx'
import type { Target } from '../lib/routing.ts'
import { ago, label, type DaemonState } from '../lib/store.ts'
import type { MateView, WorkspaceView } from '../lib/types.ts'
import { StatusRing } from '../components/StatusRing.tsx'
import { MateStatus } from '../components/MateStatus.tsx'
import { t, tx } from '../lib/i18n/index.ts'

/** No cap: a fitted workspace shows every mate. */
const SHOWN_ALL = 99

/** Icon sizes in px: the current workspace's, the others', the smallest. */
export const BIG = 36
export const SMALL = 26
export const TINY = 20

/** How the row draws its workspaces (docs/DESIGN.md, "Workspaces"). */
export type RowStyle =
  /** The current workspace shows every mate at full size, the others small. */
  | 'expand'
  /** Every workspace the same size, like a segmented control. */
  | 'uniform'
  /** Only the current workspace shows icons; the others are numbers. */
  | 'focus'
  /** Named tabs in the window's title bar, each with its mates' icons. */
  | 'tabs'

/** What one workspace shows: its icon size (0: number only) and how many. */
export interface Fit {
  size: number
  shown: number
}

/** A workspace's width in px (styles.css, .ws); `label` is its name's width beyond the number's. */
export function workspaceWidth(size: number, shown: number, hidden: number, label = 0): number {
  const gap = size >= 28 ? 6 : 4
  const icons = size && shown ? 6 + shown * size + (shown - 1) * gap : 0
  return 16 + 10 + label + icons + (hidden > 0 ? 4 + 24 : 0)
}

/** The row's width: 4 px padding each side and 2 px between workspaces. */
export function rowWidth(boxes: { size: number; shown: number; count: number; label?: number }[]): number {
  return 8 + boxes.reduce((s, b) => s + workspaceWidth(b.size, b.size ? b.shown : 0, b.count - (b.size ? b.shown : 0), b.label), 0) + 2 * Math.max(0, boxes.length - 1)
}

/** [current workspace's size, the others'] to try in order, per style. */
const PLANS: Record<RowStyle, [number, number][]> = {
  expand: [
    [BIG, SMALL],
    [BIG, TINY],
    [28, TINY],
    [28, 0],
    [SMALL, 0],
  ],
  uniform: [
    [28, 28],
    [SMALL, SMALL],
    [TINY, TINY],
    [TINY, 0],
  ],
  focus: [
    [BIG, 0],
    [28, 0],
    [SMALL, 0],
  ],
  tabs: [
    [28, 22],
    [28, 18],
    [22, 18],
    [22, 0],
  ],
}

/**
 * Sizes the row to fit in `room` px. Every mate shows while a plan fits;
 * past the last plan the current workspace folds its last icons into
 * "+N", and if numbers alone still don't fit the row wraps upward
 * (styles.css) instead of running off the screen.
 */
export function fitWorkspaces(groups: { n: number; count: number; label?: number }[], active: number, room: number, style: RowStyle = 'expand'): Map<number, Fit> {
  const build = ([a, o]: [number, number]) => groups.map((g) => ({ n: g.n, count: g.count, label: g.label, size: g.n === active ? a : o, shown: g.count }))
  const plans = PLANS[style]
  let boxes = build(plans[plans.length - 1]!)
  for (const plan of plans) {
    const b = build(plan)
    if (rowWidth(b) <= room) {
      boxes = b
      break
    }
  }
  const cur = boxes.find((b) => b.n === active)
  while (rowWidth(boxes) > room && cur && cur.shown > 1) cur.shown--
  return new Map(boxes.map((b) => [b.n, { size: b.size, shown: b.size ? b.shown : 0 }]))
}

interface Props {
  bridge: Bridge
  state: DaemonState
  target: Target[]
  setTarget(t: Target[]): void
  /** The workspace new mates join: the one last picked or targeted. */
  active: number
  setActive(n: number): void
  /** How the row draws workspaces; the demo page tries the others. */
  rowStyle?: RowStyle
  /** Room to leave free at the right of the row, in px. */
  reserve?: number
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

export function Workspaces({ bridge, state, target, setTarget, active, setActive, rowStyle = 'expand', reserve = 16 }: Props) {
  const [hover, setHover] = useState<{ c: MateView; x: number; y: number } | null>(null)
  const [menu, setMenu] = useState<{ c: MateView; x: number; y: number; confirm?: boolean } | null>(null)
  const [more, setMore] = useState<{ n: number; x: number; y: number } | null>(null)
  const [renaming, setRenaming] = useState<string | null>(null)
  const list = useWorkspaceList(bridge)
  const groups = workspacesOf(state.mates, list.keys())
  const names = new Map([...list.values()].filter((w) => w.name).map((w) => [w.n, w.name!]))
  const free = freeWorkspace(state.mates, list.keys())
  // The current workspace's highlight slides to it (docs/DESIGN.md).
  const row = useRef<HTMLDivElement>(null)
  const [glow, setGlow] = useState<{ x: number; y: number; w: number; h: number } | null>(null)
  const measureGlow = () => {
    const el = row.current?.querySelector<HTMLElement>(`.ws[data-ws="${active}"]`)
    const next = el ? { x: el.offsetLeft, y: el.offsetTop, w: el.offsetWidth, h: el.offsetHeight } : null
    setGlow((g) => (JSON.stringify(next) === JSON.stringify(g) ? g : next))
  }
  useLayoutEffect(measureGlow)
  // Icons grow and shrink with a transition: follow them as they do.
  useEffect(() => {
    const r = row.current
    if (!r || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => measureGlow())
    ro.observe(r)
    r.querySelectorAll('.ws').forEach((el) => ro.observe(el))
    return () => ro.disconnect()
  })
  // The space between the bar and the screen's right edge.
  const strip = useRef<HTMLDivElement>(null)
  const [room, setRoom] = useState(10_000)
  useLayoutEffect(() => {
    const measure = () => {
      const el = strip.current
      if (el) setRoom(Math.max(120, Math.floor(window.innerWidth - el.getBoundingClientRect().left - reserve)))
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

  const targeted = (id: string) =>
    target.some((t) => t.kind === 'all' || (t.kind === 'mate' && t.id === id) || (t.kind === 'workspace' && t.ids.includes(id)))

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

  // Drag a mate's icon onto the input bar to give your next message its
  // box as context (docs/DESIGN.md, "Drafts, notes and context").
  const drag = useRef<{ id: string; x: number; y: number; moved: boolean } | null>(null)
  const dragged = useRef(false)
  const [ghost, setGhost] = useState<{ c: MateView; x: number; y: number } | null>(null)

  const icon = (c: MateView) => {
    // Settled (idle, last reply seen) fades; Later wears the crescent.
    const group = attentionOf(c, Date.now())
    return (
      <button
        key={c.id}
        className={`dock-icon glass${targeted(c.id) ? ' targeted' : ''}${group === 'settled' ? ' settled' : ''}`}
        aria-label={`ttyl ${c.number}, ${c.name ?? t('unnamed')}, ${statusLabel(c.status)}${c.asleep ? `, ${t('asleep')}` : ''}${c.status_note ? `, ${c.status_note}` : ''}${c.status_emoji && c.status !== 'error' ? `, ${c.status_emoji}` : ''}`}
        onClick={(e) => {
          // The click that ends a drag isn't a click.
          if (dragged.current) return void (dragged.current = false)
          click(c, e)
        }}
        onPointerDown={(e) => {
          if (e.button !== 0) return
          drag.current = { id: c.id, x: e.clientX, y: e.clientY, moved: false }
          e.currentTarget.setPointerCapture(e.pointerId)
        }}
        onPointerMove={(e) => {
          const d = drag.current
          if (!d || d.id !== c.id) return
          if (!d.moved && Math.hypot(e.clientX - d.x, e.clientY - d.y) < 6) return
          d.moved = true
          setHover(null)
          setGhost({ c, x: e.clientX, y: e.clientY })
          markBar(barAt(e.clientX, e.clientY))
        }}
        onPointerUp={(e) => {
          const d = drag.current
          drag.current = null
          if (!d?.moved) return
          dragged.current = true
          setGhost(null)
          markBar(null)
          // Dropped on the input bar: the next message points at this mate.
          if (barAt(e.clientX, e.clientY)) window.dispatchEvent(new CustomEvent('ttyl:context', { detail: c.id }))
        }}
        onPointerCancel={() => {
          drag.current = null
          setGhost(null)
          markBar(null)
        }}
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
        {agentOf(c.model).agent.id !== 'claude' && <AgentIcon className="agent-badge" agent={agentOf(c.model).agent.id} size={11} />}
        <StatusRing status={c.status} />
        <Badge c={c} />
        {c.later_until != null && (
          <span className="later-badge" title={t('Later')}>
            <svg className="moon" viewBox="0 0 24 24" aria-hidden><path d="M15.5 2.5A9.5 9.5 0 1 0 21.5 17 7.5 7.5 0 0 1 15.5 2.5Z" /></svg>
          </span>
        )}
        {c.status === 'waiting' && c.unread > 0 && <span className="unread" style={{ background: tintVar(c.slot) }} />}
        {state.passed.has(c.id) && <span className="passed">✓</span>}
      </button>
    )
  }

  if (!groups.length) return null
  const tabs = rowStyle === 'tabs'
  // A tab reads its workspace's name, else its folder, else its number.
  const nameOf = (n: number) => names.get(n) ?? list.get(n)?.dir?.split('/').filter(Boolean).pop() ?? t('Workspace {n}', { n })
  const fit = fitWorkspaces(
    groups.map((w) => ({ n: w.n, count: w.mates.length, label: tabs ? nameOf(w.n).length * 7.5 : 0 })),
    active,
    room,
    rowStyle,
  )
  const fitOf = (n: number): Fit => fit.get(n) ?? { size: BIG, shown: SHOWN_ALL }
  const shownOf = (n: number) => fitOf(n).shown
  const opened = more && groups.find((g) => g.n === more.n)
  return (
    <div className="ws-strip" ref={strip} onMouseLeave={() => setHover(null)}>
      <div className={`ws-row ${rowStyle}`} ref={row} role="toolbar" aria-label={t('Workspaces')} style={{ maxWidth: room }}>
        {glow && <span className="ws-glow" aria-hidden style={{ transform: `translate(${glow.x}px, ${glow.y}px)`, width: glow.w, height: glow.h }} />}
        {groups.map((w) => {
          const hidden = w.mates.slice(shownOf(w.n))
          // A workspace whose hidden mates need you says so on its "+N".
          const needs = hidden.some((c) => c.status === 'ask' || c.status === 'error')
          return (
            <div
              key={w.n}
              data-ws={w.n}
              className={`ws${w.n === active ? ' active' : ''}${fitOf(w.n).size && fitOf(w.n).size < 28 ? ' small' : ''}`}
              style={{ '--ic': `${fitOf(w.n).size || BIG}px` } as React.CSSProperties}
              aria-label={t('Workspace {n}', { n: w.n })}
            >
              <button
                className="ws-num mono"
                title={t("{name}: click to show its mates' boxes, right-click for its settings", { name: names.get(w.n) ?? t('Workspace {n}', { n: w.n }) })}
                onClick={() => show(w)}
                onContextMenu={(e) => {
                  e.preventDefault()
                  setMenu(null)
                  setMore(null)
                  bridge.showManage('workspaces', w.n)
                }}
              >
                {tabs ? nameOf(w.n) : w.n}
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
        <div className="ws-pop glass" style={{ left: more.x, top: more.y }} role="group" aria-label={t('More in workspace {n}', { n: opened.n })}>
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
                  <span className="mono">#{c.number}</span> {c.name ?? t('unnamed')} · {statusLabel(c.status)}{c.asleep ? ` · ${t('asleep')}` : ''} · {ago(c.status_since)}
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
                {tx('Close {name}? It saves its memory, then its session ends.', { name: <b>{label(menu.c)}</b> })}
              </div>
              <button className="danger" autoFocus onClick={() => act('close-now', menu.c)}>
                {t('Close mate')}
              </button>
              <button onClick={() => setMenu(null)}>{t('Cancel')}</button>
            </>
          ) : (
            <>
              <button onClick={() => act('rename', menu.c)}>{t('Rename…')}</button>
              <button onClick={() => act('minimize', menu.c)}>{t('Minimize')}</button>
              <hr />
              <div className="menu-head">{t('Move to workspace')}</div>
              {groups
                .filter((w) => w.n !== (menu.c.workspace ?? 1))
                .map((w) => (
                  <button key={w.n} onClick={() => act(`move:${w.n}`, menu.c)}>
                    <span className="mono">{w.n}</span> · {names.get(w.n) ?? (w.mates.map((c) => label(c)).join(', ') || t('empty'))}
                  </button>
                ))}
              {free !== (menu.c.workspace ?? 1) && <button onClick={() => act(`move:${free}`, menu.c)}>{t('New workspace')}</button>}
              <hr />
              <button onClick={() => act('close', menu.c)}>{t('Close mate…')}</button>
            </>
          )}
        </div>
      )}

      {renaming && (
        <RenameField
          mate={state.mates.find((c) => c.id === renaming)!}
          rename={(mate, name) => renameMate(bridge, mate, name, state.mates)}
          onDone={() => setRenaming(null)}
        />
      )}
      {ghost && (
        <div className="drag-ghost glass" style={{ left: ghost.x, top: ghost.y }} aria-hidden>
          <Glyph slot={ghost.c.slot} size={14} /> #{ghost.c.number} {ghost.c.name ?? ''} as context
        </div>
      )}
    </div>
  )
}

/** The input bar under a point, if any. */
function barAt(x: number, y: number): Element | null {
  return document.elementFromPoint(x, y)?.closest('.bar') ?? null
}

/** Outlines the bar while a mate is dragged over it. */
function markBar(bar: Element | null) {
  for (const b of document.querySelectorAll('.bar.context-over')) if (b !== bar) b.classList.remove('context-over')
  bar?.classList.add('context-over')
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

/** The dock menu's "Rename…": Enter saves (empty clears), Esc or clicking away cancels. */
function RenameField({ mate, rename, onDone }: { mate: MateView; rename(mate: MateView, name: string): Promise<string | null>; onDone(): void }) {
  const [value, setValue] = useState(mate?.name ?? '')
  const [error, setError] = useState<string | null>(null)
  if (!mate) return null
  return (
    <div className="menu glass ws-rename">
      <input
        autoFocus
        className="mono"
        value={value}
        maxLength={16}
        placeholder={t('name for #{n}', { n: mate.number })}
        aria-label={t('Rename #{n}', { n: mate.number })}
        aria-invalid={!!error}
        onFocus={(e) => e.target.select()}
        onChange={(e) => (setValue(e.target.value), setError(null))}
        onKeyDown={async (e) => {
          if (e.key === 'Escape') return onDone()
          if (e.key !== 'Enter') return
          const err = await rename(mate, value)
          if (err) setError(err)
          else onDone()
        }}
        onBlur={() => onDone()}
        style={{ border: 0, outline: 'none', background: 'transparent', color: 'var(--text)', padding: '6px 8px', width: 170 }}
      />
      {error && (
        <div className="name-error" role="alert">
          {error}
        </div>
      )}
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
