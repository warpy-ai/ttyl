// The workspace tabs in the window's title bar (docs/DESIGN.md,
// "Workspaces"). A tab is the workspace's number, a stack of its first
// three mates' tiles with "+N" for the rest, and its name; its outline
// shows its most urgent mate (lib/urgency.ts), and hovering it opens its
// card (TabCard.tsx). Clicking a tab shows its mates' boxes and tucks the
// rest away; dragging it, or "Move left"/"Move right" in its menu, reorders
// the row, and ttyld keeps the order (`pos`). There's no cap on workspaces:
// those that don't fit fold into "…".

import { renameMate } from '../lib/names.ts'
import { attentionOf } from '../lib/inbox.ts'
import { statusLabel } from '../lib/status.ts'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Bridge } from '../lib/bridge.ts'
import { hostTag, moveMate, moveTargets, multiHost, useHosts } from '../lib/hosts.ts'
import { Glyph } from '../lib/glyphs.tsx'
import type { Target } from '../lib/routing.ts'
import { label, useWorkspaceList, type DaemonState } from '../lib/store.ts'
import { useBacklogCounts } from '../lib/backlog.ts'
import { useRoutines } from '../lib/routines.ts'
import { canInvite, guestIn, projectName, rosterCalls, shownLead } from '../lib/roster.ts'
import { projectRoster } from '../lib/project.ts'
import { hint, modDown } from '../lib/keys.ts'
import { useModHold } from '../lib/shortcuts.ts'
import type { MateView, WorkspaceOrder, WorkspaceUpdate, WorkspaceView } from '../lib/types.ts'
import { mostUrgent, needsYou } from '../lib/urgency.ts'
import { Tile } from '../components/Tile.tsx'
import { TabCard } from './TabCard.tsx'
import { t, tx } from '../lib/i18n/index.ts'

/** Tiles a tab's stack shows; the rest count as "+N". */
export const STACK = 3

/** The gap between tabs, in px. The row takes it from here, so the fold math and the layout can't drift. */
export const GAP = 4
/** The "…" button's width with its gap, in px (styles.css, .ws-overflow). */
export const OVERFLOW = 26 + GAP
/** Room kept free so a hovered tab can spread its stack apart. */
export const SPREAD = 20

/**
 * A tab's width at rest, in px (styles.css, .tab): its number, its stack
 * (18 px tiles overlapping by 7) with "+N" or, with no mates, its backlog
 * count, and its name, which truncates past 150 px. Only the current tab
 * shows its stack; the others are their name.
 */
export function tabWidth(n: number, mates: number, name: string, backlog = 0, current = true): number {
  if (!current) return 24 + Math.min(150, Math.ceil(name.length * 7.5))
  const shown = Math.min(mates, STACK)
  const hidden = mates - shown
  const parts = [
    String(n).length * 7,
    shown ? 18 + (shown - 1) * 11 + (hidden ? 10 + (String(hidden).length + 1) * 6 : 0) : backlog ? 16 + String(backlog).length * 6.5 : 0,
    Math.min(150, Math.ceil(name.length * 7.5)),
  ].filter((w) => w > 0)
  return 18 + parts.reduce((a, b) => a + b, 0) + 7 * (parts.length - 1)
}

/**
 * Which tabs the row shows in `room` px. When they don't all fit, the
 * current one stays, then those whose mates need you, then those with
 * mates, then the rest, in row order within each; the others fold into
 * "…". Shown ones keep row order.
 */
export function foldTabs(tabs: { n: number; width: number; mates: number; needs: boolean }[], active: number, room: number): { shown: number[]; folded: number[] } {
  const total = (ts: typeof tabs) => ts.reduce((s, x) => s + x.width, 0) + GAP * Math.max(0, ts.length - 1)
  if (total(tabs) <= room) return { shown: tabs.map((x) => x.n), folded: [] }
  const rank = (x: (typeof tabs)[number]) => (x.n === active ? 0 : x.needs ? 1 : x.mates ? 2 : 3)
  const kept: typeof tabs = []
  const at = new Map(tabs.map((x, i) => [x.n, i]))
  for (const x of [...tabs].sort((a, b) => rank(a) - rank(b) || at.get(a.n)! - at.get(b.n)!)) {
    // Strictly in that order: a narrower one later never jumps the queue.
    if (kept.length && total([...kept, x]) + OVERFLOW > room) break
    kept.push(x)
  }
  const keep = new Set(kept.map((x) => x.n))
  return { shown: tabs.filter((x) => keep.has(x.n)).map((x) => x.n), folded: tabs.filter((x) => !keep.has(x.n)).map((x) => x.n) }
}

