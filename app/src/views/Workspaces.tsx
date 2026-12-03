// The workspaces: mate icons gathered into numbered boxes, beside the input
// bar (docs/DESIGN.md, "Workspaces"). Each workspace shows up to three
// icons, then "+N". Clicking a workspace's number shows its mates' boxes
// and tucks the rest away. There's no cap on workspaces: those that don't
// fit fold into "…". Lives in the bar's window, so its clickable parts are
// reported with the bar's.

import { renameMate } from '../lib/names.ts'
import { attentionOf } from '../lib/inbox.ts'
import { AgentIcon } from '../components/AgentIcon.tsx'
import { statusLabel } from '../lib/status.ts'
import { agentOf } from '../lib/agents.ts'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Bridge } from '../lib/bridge.ts'
import { Glyph, tintVar } from '../lib/glyphs.tsx'
import type { Target } from '../lib/routing.ts'
import { ago, label, useWorkspaceList, type DaemonState } from '../lib/store.ts'
import { canInvite, guestIn, inRoster, leadOf, projectName, rosterCalls } from '../lib/roster.ts'
import { projectRoster } from '../lib/project.ts'
import { hint } from '../lib/keys.ts'
import { useMetaHold } from '../lib/shortcuts.ts'
import type { MateView, WorkspaceUpdate } from '../lib/types.ts'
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

/** The "…" button's width with its gap, in px (styles.css, .ws-overflow). */
export const OVERFLOW = 30

/**
 * Which workspaces the row shows when even the smallest plan doesn't fit
 * them all: the current one, then those whose mates need you, then those
 * with mates, then the rest, by number within each. The others fold into
 * "…". Shown ones keep number order.
 */