interface Props {
  bridge: Bridge
  state: DaemonState
  target: Target[]
  setTarget(t: Target[]): void
  /** The workspace new mates join: the one last picked or targeted. */
  active: number
  setActive(n: number): void
  /** Room to leave free at the right of the row, in px. */
  reserve?: number
}

export interface Workspace {
  n: number
  mates: MateView[]
}

/**
 * The workspaces in tab order, each with its roster (lib/roster.ts): an
 * invited global mate shows in every workspace it is in. `created` adds
 * the workspaces that exist with nobody in them yet; `pos` is each one's
 * place (`WorkspaceView.pos`).
 */
export function workspacesOf(rosters: ReadonlyMap<number, MateView[]>, created: Iterable<number> = [], pos: (n: number) => number | null | undefined = () => null): Workspace[] {
  return tabOrder([...new Set([...rosters.keys(), ...created])], pos).map((n) => ({ n, mates: rosters.get(n) ?? [] }))
}

/** Workspace numbers in tab order: placed ones by place, then the rest by number, as ttyld lists them. */
export function tabOrder(ns: number[], pos: (n: number) => number | null | undefined): number[] {
  const key = (n: number) => pos(n) ?? Infinity
  return [...ns].sort((a, b) => key(a) - key(b) || a - b)
}

/** `order` with `n` moved to sit just before `before`, or last when that's null. */
export function moveTab(order: number[], n: number, before: number | null): number[] {
  const rest = order.filter((x) => x !== n)
  const i = before == null ? -1 : rest.indexOf(before)
  return i < 0 ? [...rest, n] : [...rest.slice(0, i), n, ...rest.slice(i)]
}

/** Row `order` with `n` moved one shown tab left (-1) or right (1), or null
 * at the end. Right lands just after the next shown tab, ahead of whatever
 * follows it in "…". */
export function nudgeTab(order: number[], shown: number[], n: number, by: -1 | 1): number[] | null {
  const vis = order.filter((x) => shown.includes(x))
  const j = vis.indexOf(n) + by
  if (j < 0 || j >= vis.length) return null
  const rest = order.filter((x) => x !== n)
  return moveTab(order, n, by < 0 ? vis[j]! : (rest[rest.indexOf(vis[j]!) + 1] ?? null))
}

export function Workspaces({ bridge, state, target, setTarget, active, setActive, reserve = 16 }: Props) {
  // The tab under the pointer, for its card: where the card drops, under it.
  const [hover, setHover] = useState<{ n: number; x: number; y: number } | null>(null)
  // A mate's menu, from its tile in workspace `n`: Archive asks in place,
  // Invite lists the projects it can join, and a refusal from ttyld shows
  // at its foot.
  const [menu, setMenu] = useState<{ c: MateView; n: number; x: number; y: number; confirm?: boolean; invite?: boolean; moveHost?: boolean; moving?: boolean; error?: string } | null>(null)
  // The workspaces folded into "…", listed under it.
  const [overflow, setOverflow] = useState<{ x: number; y: number } | null>(null)
  const [renaming, setRenaming] = useState<string | null>(null)
  // A workspace number's menu: its project view and its settings.
  const [numMenu, setNumMenu] = useState<{ n: number; x: number; y: number } | null>(null)
  const list = useWorkspaceList(bridge)
  const routines = useRoutines(bridge)
  const hosts = useHosts(bridge)
  // A new order while a tab is dragged, and after the drop until ttyld's
  // own order catches up.
  const [order, setOrder] = useState<number[] | null>(null)
  const sent = useRef<number[] | null>(null)
  const placed = workspacesOf(state.rosters, list.keys(), (n) => list.get(n)?.pos)
  useEffect(() => {
    // Compared on the workspaces both sides know, so one created or removed
    // while the PUT is in flight doesn't leave the local order stuck.
    const s = sent.current
    if (!s) return
    const now = placed.map((w) => w.n)
    if (s.filter((n) => now.includes(n)).join() === now.filter((n) => s.includes(n)).join()) (sent.current = null), setOrder(null)
  })
  const ordered = order ? [...placed].sort((a, b) => (order.indexOf(a.n) + 1 || Infinity) - (order.indexOf(b.n) + 1 || Infinity)) : placed
  // Each project's mates in Mod-key order: the lead, its own mates, its guests (lib/project.ts).
  const groups = ordered.map((w) => ({ ...w, mates: projectRoster(w.n, list.get(w.n)?.lead, state.mates, list.get(w.n)?.retired_lead).map((r) => r.mate) }))
  // Holding Mod opens the current tab's card, which shows each mate's key.
  const held = useModHold()
  const keys = new Map(projectRoster(active, list.get(active)?.lead, state.mates, list.get(active)?.retired_lead).map((r) => [r.mate.id, r.key]))
  const names = new Map([...list.values()].filter((w) => w.name).map((w) => [w.n, w.name!]))
  // An empty workspace's tab shows its backlog count, and every card its own.
  const backlog = useBacklogCounts(bridge, [...groups.filter((w) => !w.mates.length).map((w) => w.n), ...(hover ? [hover.n] : []), ...(held ? [active] : [])])
  const calls = rosterCalls(bridge, names)
  /** Workspace `n`'s lead's id (lib/roster.ts). */
  const leadIn = (n: number) => shownLead(n, list.get(n)?.lead, state.mates, list.get(n)?.retired_lead)?.id
  // The current workspace's highlight slides to it (docs/DESIGN.md).
  const row = useRef<HTMLDivElement>(null)
  const [glow, setGlow] = useState<{ x: number; y: number; w: number; h: number } | null>(null)
  const measureGlow = () => {
    const el = row.current?.querySelector<HTMLElement>(`.tab[data-ws="${active}"]`)
    const next = el ? { x: el.offsetLeft, y: el.offsetTop, w: el.offsetWidth, h: el.offsetHeight } : null
    setGlow((g) => (JSON.stringify(next) === JSON.stringify(g) ? g : next))
  }
  useLayoutEffect(measureGlow)
  // A hovered tab spreads its stack apart: follow it as it does.
  useEffect(() => {
    const r = row.current
    if (!r || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => measureGlow())
    ro.observe(r)
    r.querySelectorAll('.tab').forEach((el) => ro.observe(el))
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
    if (!menu && !overflow) return
    const close = () => (setMenu(null), setOverflow(null))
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
  }, [menu, overflow])

  const targeted = (id: string) =>
    target.some((t) => t.kind === 'all' || (t.kind === 'mate' && t.id === id) || (t.kind === 'workspace' && t.ids.includes(id)))

  /** A click on mate `c`'s tile in workspace `n`'s tab. */
  function click(c: MateView, n: number, e: React.MouseEvent) {
    setMenu(null)
    setActive(n)
    if (modDown(e)) {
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
    if (what === 'move-host') return setMenu((m) => (m ? { ...m, moveHost: true, error: undefined } : m))
    if (what.startsWith('move-host:')) {
      const hostId = what.slice('move-host:'.length)
      setMenu((m) => (m ? { ...m, moving: true, error: undefined } : m))
      try {
        const moved = await moveMate(bridge, c.id, hostId)
        setMenu(null)
        setTarget([{ kind: 'mate', id: moved.id }])
        bridge.openBox(moved.id, { focus: true })
      } catch (e) {
        setMenu((m) => (m ? { ...m, moving: false, error: e instanceof Error ? e.message : String(e) } : m))
      }
      return
    }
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
    if (what === 'role') void bridge.askRole(c.id)
    if (what === 'minimize') bridge.hideBox(c.id)
    if (what === 'schedule' && c.name) void bridge.showManage('workspaces', c.workspace ?? 1, { mate: c.name })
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

  /** Saves the row's order with ttyld; a refusal puts it back. */
  function saveOrder(next: number[]) {
    sent.current = next
    setOrder(next)
    bridge.api<WorkspaceView[]>('PUT', '/v1/workspaces/order', { order: next } satisfies WorkspaceOrder).catch(() => ((sent.current = null), setOrder(null)))
  }

  /** Moves workspace `n` one shown tab left (-1) or right (1). */
  function nudge(n: number, by: -1 | 1) {
    const next = nudgeTab(groups.map((w) => w.n), shownNow.current, n, by)
    if (next) saveOrder(next)
  }

  // Drag a tab along the row to reorder it: the row follows the pointer,
  // and the drop saves it.
  const tabDrag = useRef<{ n: number; x: number; y: number; moved: boolean; order: number[] } | null>(null)
  const tabDragged = useRef(false)
  const [lifted, setLifted] = useState<number | null>(null)
  const shownNow = useRef<number[]>([])

  /** Shows a workspace with the boxes it had open, and tucks the others' away. */
  async function show(w: Workspace) {
    setMenu(null)
    setOverflow(null)
    await bridge.showWorkspace(w.n, w.mates.map((c) => c.id))
  }

  // Drag a mate's tile onto the input bar to give your next message its
  // box as context (docs/DESIGN.md, "Drafts, notes and context").
  const drag = useRef<{ id: string; x: number; y: number; moved: boolean } | null>(null)
  const dragged = useRef(false)
  const [ghost, setGhost] = useState<{ c: MateView; x: number; y: number } | null>(null)

  /** Mate `c`'s tile in workspace `n`'s tab. */
  const tile = (c: MateView, n: number) => {
    const leads = leadIn(n) === c.id
    return (
      <button
        key={c.id}
        // Settled (idle, last reply seen) fades.
        className={`tile-btn${targeted(c.id) ? ' targeted' : ''}${attentionOf(c, Date.now()) === 'settled' ? ' settled' : ''}`}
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
          if (!d.moved) setHover(null)
          d.moved = true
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
          // Under the tile (the row is in the title bar), kept on screen at the right edge.
          const r = e.currentTarget.getBoundingClientRect()
          setHover(null)
          setMenu({ c, n, x: Math.min(e.clientX, innerWidth - 240), y: r.bottom + 6 })
        }}
      >
        <Tile mate={c} n={n} num shimmer={1.5} host={hostTag(hosts, c)} />
      </button>
    )
  }

  if (!groups.length) return null
  // A tab reads its workspace's name, else its folder, else its number.
  const nameOf = (n: number) => names.get(n) ?? list.get(n)?.dir?.split('/').filter(Boolean).pop() ?? t('Workspace {n}', { n })
  const { shown, folded } = foldTabs(
    groups.map((w) => ({ n: w.n, width: tabWidth(w.n, w.mates.length, nameOf(w.n), backlog.get(w.n), w.n === active), mates: w.mates.length, needs: needsYou(w.mates) })),
    active,
    room - SPREAD,
  )
  shownNow.current = shown
  const foldedNeed = groups.some((w) => folded.includes(w.n) && needsYou(w.mates))
  /** A workspace's backlog count, as a tray and the number, where it has no mates. */
  const tray = (n: number) =>
    !!backlog.get(n) && (
      <span className="tray mono" title={t('{n} in the backlog', { n: backlog.get(n)! })}>
        <svg viewBox="0 0 14 14" aria-hidden>
          <path d="M1.5 8.5 3 3h8l1.5 5.5v3a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1z" />
          <path d="M1.5 8.5h3.2l.8 1.5h3l.8-1.5h3.2" />
        </svg>
        {backlog.get(n)}
      </span>
    )
  // The card shows under the hovered tab, or the current one while Mod is held;
  // never over a menu, the "…" list or a dragged tile.
  const card = menu || numMenu || overflow || ghost || lifted != null ? null : held && glow ? { n: active, x: glow.x, y: glow.y + glow.h + 8 } : hover
  const carded = card && groups.find((w) => w.n === card.n)
  return (
    <div className="ws-strip" ref={strip} onMouseLeave={() => setHover(null)}>
      <div className="ws-row" ref={row} role="toolbar" aria-label={t('Workspaces')} style={{ maxWidth: room, gap: GAP }}>
        {glow && <span className="ws-glow" aria-hidden style={{ transform: `translate(${glow.x}px, ${glow.y}px)`, width: glow.w, height: glow.h }} />}
        {groups
          .filter((w) => shown.includes(w.n))
          .map((w) => {
            const urgent = mostUrgent(w.mates)
            const hidden = w.mates.slice(STACK)
            return (
              <div
                key={w.n}
                data-ws={w.n}
                className={`tab${w.n === active ? ' on' : ''}${w.mates.length ? '' : ' empty'}${urgent === 'error' ? ' error' : ''}${lifted === w.n ? ' lifted' : ''}`}
                aria-label={t('Workspace {n}', { n: w.n })}
                aria-current={w.n === active || undefined}
                // A tile's own click opens its mate; anywhere else shows the workspace.
                onClick={(e) => {
                  // The click that ends a drag isn't a click.
                  if (tabDragged.current) return
                  if (!(e.target as Element).closest('.tile-btn')) void show(w)
                }}
                onPointerDown={(e) => {
                  // A tile drags its mate (as context); the rest of the tab drags the tab.
                  if (e.button !== 0 || (e.target as Element).closest('.tile-btn')) return
                  tabDrag.current = { n: w.n, x: e.clientX, y: e.clientY, moved: false, order: groups.map((g) => g.n) }
                  e.currentTarget.setPointerCapture(e.pointerId)
                }}
                onPointerMove={(e) => {
                  const d = tabDrag.current
                  if (!d || d.n !== w.n) return
                  if (!d.moved && Math.hypot(e.clientX - d.x, e.clientY - d.y) < 6) return
                  if (!d.moved) (d.moved = true), setHover(null), setLifted(w.n)
                  // It goes before the first other shown tab whose middle is right of the pointer.
                  const others = [...(row.current?.querySelectorAll<HTMLElement>('.tab') ?? [])].filter((el) => Number(el.dataset.ws) !== w.n)
                  const next = others.find((el) => {
                    const r = el.getBoundingClientRect()
                    return e.clientX < r.left + r.width / 2
                  })
                  // Past the last shown tab it goes right after it, ahead of whatever follows in "…".
                  const rest = d.order.filter((x) => x !== w.n)
                  const last = rest.reduce((at, x, i) => (shownNow.current.includes(x) ? i : at), -1)
                  const before = next ? Number(next.dataset.ws) : (rest[last + 1] ?? null)
                  const moved = moveTab(d.order, w.n, before)
                  if (moved.join() !== d.order.join()) (d.order = moved), setOrder(moved)
                }}
                onPointerUp={() => {
                  const d = tabDrag.current
                  tabDrag.current = null
                  if (!d?.moved) return
                  // Swallows the click this release fires, and only that one: released
                  // off the tab there's no click, and the flag mustn't eat the next.
                  tabDragged.current = true
                  setTimeout(() => (tabDragged.current = false))
                  setLifted(null)
                  if (d.order.join() === placed.map((g) => g.n).join()) setOrder(null)
                  else saveOrder(d.order)
                }}
                onPointerCancel={() => {
                  tabDrag.current = null
                  setLifted(null)
                  setOrder(null)
                }}
                onContextMenu={(e) => {
                  if ((e.target as Element).closest('.tile-btn')) return
                  e.preventDefault()
                  setMenu(null)
                  setHover(null)
                  setNumMenu({ n: w.n, x: e.clientX, y: e.clientY + 6 })
                }}
                onMouseEnter={(e) => setHover({ n: w.n, x: e.currentTarget.offsetLeft, y: e.currentTarget.offsetTop + e.currentTarget.offsetHeight + 8 })}
              >
                {w.mates.length > 0 && (
                  <span className="stack">
                    {w.mates.slice(0, STACK).map((c) => tile(c, w.n))}
                    {hidden.length > 0 && (
                      // Amber when a mate behind it needs you.
                      <span className={`stack-more mono${needsYou(hidden) ? ' needs' : ''}`} title={hidden.map((c) => label(c)).join(', ')}>
                        +{hidden.length}
                      </span>
                    )}
                  </span>
                )}
                {w.mates.length === 0 && tray(w.n)}
                <button className="tab-name" title={t("{name}: click to show its mates' boxes, right-click to open the project or its settings", { name: names.get(w.n) ?? t('Workspace {n}', { n: w.n }) })}>
                  {nameOf(w.n)}
                </button>
              </div>
            )
          })}
        {folded.length > 0 && (
          <button
            className={`ws-overflow${foldedNeed ? ' needs' : ''}`}
            aria-label={t('More workspaces')}
            title={t('More workspaces')}
            onMouseEnter={() => setHover(null)}
            onClick={(e) => {
              const r = e.currentTarget.getBoundingClientRect()
              setMenu(null)
              setOverflow(overflow ? null : { x: Math.min(r.left, innerWidth - 290), y: r.bottom + 8 })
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
          <button role="menuitem" onClick={() => (setNumMenu(null), void bridge.showManage('workspaces', numMenu.n, {}))}>
            {t('New routine…')}
          </button>
          <button role="menuitem" onClick={() => (setNumMenu(null), void bridge.showManage('workspaces', numMenu.n))}>
            {t('Settings…')}
          </button>
          {shown.length > 1 && (
            <>
              <hr />
              <button role="menuitem" disabled={shown[0] === numMenu.n} onClick={() => (setNumMenu(null), nudge(numMenu.n, -1))}>
                {t('Move left')}
              </button>
              <button role="menuitem" disabled={shown[shown.length - 1] === numMenu.n} onClick={() => (setNumMenu(null), nudge(numMenu.n, 1))}>
                {t('Move right')}
              </button>
            </>
          )}
        </div>
      )}

      {overflow && folded.length > 0 && (
        <div className="menu glass ws-folded" style={{ left: overflow.x, top: overflow.y }} role="menu" aria-label={t('More workspaces')}>
          {groups
            .filter((w) => folded.includes(w.n))
            .map((w) => (
              <button key={w.n} role="menuitem" onClick={() => void show(w)}>
                {w.mates.length > 0 && (
                  <span className="stack">
                    {w.mates.slice(0, STACK).map((c) => (
                      <Tile key={c.id} mate={c} n={w.n} host={hostTag(hosts, c)} />
                    ))}
                  </span>
                )}
                {w.mates.length === 0 && tray(w.n)}
                <span className="name">{nameOf(w.n)}</span>
                {needsYou(w.mates) && <kbd className="needs">{t('needs you')}</kbd>}
              </button>
            ))}
          <div className="foot">{t('{key} finds any workspace by number or name', { key: hint('palette')! })}</div>
        </div>
      )}

      {carded && card && (
        <TabCard
          n={carded.n}
          name={nameOf(carded.n)}
          mates={carded.mates}
          lead={leadIn(carded.n)}
          keys={carded.n === active ? keys : new Map()}
          backlog={backlog.get(carded.n) ?? 0}
          names={names}
          routines={routines ?? []}
          style={{ left: Math.max(0, Math.min(card.x, room - 340)), top: card.y }}
        />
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
          ) : menu.moveHost ? (
            <>
              <div className="menu-head">{t('Move {name} to host', { name: label(menu.c) })}</div>
              {moveTargets(hosts, menu.c).map((h) => (
                <button
                  key={h.id || 'local'}
                  className="menu-host-row"
                  disabled={!h.online || menu.moving}
                  onClick={() => void act(`move-host:${h.id}`, menu.c)}
                >
                  <span className={`host-dot${h.online ? ' on' : ''}`} aria-hidden />
                  <span>{h.name}</span>
                  {!h.online && <span className="dim">{t('offline')}</span>}
                </button>
              ))}
              <button disabled={menu.moving} onClick={() => setMenu(null)}>
                {t('Cancel')}
              </button>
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
              <button
                onClick={() => act('schedule', menu.c)}
                disabled={!menu.c.name}
                title={menu.c.name ? t('A prompt it gets on a schedule or on GitHub events') : t('Name it first: routines find their mate by name')}
              >
                {t('New routine…')}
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
              {multiHost(hosts) && !menu.c.parent && (
                <>
                  <hr />
                  <button disabled={menu.c.status === 'unreachable'} onClick={() => act('move-host', menu.c)}>
                    {t('Move to host…')}
                  </button>
                </>
              )}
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