export function foldWorkspaces(
  groups: { n: number; count: number; needs?: boolean; label?: number }[],
  active: number,
  room: number,
  style: RowStyle = 'expand',
): { shown: number[]; folded: number[] } {
  const plans = PLANS[style]
  const [a, o] = plans[plans.length - 1]!
  // At its smallest: the current workspace with one icon, the others as
  // the last plan draws them.
  const box = (g: (typeof groups)[number]) => {
    const size = g.n === active ? a : o
    return { size, shown: size ? Math.min(g.count, g.n === active ? 1 : g.count) : 0, count: g.count, label: g.label }
  }
  if (rowWidth(groups.map(box)) <= room) return { shown: groups.map((g) => g.n), folded: [] }
  const rank = (g: (typeof groups)[number]) => (g.n === active ? 0 : g.needs ? 1 : g.count ? 2 : 3)
  const kept: typeof groups = []
  for (const g of [...groups].sort((x, y) => rank(x) - rank(y) || x.n - y.n)) {
    // Strictly in that order: a narrower one later never jumps the queue.
    if (kept.length && rowWidth([...kept, g].map(box)) + OVERFLOW > room) break
    kept.push(g)
  }
  const keep = new Set(kept.map((g) => g.n))
  return { shown: groups.filter((g) => keep.has(g.n)).map((g) => g.n), folded: groups.filter((g) => !keep.has(g.n)).map((g) => g.n) }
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
 * The workspaces in number order, each with its roster (lib/roster.ts):
 * an invited global mate shows in every workspace it is in. `created`
 * adds the workspaces that exist with nobody in them yet.
 */
export function workspacesOf(rosters: ReadonlyMap<number, MateView[]>, created: Iterable<number> = []): Workspace[] {
  const ns = [...new Set([...rosters.keys(), ...created])].sort((a, b) => a - b)
  return ns.map((n) => ({ n, mates: rosters.get(n) ?? [] }))
}

export function Workspaces({ bridge, state, target, setTarget, active, setActive, rowStyle = 'expand', reserve = 16 }: Props) {
  const [hover, setHover] = useState<{ c: MateView; n: number; x: number; y: number } | null>(null)
  // A mate's menu, from its icon in workspace `n`: Archive asks in place,
  // Invite lists the projects it can join, and a refusal from ttyld shows
  // at its foot.
  const [menu, setMenu] = useState<{ c: MateView; n: number; x: number; y: number; confirm?: boolean; invite?: boolean; error?: string } | null>(null)
  const [more, setMore] = useState<{ n: number; x: number; y: number } | null>(null)
  // The workspaces folded into "…", listed under it.
  const [overflow, setOverflow] = useState<{ x: number; y: number } | null>(null)
  const [renaming, setRenaming] = useState<string | null>(null)
  // A workspace number's menu: its project view and its settings.
  const [numMenu, setNumMenu] = useState<{ n: number; x: number; y: number } | null>(null)
  const list = useWorkspaceList(bridge)
  // Each project's icons in ⌘-key order: the lead, its own mates, its guests (lib/project.ts).
  const groups = workspacesOf(state.rosters, list.keys()).map((w) => ({ ...w, mates: projectRoster(w.n, list.get(w.n)?.lead, state.mates).map((r) => r.mate) }))
  // Holding ⌘ shows each key over its icon in the current project.
  const held = useMetaHold()
  const keys = new Map(projectRoster(active, list.get(active)?.lead, state.mates).map((r) => [r.mate.id, r.key]))
  const names = new Map([...list.values()].filter((w) => w.name).map((w) => [w.n, w.name!]))
  const calls = rosterCalls(bridge, names)
  /** Workspace `n`'s lead's id (lib/roster.ts). */
  const leadIn = (n: number) => leadOf(n, list.get(n)?.lead, state.mates)?.id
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
    if (!numMenu) return
    const close = (e: Event) => !(e.target as Element | null)?.closest?.('.ws-num-menu') && setNumMenu(null)
    const off = () => setNumMenu(null)
    window.addEventListener('mousedown', close)
    window.addEventListener('keydown', off)
    window.addEventListener('blur', off)
    return () => {
      window.removeEventListener('mousedown', close)
      window.removeEventListener('keydown', off)
      window.removeEventListener('blur', off)
    }
  }, [numMenu])

  useEffect(() => {
    if (!menu && !more && !overflow) return
    const close = () => (setMenu(null), setMore(null), setOverflow(null))
    // Enter confirms "Archive mate"; any other key dismisses the menu.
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
  }, [menu, more, overflow])

  const targeted = (id: string) =>
    target.some((t) => t.kind === 'all' || (t.kind === 'mate' && t.id === id) || (t.kind === 'workspace' && t.ids.includes(id)))

  /** A click on mate `c`'s icon in workspace `n`'s group. */
  function click(c: MateView, n: number, e: React.MouseEvent) {
    setMenu(null)
    setMore(null)
    setActive(n)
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
    // window.confirm() never shows in the app's webview, so archiving asks
    // inside the menu instead.
    if (what === 'archive') return setMenu((m) => (m ? { ...m, confirm: true } : m))
    if (what === 'invite') return setMenu((m) => (m ? { ...m, invite: true } : m))
    const [verb = '', arg] = what.split(':')
    const roster: Record<string, () => Promise<string>> = {
      global: () => calls.makeGlobal(c),
      invite: () => calls.invite(c, Number(arg)),
      remove: () => calls.uninvite(c, Number(arg)),
      lead: () => calls.makeLead(c, Number(arg)),
    }
    if (verb in roster) {
      // A refusal (a name the project has, a mate working there) stays in the menu.
      return roster[verb]!().then(
        () => setMenu(null),
        (e) => setMenu((m) => (m ? { ...m, invite: false, error: String((e as Error).message ?? e) } : m)),
      )
    }
    setMenu(null)
    if (what === 'memory') void bridge.openMemory({ mate: c.id }).catch(() => {})
    if (what === 'journal') void bridge.openJournal(c.id)
    if (what === 'rename') setRenaming(c.id)
    if (what === 'role') void bridge.openBox(c.id, { focus: true }).then(() => bridge.askRole(c.id))
    if (what === 'minimize') bridge.hideBox(c.id)
    if (what.startsWith('move:')) {
      // "New workspace": ttyld picks its number.
      const n = what === 'move:new' ? await bridge.api<WorkspaceUpdate>('POST', '/v1/workspaces', {}).then((u) => u.workspace.n, () => null) : Number(what.slice(5))
      if (n == null) return
      await bridge.api('PATCH', `/v1/mates/${c.id}`, { workspace: n }).catch(() => {})
      setActive(n)
    }
    if (what === 'archive-now') {
      await bridge.hideBox(c.id).catch(() => {})
      await bridge.api('POST', `/v1/mates/${c.id}/archive`).catch(() => {})
    }
  }

  /** Shows a workspace's boxes and tucks the others' away. */
  async function show(w: Workspace) {
    setActive(w.n)
    setMenu(null)
    setMore(null)
    setOverflow(null)
    for (const c of state.mates) if (!inRoster(c, w.n)) await bridge.hideBox(c.id).catch(() => {})
    for (const c of w.mates) await bridge.openBox(c.id, { focus: false }).catch(() => {})
  }

  // Drag a mate's icon onto the input bar to give your next message its
  // box as context (docs/DESIGN.md, "Drafts, notes and context").
  const drag = useRef<{ id: string; x: number; y: number; moved: boolean } | null>(null)
  const dragged = useRef(false)
  const [ghost, setGhost] = useState<{ c: MateView; x: number; y: number } | null>(null)

  /** Mate `c`'s icon in workspace `n`'s group. */
  const icon = (c: MateView, n: number) => {
    // Settled (idle, last reply seen) fades; Later wears the crescent.
    const group = attentionOf(c, Date.now())
    const leads = leadIn(n) === c.id
    return (
      <button
        key={c.id}
        className={`dock-icon glass${targeted(c.id) ? ' targeted' : ''}${group === 'settled' ? ' settled' : ''}`}
        aria-label={`ttyl ${c.number}, ${c.name ?? t('unnamed')}, ${statusLabel(c.status)}${c.global ? `, ${t('global')}` : ''}${leads ? `, ${t('lead')}` : ''}${c.asleep ? `, ${t('asleep')}` : ''}${c.status_note ? `, ${c.status_note}` : ''}${c.status_emoji && c.status !== 'error' ? `, ${c.status_emoji}` : ''}`}
        onClick={(e) => {
          // The click that ends a drag isn't a click.
          if (dragged.current) return void (dragged.current = false)
          click(c, n, e)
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
          // Under the icon (the row is in the title bar), kept on screen at the right edge.
          const r = e.currentTarget.getBoundingClientRect()
          setMenu({ c, n, x: Math.min(e.clientX, innerWidth - 240), y: r.bottom + 6 })
        }}
        onMouseEnter={(e) => {
          // The label drops under the icon: the row is in the title bar.
          const r = e.currentTarget.getBoundingClientRect()
          setHover({ c, n, x: r.left, y: r.bottom + 10 })
        }}
      >
        <Glyph slot={c.slot} />
        <span className="num">{c.number}</span>
        {held && n === active && keys.get(c.id) && (
          <span className="key-hint" aria-hidden>
            {hint('mate', keys.get(c.id)! - 1)}
          </span>
        )}
        {agentOf(c.model).id !== 'claude' && <AgentIcon className="agent-badge" agent={agentOf(c.model).id} size={11} />}
        <StatusRing status={c.status} />
        <Badge c={c} />
        {c.later_until != null && (
          <span className="later-badge" title={t('Later')}>
            <svg className="moon" viewBox="0 0 24 24" aria-hidden><path d="M15.5 2.5A9.5 9.5 0 1 0 21.5 17 7.5 7.5 0 0 1 15.5 2.5Z" /></svg>
          </span>
        )}
        {c.status === 'waiting' && c.unread > 0 && <span className="unread" style={{ background: tintVar(c.slot) }} />}
        {state.passed.has(c.id) && <span className="passed">✓</span>}
        {c.global && <GlobalMark guest={guestIn(c, n)} />}
        {leads && <LeadMark />}
      </button>
    )
  }

  if (!groups.length) return null
  const tabs = rowStyle === 'tabs'
  // A tab reads its workspace's name, else its folder, else its number.
  const nameOf = (n: number) => names.get(n) ?? list.get(n)?.dir?.split('/').filter(Boolean).pop() ?? t('Workspace {n}', { n })
  const sized = groups.map((w) => ({
    n: w.n,
    count: w.mates.length,
    needs: w.mates.some((c) => c.status === 'ask' || c.status === 'error'),
    // A tab's name, or the digits a number has past the first.
    label: tabs ? nameOf(w.n).length * 7.5 : (String(w.n).length - 1) * 8,
  }))
  const { shown, folded } = foldWorkspaces(sized, active, room, rowStyle)
  const visible = groups.filter((w) => shown.includes(w.n))
  const fit = fitWorkspaces(
    sized.filter((g) => shown.includes(g.n)),
    active,
    room - (folded.length ? OVERFLOW : 0),
    rowStyle,
  )
  const fitOf = (n: number): Fit => fit.get(n) ?? { size: BIG, shown: SHOWN_ALL }
  const shownOf = (n: number) => fitOf(n).shown
  const opened = more && groups.find((g) => g.n === more.n)
  const foldedNeed = groups.some((w) => folded.includes(w.n) && w.mates.some((c) => c.status === 'ask' || c.status === 'error'))
  return (
    <div className="ws-strip" ref={strip} onMouseLeave={() => setHover(null)}>
      <div className={`ws-row ${rowStyle}`} ref={row} role="toolbar" aria-label={t('Workspaces')} style={{ maxWidth: room }}>
        {glow && <span className="ws-glow" aria-hidden style={{ transform: `translate(${glow.x}px, ${glow.y}px)`, width: glow.w, height: glow.h }} />}
        {visible.map((w) => {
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
                title={t("{name}: click to show its mates' boxes, right-click to open the project or its settings", { name: names.get(w.n) ?? t('Workspace {n}', { n: w.n }) })}
                onClick={() => show(w)}
                onContextMenu={(e) => {
                  e.preventDefault()
                  setMenu(null)
                  setMore(null)
                  setNumMenu({ n: w.n, x: e.clientX, y: e.clientY + 6 })
                }}
              >
                {tabs ? nameOf(w.n) : w.n}
              </button>
              {w.mates.slice(0, shownOf(w.n)).map((c) => icon(c, w.n))}
              {hidden.length > 0 && (
                <button
                  className={`ws-more mono${needs ? ' needs' : ''}`}
                  title={hidden.map((c) => label(c)).join(', ')}
                  onClick={(e) => {
                    const r = e.currentTarget.getBoundingClientRect()
                    setMenu(null)
                    setMore(more?.n === w.n ? null : { n: w.n, x: r.left, y: r.bottom + 10 })
                  }}
                >
                  +{hidden.length}
                </button>
              )}
            </div>
          )
        })}
        {folded.length > 0 && (
          <button
            className={`ws-overflow mono${foldedNeed ? ' needs' : ''}`}
            aria-label={t('More workspaces')}
            title={t('More workspaces')}
            onClick={(e) => {
              const r = e.currentTarget.getBoundingClientRect()
              setMenu(null)
              setMore(null)
              setOverflow(overflow ? null : { x: Math.min(r.left, innerWidth - 240), y: r.bottom + 10 })
            }}
          >
            …
          </button>
        )}
      </div>

      {numMenu && (
        <div className="menu glass ws-num-menu" style={{ left: numMenu.x, top: numMenu.y }} role="menu" aria-label={t('Workspace {n}', { n: numMenu.n })}>
          <button role="menuitem" onClick={() => (setNumMenu(null), void bridge.showProject(numMenu.n))}>
            {t('Open project')}
            {numMenu.n === active && <kbd className="key">{hint('project-view')}</kbd>}
          </button>
          <button role="menuitem" onClick={() => (setNumMenu(null), void bridge.showManage('workspaces', numMenu.n))}>
            {t('Settings…')}
          </button>
        </div>
      )}

      {overflow && folded.length > 0 && (
        <div className="menu glass" style={{ left: overflow.x, top: overflow.y }} role="menu" aria-label={t('More workspaces')}>
          {groups
            .filter((w) => folded.includes(w.n))
            .map((w) => (
              <button key={w.n} onClick={() => void show(w)}>
                <span className="mono">{w.n}</span> · {names.get(w.n) ?? (w.mates.map((c) => label(c)).join(', ') || nameOf(w.n))}
              </button>
            ))}
        </div>
      )}

      {opened && (
        <div className="ws-pop glass" style={{ left: more.x, top: more.y }} role="group" aria-label={t('More in workspace {n}', { n: opened.n })}>
          {opened.mates.slice(shownOf(opened.n)).map((c) => icon(c, opened.n))}
        </div>
      )}

      {hover && !menu && (
        <div className="dock-label glass" style={{ left: hover.x, top: hover.y }}>
          {(() => {
            const c = state.mates.find((x) => x.id === hover.c.id) ?? hover.c
            return (
              <>
                <div>
                  <span className="mono">#{c.number}</span> {c.name ?? t('unnamed')} · {statusLabel(c.status)}{c.global ? ` · ${t('global')}` : ''}{leadIn(hover.n) === c.id ? ` · ${t('lead')}` : ''}{c.asleep ? ` · ${t('asleep')}` : ''} · {ago(c.status_since)}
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
        <div className="menu glass" style={{ left: menu.x, top: menu.y }} role="menu">
          {menu.confirm ? (
            <>
              <div className="menu-note">
                {tx('Archive {name}? It saves its memory and leaves the roster. Its sessions are kept.', { name: <b>{label(menu.c)}</b> })}
              </div>
              <button className="danger" autoFocus onClick={() => act('archive-now', menu.c)}>
                {t('Archive mate')}
              </button>
              <button onClick={() => setMenu(null)}>{t('Cancel')}</button>
            </>
          ) : menu.invite ? (
            <>
              <div className="menu-head">{t('Invite {name} to', { name: label(menu.c) })}</div>
              {groups
                .filter((w) => canInvite(menu.c, w.n))
                .map((w) => (
                  <button key={w.n} onClick={() => act(`invite:${w.n}`, menu.c)}>
                    <span className="mono">{w.n}</span> · {projectName(w.n, names)}
                  </button>
                ))}
              <button onClick={() => setMenu(null)}>{t('Cancel')}</button>
            </>
          ) : (
            <>
              <button onClick={() => act('rename', menu.c)}>{t('Rename…')}</button>
              <button onClick={() => act('role', menu.c)} title={t('A line on what it covers, under its name')}>
                {t('Set role…')}
              </button>
              <button onClick={() => act('minimize', menu.c)}>{t('Minimize')}</button>
              <hr />
              {!menu.c.global ? (
                <button onClick={() => act('global', menu.c)} title={t('A global mate can be invited into any project, with one memory and one journal')}>
                  {t('Make global')}
                </button>
              ) : (
                groups.some((w) => canInvite(menu.c, w.n)) && <button onClick={() => act('invite', menu.c)}>{t('Invite to project…')}</button>
              )}
              {groups
                .filter((w) => guestIn(menu.c, w.n))
                .map((w) => (
                  <button key={w.n} onClick={() => act(`remove:${w.n}`, menu.c)}>
                    {t('Remove from {project}', { project: projectName(w.n, names) })}
                  </button>
                ))}
              {leadIn(menu.n) !== menu.c.id && (
                <button onClick={() => act(`lead:${menu.n}`, menu.c)} title={t('It runs the weekly memory pass')}>
                  {t("Make {project}'s lead", { project: projectName(menu.n, names) })}
                </button>
              )}
              <button onClick={() => act('memory', menu.c)} title={t('Its own memory folder, in Finder')}>
                {t('Open memory')}
              </button>
              <button onClick={() => act('journal', menu.c)} title={t('One line per session it wrapped up')}>
                {t('Open journal')}
              </button>
              <hr />
              <div className="menu-head">{t('Move to workspace')}</div>
              {groups
                .filter((w) => w.n !== (menu.c.workspace ?? 1))
                .map((w) => (
                  <button key={w.n} onClick={() => act(`move:${w.n}`, menu.c)}>
                    <span className="mono">{w.n}</span> · {names.get(w.n) ?? (w.mates.map((c) => label(c)).join(', ') || t('empty'))}
                  </button>
                ))}
              <button onClick={() => act('move:new', menu.c)}>{t('New workspace')}</button>
              <hr />
              <button onClick={() => act('archive', menu.c)}>{t('Archive mate…')}</button>
            </>
          )}
          {menu.error && <div className="menu-note error">{menu.error}</div>}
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

/**
 * A global mate's mark, at the icon's foot: a globe. In a project it was
 * invited into, the globe sits on a dashed rim, a guest's.
 */
function GlobalMark({ guest }: { guest: boolean }) {
  return (
    <span className={`global-badge${guest ? ' guest' : ''}`} title={guest ? t('Global, invited here') : t('Global')} aria-hidden>
      <svg viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.1">
        <circle cx="6" cy="6" r="4.6" />
        <ellipse cx="6" cy="6" rx="2" ry="4.6" />
        <path d="M1.6 6h8.8" />
      </svg>
    </span>
  )
}

/** The project's lead's mark: a crown on top of its icon (docs/PROJECTS-PHASE-4.md, 4.1). */
export function LeadMark() {
  return (
    <span className="lead-badge" title={t('Lead')} aria-hidden>
      <svg viewBox="0 0 12 12" fill="currentColor">
        <path d="M1.5 4 3.8 6.2 6 2.5l2.2 3.7L10.5 4l-.9 5H2.4z" />
      </svg>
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
