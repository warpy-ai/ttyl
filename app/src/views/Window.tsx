// The one ttyl window (docs/DESIGN.md, "The one window"): the desktop
// app, inside a window. The workspaces row sits in the title bar like
// tabs, the mates' boxes tile below it exactly as they tile on the
// desktop (drag a header to swap, drag a gap to resize, Mod+Shift+E expand, Mod+Shift+F
// focus, Mod+M / Mod+W put away, Alt+Mod+A arrange, Alt+Mod+M minimize all, Mod+` cycle),
// and each box runs to the bottom edge, ending with its own line to its
// mate; Mod+K floats the workspace's bar up (#683). Each box is a session with
// terminal tabs. Mod+B shows the Inbox as a column on the left (closed at
// first). Setup opens as a sheet over the sessions; Settings has its own
// window (views/SettingsWindow.tsx), a sheet here only in the browser demo.

import { toggleChatWith } from '../lib/chatWith.ts'
import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react'
import type { Bridge, Shell } from '../lib/bridge.ts'
import type { Attention, MateView } from '../lib/types.ts'
import { createStage, type Sheet, type StageState } from '../lib/stage.ts'
import { label, useDaemon, useTarget, useWorkspaceList, type DaemonState } from '../lib/store.ts'
import { keyOf, projectRoster } from '../lib/project.ts'
import { GROUPS, groupMates, rowLine } from '../lib/inbox.ts'
import { isOpen, loadGroupOpen, saveGroupOpen, type GroupOpen } from '../lib/groupOpen.ts'
import { askSummary } from '../lib/panel-status.ts'
import { MIN_W, PANEL_W, SPACING, Tiling, type Edge, type Rect } from '../lib/tiling.ts'
import { clampWidth, clearWidth, loadWidth, saveWidth, splitStep } from '../lib/split.ts'
import { setAppearance, useAppearance } from '../lib/appearance.ts'
import type { Appearance } from '../lib/theme.ts'
import { useWindowShortcuts } from '../lib/shortcuts.ts'
import { MENU_KEY_EVENT, keyboardIn, runMenuAction } from '../lib/menuKey.ts'
import { t, tn } from '../lib/i18n/index.ts'
import { Bar } from './Bar.tsx'
import { Call } from './Call.tsx'
import { Huddle, useHuddle } from './Huddle.tsx'
import { Manage } from './Manage.tsx'
import { Onboarding } from './Onboarding.tsx'
import { keyLabel, matches, platform, terminalKeeps } from '../lib/keys.ts'
import { strayChar, TYPE_EVENT, type TypeDetail } from '../lib/typing.ts'
import { ImportSheet } from './Import.tsx'
import { ProjectSheet } from './Project.tsx'
import { SessionPane } from './SessionPane.tsx'
import { BrowserPanel } from './BrowserPanel.tsx'
import { browserTile, browserTileOf } from '../lib/browser.ts'
import { ProjectHome } from './ProjectHome.tsx'
import { Workspaces } from './Workspaces.tsx'
import { Tile } from '../components/Tile.tsx'
import { RouterPanel } from '../components/RouterChat.tsx'
import { MAIN_MIN, PANEL_MIN, usePanel } from '../lib/panel.ts'
import { useStudioOpens } from '../lib/studio.ts'
import { captainScope } from '../lib/scope.ts'
import { CrewRail, RAIL_W } from '../components/CrewRail.tsx'
import { hostTag, offlineLine, useHosts, type Hosts } from '../lib/hosts.ts'
import { moveLocalRatings } from '../lib/ratings.ts'
import { useUpdateBanner } from '../lib/updates.ts'

/** The title bar's height (styles.css, .window-title; src-tauri windows.rs centres the traffic lights in it). */
const TITLE_H = 48
/** The input bar's distance from the bottom (styles.css, .window-bar). */
const BAR_BOTTOM = 16
/** The input bar's width (styles.css, --bar-w). Focus mode's box uses the same width. */
const BAR_W = 720
/**
 * The input bar at rest (styles.css, .window-bar): the 56px pill and the
 * 34px rail under it. The boxes end above this and never move for the bar:
 * more lines, attachments or a strip float over them.
 */
const BAR_REST = 90
const MARGIN = 8
/** The Inbox column's width (Mod+B). */
const INBOX_W = 260
/** The router panel's width (brief #644 R1), less on a narrow window. */
const ROUTER_W = 452
/** How much wider the router gets with its side panel open (#767). */
const ROUTER_SIDE_W = 380
/** The narrowest the Captain's chat column gets when the owner drags it in. */
export const CAPTAIN_MIN = 300
/** The width the owner dragged the Captain's inner edge to, kept across launches. */
const CAPTAIN_KEY = 'ttyl.captain-width'

/**
 * The Captain's chat column: the width the owner dragged it to, kept inside
 * its own minimum and the MIN_W a box needs beside it (`saved` is 0 where the
 * owner has never dragged it, which takes the brief's 452px, less on a narrow
 * window). Its side panel is added on top of this by `routerWidth`.
 */
export function captainBase(view: { w: number }, x: number, saved: number, gap: number, margin: number): number {
  const fallback = Math.round(Math.min(ROUTER_W, Math.max(CAPTAIN_MIN, view.w * 0.4)))
  return clampWidth(saved || fallback, view.w - x - gap - margin, CAPTAIN_MIN, MIN_W)
}

/**
 * The router's width. An open side panel makes it wider, by enough for both to
 * show, where the boxes keep MIN_W beside it (#767); where they can't, the
 * panel lies over the chat instead, as in a mate's box.
 */
export function routerWidth(view: { w: number }, x: number, base: number, side: boolean, gap: number, margin: number): { w: number; side: boolean; fits: boolean } {
  const extra = Math.max(ROUTER_SIDE_W, MAIN_MIN + PANEL_MIN - base)
  const room = view.w - x - base - extra - gap - margin >= MIN_W
  return room && side ? { w: base + extra, side: true, fits: true } : { w: base, side: false, fits: room }
}

/**
 * Where the boxes tile: right of the inbox and router columns (`left`),
 * under the title bar, down to the window's bottom edge less the style's
 * margin. No input bar takes room along the bottom (#683): the Mod+K bar
 * floats over the boxes when it is up.
 */
export function boxArea(view: { w: number; h: number }, left: number, style: Appearance['style']): Rect {
  const { gap, margin } = SPACING[style]
  const top = TITLE_H + (style === 'seamless' ? gap : 0)
  return { x: left, y: top, w: Math.max(MIN_W, view.w - left - margin), h: Math.max(200, view.h - top - margin) }
}

/**
 * The router's place beside the boxes (#915): 452px (plus its side panel when the boxes keep
 * their room) while boxes are open; with none open and no call or Crew view it grows into the
 * freed space, as Router only does, and the side panel always fits.
 */
export function routerLayout(view: { w: number }, x: number, o: { base: number; side: boolean; gap: number; margin: number; boxes: number; away: boolean }): { w: number; side: boolean; fits: boolean; alone: boolean } {
  if (o.boxes === 0 && !o.away) return { w: Math.max(300, view.w - x - o.margin), side: o.side, fits: true, alone: true }
  return { ...routerWidth(view, x, o.base, o.side, o.gap, o.margin), alone: false }
}

interface Props {
  shell: Shell
  /** The sheet to open with (the browser demo's `?sheet=`). */
  sheet: Sheet | null
}

export function Window({ shell, sheet }: Props) {
  const state = useDaemon(shell)
  const mates = useRef(state.mates)
  mates.current = [...state.mates, ...state.helpers]
  const stage = useMemo(() => createStage(shell, () => mates.current, sheet), [shell])
  const bridge = stage.bridge
  const [s, setS] = useState<StageState>(stage.get())
  useEffect(() => stage.on(setS), [stage])
  const [target, setTarget] = useTarget(bridge)
  const huddle = useHuddle(bridge, s.workspace, s.standup)
  const hosts = useHosts(shell)
  const update = useUpdateBanner(shell)
  useWindowShortcuts(bridge)

  // Mod+1–9 in the bar picks mate N; show its box here too.
  useEffect(() => {
    const ids = target.flatMap((x) => (x.kind === 'mate' ? [x.id] : []))
    if (ids.length === 1 && !s.open.has(ids[0]!)) void bridge.openBox(ids[0]!, { focus: false })
  }, [target])
  // The demo's `?browser`: the shared browser panel beside the mates.
  const demoBrowser = useRef(shell.demo && new URLSearchParams(location.search).has('browser'))
  useEffect(() => {
    const beside = ['eng', 'review'].flatMap((name) => mates.current.filter((x) => x.name === name))
    if (!demoBrowser.current || beside.length < 2) return
    demoBrowser.current = false
    void bridge.openBox(browserTile(s.workspace), { focus: true }).then(async () => {
      for (const m of beside) await bridge.openBox(m.id, { focus: false })
    })
  }, [state.mates])
  // The shell (menu bar, a notification, ⌥Space) asked to show something.
  useEffect(() => shell.onShow(stage.show), [shell, stage])
  // The settings window asked for something here (views/SettingsWindow.tsx).
  useEffect(
    () =>
      shell.onForward(({ method, args }) => {
        const fn = (bridge as unknown as Record<string, unknown>)[method]
        if (typeof fn === 'function') void fn(...args)
      }),
    [shell, bridge],
  )
  // A sheet takes the keyboard from the input bar under it, unless a field in it already took it.
  const sheetRef = useRef<HTMLDivElement>(null)
  const sheetKind = s.sheet?.kind ?? null
  useEffect(() => {
    if (sheetKind && !sheetRef.current?.contains(document.activeElement)) sheetRef.current?.focus()
  }, [sheetKind])
  // The first run opens on Setup.
  useEffect(() => {
    shell.setupNeeded().then((yes) => yes && void bridge.showOnboarding(), () => {})
  }, [shell, bridge])
  // Ratings older builds kept on this Mac go to ttyld.
  useEffect(() => {
    if (state.connected) void moveLocalRatings(bridge)
  }, [state.connected, bridge])
  // Boxes of mates that closed go away.
  useEffect(() => {
    if (!state.connected) return
    for (const id of s.open.keys()) if (browserTileOf(id) == null && !mates.current.some((m) => m.id === id)) void bridge.hideBox(id)
  }, [state.mates, state.connected])

  // Mod+B: the Inbox column, every workspace's mates by what they need.
  const inbox = s.inboxColumn
  const wsList = useWorkspaceList(bridge)
  // The router panel, leftmost while the workspace has Crew on (#663).
  const crewOn = !!wsList.get(s.workspace)?.crew
  // Chat with › Router only (R2, #668): the router's chat is the only chat,
  // the mates sit in a rail, and a box shows only while you peek into it.
  const routerOnly = crewOn && wsList.get(s.workspace)?.chat_with === 'router'
  // Open wherever Crew is on (#868) until the owner closes it here.
  const routerOn = crewOn && (!s.routerClosed.includes(s.workspace) || routerOnly)
  // Unpinned (#1089), it is a panel among the boxes, under this id; else it has its own column, left of them.
  const captainId = routerOn && !routerOnly && s.routerUnpinned.includes(s.workspace) ? captainScope(s.workspace) : null
  const pinned = routerOn && !captainId
  // Expanded over the boxes (#915); Router only already gives the chat the whole window.
  const routerExpanded = routerOn && !routerOnly && s.routerExpanded.includes(s.workspace)
  // The router's side panel, each workspace's its own (#767): open, it makes the router's place wider.
  const routerSide = usePanel(bridge, captainScope(s.workspace))[0].open
  // The Captain's inner edge, dragged over the boxes (0 until the owner does).
  const [captainW, setCaptainW] = useState(() => loadWidth(CAPTAIN_KEY, 0, CAPTAIN_MIN))
  const [splitting, setSplitting] = useState(false)
  // The stage keeps the peek, so Mod+1–9, the inbox or a notification peeks too, and only it counts as shown.
  const peek = routerOnly ? s.peek : null
  const onlyList = [...wsList.values()].filter((w) => w.crew && w.chat_with === 'router').map((w) => w.n)
  const onlyKey = onlyList.join()
  useEffect(() => bridge.setRouterOnly(onlyList), [bridge, onlyKey])
  const crewList = [...wsList.values()].filter((w) => w.crew).map((w) => w.n)
  const crewKey = crewList.join()
  useEffect(() => bridge.setCrewOn(crewList), [bridge, crewKey])
  useStudioOpens(bridge)
  // The View menu acts on the current box itself (lib/menuKey.ts): the box the bar addresses, else the focused one.
  const currentBox = useRef<string | null>(null)
  // The Captain's panel has the keyboard (components/RouterChat.tsx).
  const [inRouter, setInRouter] = useState(false)
  const routerRef = useRef({ crewOn, routerOn, routerOnly })
  routerRef.current = { crewOn, routerOn, routerOnly }
  // Mod+0: the router panel and its field; again from the panel closes it.
  // Where Crew is off there is no router: the stand-up dialog opens, or closes if it is up.
  // The key acts on this window's current workspace only (#766). The key press and the
  // View › Router menu item (macOS takes the accelerator natively) share this one rule.
  const routerKey = () => {
    const r = routerRef.current
    if (!r.crewOn) void (stage.get().standup ? bridge.hideHuddle() : bridge.showHuddle(true))
    // Router only has no other chat to go back to: Mod+0 only brings the caret back.
    else if (r.routerOn && !r.routerOnly && (document.activeElement as HTMLElement | null)?.closest?.('.router-panel')) bridge.hideRouter()
    else bridge.showRouter()
  }
  const routerKeyRef = useRef(routerKey)
  routerKeyRef.current = routerKey
  useEffect(() => {
    const onMenu = (e: Event) => {
      if (runMenuAction((e as CustomEvent<string>).detail, { bridge, box: currentBox.current, inBox: keyboardIn(currentBox.current), inPanel: !!(document.activeElement as HTMLElement | null)?.closest?.('.sub-panel'), toggleRouter: () => routerKeyRef.current(), inRouter: !!routerRef.current.routerOn && !!(document.activeElement as HTMLElement | null)?.closest?.('.router-panel'), toggleRouterExpand: () => bridge.toggleRouterExpand(), inHome: !!document.querySelector('.project-home'), inLine: !!(document.activeElement as HTMLElement | null)?.matches?.('[data-composer] textarea') })) e.preventDefault()
    }
    window.addEventListener(MENU_KEY_EVENT, onMenu)
    return () => window.removeEventListener(MENU_KEY_EVENT, onMenu)
  }, [bridge])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (terminalKeeps(e) || !matches(e, 'router')) return
      e.preventDefault()
      routerKeyRef.current()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [])
  // Mod+Shift+0: Chat with, the other way for this workspace (R6); Router only turns Crew on.
  const [chatWithError, setChatWithError] = useState<string | null>(null)
  const chatWithKey = () => {
    setChatWithError(null)
    toggleChatWith(bridge, s.workspace, wsList.get(s.workspace)).catch((e: unknown) =>
      setChatWithError(t("Couldn't switch Chat with: {reason}", { reason: e instanceof Error ? e.message : String(e) })),
    )
  }
  const chatWithKeyRef = useRef(chatWithKey)
  chatWithKeyRef.current = chatWithKey
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (terminalKeeps(e) || !matches(e, 'chat-with')) return
      e.preventDefault()
      chatWithKeyRef.current()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [])
  // Esc from a peek goes back to the router's chat, unless something in the box took it or a field has the caret.
  useEffect(() => {
    if (!peek) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || terminalKeeps(e) || s.sheet) return
      if ((e.target as HTMLElement | null)?.closest?.('input, textarea, select, [contenteditable="true"]')) return
      e.preventDefault()
      bridge.hidePeek()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [bridge, peek, s.sheet])
  // Type-to-focus (#684): a printable key with no field focused goes to the
  // focused box's line, with its character. The Mod+K bar, when up, has the caret already.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const st = stage.get()
      const ch = strayChar(e)
      // A key pressed inside the router panel (on a button, say) goes to its line.
      const inRouter = !!(e.target as Element | null)?.closest?.('.router-panel') && !!document.querySelector('[data-composer="router"] textarea')
      const id = inRouter ? 'router' : st.focused
      if (ch === null || st.sheet || !id || document.querySelector('.window-bar .bar-wrap:not(.away)')) return
      if (![...document.querySelectorAll<HTMLElement>('[data-composer]')].some((el) => el.dataset.composer === id && el.querySelector('textarea'))) return
      // After every other listener had the key: a box's 1–9 option or a
      // menu's letter that took it (preventDefault) keeps it.
      setTimeout(() => e.defaultPrevented || window.dispatchEvent(new CustomEvent<TypeDetail>(TYPE_EVENT, { detail: { id, text: ch } })))
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [stage])
  // The clock the inbox's lines and the needs-you count read: a stalled mate
  // comes to need you after a while, inbox open or not.
  const [now, setNow] = useState(Date.now())
  const ticking = inbox || state.mates.some((m) => m.status === 'stalled')
  useEffect(() => {
    if (!ticking) return
    setNow(Date.now())
    const tick = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(tick)
  }, [ticking])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (terminalKeeps(e) || !matches(e, 'inbox-column')) return
      e.preventDefault()
      void bridge.toggleInboxColumn()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [bridge])

  const [view, setView] = useState({ w: innerWidth, h: innerHeight })
  useEffect(() => {
    const onResize = () => setView({ w: innerWidth, h: innerHeight })
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])
  // The bar's live height bounds the menus over it (`--bar-room`), so they
  // never run under the title bar, and the call above it; the boxes keep BAR_REST.
  const barRef = useRef<HTMLDivElement>(null)
  const [barH, setBarH] = useState(BAR_REST)
  useEffect(() => {
    const el = barRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => setBarH(Math.round(el.getBoundingClientRect().height)))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  const appearance = useAppearance()
  const panelStyle = appearance.style
  const needing = groupMates(state.mates, now).needs_you.length
  const { gap, margin } = SPACING[panelStyle]
  const railX = margin + (inbox ? INBOX_W + gap : 0)
  const routerX = railX + (routerOnly ? RAIL_W + gap : 0)
  // Router only: the chat takes all the room the rail leaves.
  const routerBase = routerOnly ? Math.max(CAPTAIN_MIN, view.w - routerX - margin) : captainBase(view, routerX, captainW, gap, margin)
  const away = !!(s.call || s.crew)
  const sized = routerOnly || captainId ? { w: routerBase, side: routerSide, fits: true, alone: !!captainId && s.open.size === 0 && !away } : routerLayout(view, routerX, { base: routerBase, side: routerSide, gap, margin, boxes: s.open.size, away })
  // Alone, or expanded over the boxes: the router is the window, its lines a centred column.
  const routerFill = routerExpanded || (routerOn && sized.alone)
  const routerW = sized.w
  const left = routerOnly ? routerX : routerX + (pinned ? routerW + gap : 0)
  const area = boxArea(view, left, panelStyle)
  // Expanded, the router covers the whole box area, the inbox and rail columns included (as an expanded box does).
  const routerFull = boxArea(view, margin, panelStyle)
  // The Captain's inner edge: a divider in the gap between its panel and the
  // boxes, dragged either way, stepped with the arrow keys, double-clicked
  // back to the brief's width — the mate panel's divider (views/Box.tsx),
  // mirrored, since the Captain sits to the left of what it pushes.
  // It is hidden wherever the width isn't the owner's to set: Captain only and
  // expanded fill the window, and alone the panel already takes the free room.
  const splitShown = pinned && !routerOnly && !routerExpanded && !sized.alone
  // What the panel's side panel adds past the chat column, so a drag on the
  // tile's outer edge still lands on the chat column's width. In a ref as
  // well: widening the chat can leave the side panel no room, and
  // `routerWidth` drops it mid-drag, so the pointer keeps landing on the edge
  // it grabbed rather than jumping 380px.
  const sideExtra = routerW - routerBase
  const sideExtraRef = useRef(sideExtra)
  sideExtraRef.current = sideExtra
  const splitRoom = view.w - routerX - gap - margin
  const saveCaptain = (w: number) => {
    setCaptainW(w)
    saveWidth(CAPTAIN_KEY, w)
  }
  // Reset forgets the drag rather than writing 452 back: `captainBase` then
  // picks the width for the window again, which on a narrow one is less.
  const resetCaptain = () => {
    setCaptainW(0)
    clearWidth(CAPTAIN_KEY)
  }
  const clampCaptain = (w: number) => clampWidth(w, splitRoom, CAPTAIN_MIN, MIN_W)
  const startCaptainSplit = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    e.preventDefault()
    const handle = e.currentTarget
    handle.setPointerCapture(e.pointerId)
    let w = routerBase
    setSplitting(true)
    const move = (ev: PointerEvent) => {
      w = clampCaptain(ev.clientX - routerX - sideExtraRef.current)
      setCaptainW(w)
    }
    const up = () => {
      handle.removeEventListener('pointermove', move)
      handle.removeEventListener('pointerup', up)
      handle.removeEventListener('pointercancel', up)
      setSplitting(false)
      saveCaptain(w)
    }
    handle.addEventListener('pointermove', move)
    handle.addEventListener('pointerup', up)
    handle.addEventListener('pointercancel', up)
  }
  const captainSplitKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const step = splitStep(e.shiftKey)
    if (e.key === 'ArrowRight') (e.preventDefault(), saveCaptain(clampCaptain(routerBase + step)))
    if (e.key === 'ArrowLeft') (e.preventDefault(), saveCaptain(clampCaptain(routerBase - step)))
  }
  // Focus mode: the box is the bar's width, centred, as tall as the boxes.
  const barW = Math.min(BAR_W, Math.max(0, view.w - 16))
  const panel: Rect = { x: (view.w - barW) / 2, y: area.y, w: barW, h: area.h }

  // One tiling for every open box, whatever its workspace.
  const tilings = useRef(new Map<number, Tiling>()).current
  const widened = useRef(new Set<string>()).current
  const arranged = useRef(0)
  const generation = useRef(0)
  const [, relayout] = useState(0)
  if (arranged.current !== s.arranged) {
    arranged.current = s.arranged
    tilings.clear()
    widened.clear()
  }
  const tiling = tilings.get(0) ?? tilings.set(0, new Tiling()).get(0)!
  tiling.gap = gap
  const here = [...(captainId ? [captainId] : []), ...s.open.keys()]
  const sideOpen = (id: string) => (id === captainId ? routerSide : !!s.open.get(id)?.panel)
  for (const id of tiling.ids()) if (!here.includes(id)) tiling.remove(id), widened.delete(id)
  for (const id of here) tiling.insert(id, area, id === captainId)
  // A reflow that moved boxes between columns reset the widths: widen again.
  if (generation.current !== tiling.generation) generation.current = tiling.generation, widened.clear()
  for (const id of [...widened]) if (tiling.contains(id) && !sideOpen(id)) widened.delete(id), tiling.widen(id, area, -PANEL_W)
  for (const id of here) if (sideOpen(id) && !widened.has(id)) widened.add(id), tiling.widen(id, area, PANEL_W)
  const zoomed = here.filter((id) => s.open.get(id)?.expanded).pop()
  const focus = s.focus && here.includes(s.focus) ? s.focus : null
  // The ring goes to the box the input bar addresses (Mod+1–9 or a click),
  // even while the caret stays in the bar; else to the focused box.
  const addressed = target.length === 1 && target[0]!.kind === 'mate' && here.includes(target[0]!.id) ? target[0]!.id : null
  const ringed = s.sheet ? null : (addressed ?? s.focused)
  currentBox.current = inRouter && captainId ? captainId : ringed
  // One ring: while the Captain's panel has the keyboard it wears it, not a box.
  const boxRing = inRouter ? null : ringed
  // Each box shows the Mod key that addresses its mate in this project.
  const roster = projectRoster(s.workspace, wsList.get(s.workspace)?.lead, state.mates, wsList.get(s.workspace)?.retired_lead)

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
  // Pinned or not, the Captain is drawn by the same element: only its place changes, so a shell or a page in its side panel keeps running.
  const captainDrag = captainId && active?.kind === 'drag' && active.id === captainId && active.moved ? active : null
  const captainPlace = (): React.CSSProperties => {
    if (routerExpanded) return { left: routerFull.x, top: routerFull.y, width: routerFull.w, height: routerFull.h, zIndex: 6 }
    if (!captainId) return { left: routerX, top: area.y, width: routerW, height: area.h, zIndex: 2 }
    const r = focus === captainId ? panel : rects.find(([id]) => id === captainId)![1]
    return {
      left: captainDrag?.x ?? r.x,
      top: captainDrag?.y ?? r.y,
      width: r.w,
      height: r.h,
      zIndex: captainDrag || focus === captainId ? 6 : inRouter ? 3 : 2,
      visibility: away || (focus && focus !== captainId) ? 'hidden' : undefined,
    }
  }
  // The project tabs leave 80px of title bar to drag the window by, left of
  // its end buttons. Settings takes 40px on a Mac. Settings with minimize,
  // maximize and close takes 120px elsewhere (both measured).
  const titleEnd = (platform === 'mac' ? 40 : 120) + 80 + (update.banner ? 200 : 0)
  return (
    <div className={`window${s.focused && !s.sheet ? ' has-focus' : ''}${focus ? ' focus-mode' : ''}${splitting ? ' splitting' : ''}`} style={{ ['--bar-rest' as string]: `${BAR_REST}px` }}>
      <div className={`window-title${platform === 'mac' ? '' : ' own-controls'}`} data-tauri-drag-region>
        {platform === 'mac' && <div className="window-lights" data-tauri-drag-region />}
        {/* The sidebar opens on the left, so its switch sits there, after the traffic lights (as in Rex). */}
        <button className={`icon-btn window-sidebar-btn${inbox ? ' on' : ''}`} title={t('Inbox ({key})', { key: keyLabel('Mod+B') })} aria-label={t('Inbox')} aria-pressed={inbox} onClick={() => void bridge.toggleInboxColumn()}>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <rect x="3" y="4" width="18" height="16" rx="4" />
            <path d="M9 4v16" />
          </svg>
        </button>
        <div className="window-ws">
          <Workspaces bridge={bridge} state={state} target={target} setTarget={setTarget} active={s.workspace} setActive={stage.setWorkspace} reserve={titleEnd} />
        </div>
        <div className="window-title-end" data-tauri-drag-region>
          <div className="style-switch" role="radiogroup" aria-label={t('Panel style')}>
            {(['seamless', 'cards'] as const).map((style) => (
              <button
                key={style}
                role="radio"
                aria-checked={panelStyle === style}
                aria-label={style === 'cards' ? t('Soft cards') : t('Seamless splits')}
                title={style === 'cards' ? t('Soft cards') : t('Seamless splits')}
                onClick={() => style !== panelStyle && void setAppearance(bridge, { ...appearance, style }).catch(() => {})}
              >
                {style === 'cards' ? (
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden>
                    <rect x="3" y="4" width="7.5" height="16" rx="2.5" />
                    <rect x="13.5" y="4" width="7.5" height="7" rx="2.5" />
                    <rect x="13.5" y="13" width="7.5" height="7" rx="2.5" />
                  </svg>
                ) : (
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden>
                    <rect x="3" y="4" width="18" height="16" />
                    <path d="M12 4v16M12 12h9" />
                  </svg>
                )}
              </button>
            ))}
          </div>
          {chatWithError && (
            <button type="button" className="update-pill" role="alert" title={t('Dismiss')} onClick={() => setChatWithError(null)}>
              {chatWithError}
            </button>
          )}
          {update.banner && (
            <button
              type="button"
              className={`update-pill${update.banner.state === 'ready' ? ' ready' : ''}`}
              disabled={update.installing}
              title={
                update.banner.state === 'ready'
                  ? t('Restart ttyl to finish updating to {version}', { version: update.banner.version })
                  : t('Download, install and restart ttyl {version}', { version: update.banner.version })
              }
              onClick={update.apply}
            >
              <svg width="13" height="13" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                {update.banner.state === 'ready' ? (
                  <>
                    <path d="M9.8 6a3.8 3.8 0 1 1-1.1-2.7" />
                    <path d="M9.8 2v2.2H7.6" />
                  </>
                ) : (
                  <path d="M6 2v6.5M3.2 5.8 6 8.6l2.8-2.8M2.5 10.5h7" />
                )}
              </svg>
              <span>
                {update.installing
                  ? t('Updating…')
                  : update.banner.state === 'ready'
                    ? t('Restart to update')
                    : t('Update {version}', { version: update.banner.version })}
              </span>
            </button>
          )}
          {needing > 0 ? (
            <button className="needs-pill" title={t('Team stand-up')} onClick={() => void (s.standup ? bridge.hideHuddle() : bridge.showHuddle(true))}>
              <span className="dot" aria-hidden />
              {tn(needing, '{n} needs you', '{n} need you')}
            </button>
          ) : (
            <button className="needs-none" title={t('Team stand-up')} onClick={() => void (s.standup ? bridge.hideHuddle() : bridge.showHuddle(true))}>
              {t('Nothing needs you')}
            </button>
          )}
          <button className="icon-btn" title={t('Settings')} aria-label={t('Settings')} onClick={() => void bridge.showManage()}>
            <svg width="13" height="13" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden>
              <circle cx="6" cy="6" r="1.8" />
              <path d="M6 1v1.4M6 9.6V11M1 6h1.4M9.6 6H11M2.5 2.5l1 1M8.5 8.5l1 1M9.5 2.5l-1 1M3.5 8.5l-1 1" strokeLinecap="round" />
            </svg>
          </button>
          {platform !== 'mac' && <WindowControls bridge={bridge} />}
        </div>
      </div>

      {inbox && (
        <InboxColumn
          state={state}
          hosts={hosts}
          now={now}
          workspace={s.workspace}
          focused={s.focused}
          style={{ left: margin, top: area.y, width: INBOX_W, height: area.h }}
          onPick={(id) => void bridge.openBox(id, { focus: true })}
        />
      )}
      {routerOnly && (
        <div className="tile crew-rail-tile" style={{ position: 'absolute', left: railX, top: area.y, width: RAIL_W, height: area.h, zIndex: 2 }}>
          <CrewRail
            bridge={bridge}
            workspace={s.workspace}
            mates={state.mates}
            peek={peek}
            // A focusing openBox in Router only is a peek (lib/stage.ts).
            onPeek={(id) => (id ? void bridge.openBox(id, { focus: true }) : bridge.hidePeek())}
          />
        </div>
      )}
      {routerOn && (
        <div
          className={`tile router-tile${routerFill ? ' expanded' : ''}${captainDrag || (captainId && active?.kind === 'resize') ? ' still' : ''}${captainId && active?.kind === 'drag' && active.target === captainId ? ' tile-drop' : ''}`}
          style={{ position: 'absolute', ...captainPlace() }}
          onMouseDownCapture={(e) => {
            const el = e.target as HTMLElement
            if (!captainId || routerExpanded || focus || e.button !== 0 || e.detail > 1 || !el.closest('.router-head') || el.closest('button, input')) return
            const r = rects.find(([id]) => id === captainId)![1]
            gesture.current = { kind: 'drag', id: captainId, dx: e.clientX - r.x, dy: e.clientY - r.y, x: r.x, y: r.y, moved: false }
          }}
        >
          <RouterPanel
            key={s.workspace}
            bridge={bridge}
            workspace={s.workspace}
            name={wsList.get(s.workspace)?.name || undefined}
            mates={[...state.mates, ...state.helpers]}
            merges={state.merges.filter((m) => (state.mates.find((x) => x.id === m.mate_id)?.workspace ?? 1) === s.workspace)}
            focus={s.routerFocus}
            state={state}
            project={wsList.get(s.workspace)}
            expanded={routerExpanded}
            fill={routerFill}
            pinned={!captainId}
            focusMode={!!captainId && focus === captainId}
            onFocused={() => bridge.routerFocused()}
            onKeys={setInRouter}
            onPeek={(id) => void bridge.openBox(id, { focus: true })}
            routerOnly={routerOnly}
            onChatWith={() => chatWithKeyRef.current()}
          />
        </div>
      )}
      {splitShown && (
        <div
          className="router-split"
          role="separator"
          aria-orientation="vertical"
          aria-label={t("Resize the Captain's panel")}
          aria-valuenow={routerW}
          aria-valuemin={CAPTAIN_MIN + sideExtra}
          aria-valuemax={clampCaptain(splitRoom) + sideExtra}
          tabIndex={0}
          title={t('Drag to resize. Double-click to reset.')}
          style={{ position: 'absolute', left: routerX + routerW, top: area.y, width: Math.max(gap, 6), height: area.h, zIndex: 7 }}
          onPointerDown={startCaptainSplit}
          onDoubleClick={resetCaptain}
          onKeyDown={captainSplitKey}
        />
      )}
      {s.call && (
        <Call
          bridge={bridge}
          mates={roster.map((row) => row.mate)}
          workspace={s.workspace}
          mode={s.call}
          name={wsList.get(s.workspace)?.name || t('workspace {n}', { n: s.workspace })}
          style={{ left: area.x, top: area.y, width: area.w, height: area.h }}
        />
      )}
      {/* The Project home (H0): Mod+P puts it over the boxes; a workspace with none open rests on it. */}
      {!s.call && (s.crew || (here.length === 0 && !routerOnly && !(pinned && sized.alone))) && (
        <ProjectHome
          key={s.workspace}
          bridge={bridge}
          state={state}
          workspace={s.workspace}
          ws={wsList.get(s.workspace)}
          name={wsList.get(s.workspace)?.name || t('workspace {n}', { n: s.workspace })}
          tab={s.crew?.tab ?? (crewOn ? 'graph' : 'threads')}
          run={s.crew?.run ?? null}
          resting={!s.crew}
          covered={!!s.sheet}
          style={{ left: area.x, top: area.y, width: area.w, height: area.h }}
        />
      )}
      {rects.map(([id, r]) => {
        const mate = state.mates.find((m) => m.id === id)
        const browserWs = browserTileOf(id)
        if (!mate && browserWs == null) return null
        // Focus mode: one box attached above the bar, the rest away.
        if (focus && id !== focus) return null
        const g = active?.kind === 'drag' && active.id === id && active.moved ? active : null
        // Router only: no boxes but the one you peek into, over the router's chat.
        const peeking = routerOnly && id === peek
        const away = s.call || s.crew || routerExpanded || (routerOnly && !peeking)
        const full = routerOnly ? boxArea(view, margin, panelStyle) : area
        const place = id === focus ? panel : id === zoomed ? full : peeking ? { x: routerX, y: area.y, w: routerW, h: area.h } : r
        const at = g ? { left: g.x, top: g.y } : { left: place.x, top: place.y }
        const focused = s.focused === id && !s.sheet && !away
        return (
          <div
            key={id}
            className={`tile${g || active?.kind === 'resize' ? ' still' : ''}${active?.kind === 'drag' && active.target === id ? ' tile-drop' : ''}`}
            style={{ position: 'absolute', ...at, width: place.w, height: place.h, zIndex: g || id === zoomed || id === focus || peeking ? 6 : s.focused === id ? 3 : 2, visibility: away ? 'hidden' : undefined }}
            onMouseDownCapture={(e) => {
              if (s.focused !== id) void bridge.openBox(id, { focus: true })
              // Clicking a box addresses the input to its mate, as Mod+1–9 does.
              if (mate && (target.length !== 1 || target[0]!.kind !== 'mate' || target[0]!.id !== id)) setTarget([{ kind: 'mate', id }])
              const el = e.target as HTMLElement
              if (id !== zoomed && id !== focus && el.closest('.box-header') && !el.closest('button, input') && e.detail < 2) {
                gesture.current = { kind: 'drag', id, dx: e.clientX - place.x, dy: e.clientY - place.y, x: place.x, y: place.y, moved: false }
              }
            }}
          >
            {mate ? (
              <>
                <SessionPane
                  bridge={bridge}
                  state={state}
                  mate={mate}
                  focused={focused}
                  ringed={boxRing === id}
                  mateKey={keyOf(roster, id)}
                  expanded={id === zoomed}
                  focusMode={id === focus}
                />
              </>
            ) : (
              <BrowserPanel bridge={bridge} n={browserWs!} ringed={boxRing === id} mates={state.mates} />
            )}
          </div>
        )
      })}
      {!zoomed &&
        !routerExpanded &&
        !focus &&
        !s.call &&
        !s.crew &&
        !routerOnly &&
        rects.flatMap(([id, r]) => {
          const edges = tiling.edges(id)
          const splits: [Edge, React.CSSProperties][] = []
          // The right one runs on through the corner under it, so a seamless line has no hole there.
          if (edges.right) splits.push(['right', { left: r.x + r.w, top: r.y, width: gap, height: r.h + (edges.bottom ? gap : 0) }])
          if (edges.bottom) splits.push(['bottom', { left: r.x, top: r.y + r.h, width: r.w, height: gap }])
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
        <div className={s.standup ? 'window-standup' : 'window-huddle'}>
          <Huddle bridge={bridge} state={state} view={huddle} />
        </div>
      )}
      <div className="window-bar floating" ref={barRef} style={{ ['--bar-room' as string]: `${Math.max(120, view.h - TITLE_H - BAR_BOTTOM - barH - MARGIN)}px` }}>
        <Bar bridge={bridge} state={state} target={target} setTarget={setTarget} workspace={s.workspace} setWorkspace={stage.setWorkspace} shows={(id) => !s.call && !s.crew && (!routerOnly || id === peek) && here.includes(id) && (!focus || id === focus) && (!zoomed || id === zoomed) && !routerExpanded} ringed={ringed} call={s.call} captainPinned={crewOn && !routerOnly ? !s.routerUnpinned.includes(s.workspace) : undefined} />
      </div>
      {s.sheet && (
        <div className="window-sheet" style={{ top: TITLE_H }} ref={sheetRef} tabIndex={-1}>
          {s.sheet.kind === 'setup' ? (
            <Onboarding bridge={bridge} />
          ) : s.sheet.kind === 'import' ? (
            <ImportSheet bridge={bridge} />
          ) : s.sheet.kind === 'project' ? (
            <ProjectSheet key={s.sheet.n} bridge={bridge} state={state} n={s.sheet.n} />
          ) : (
            <Manage
              bridge={bridge}
              tab={s.sheet.tab}
              setTab={(tab) => void bridge.showManage(tab)}
              workspace={s.sheet.workspace}
              active={s.workspace}
              mates={state.mates}
              schedule={s.sheet.schedule}
              section={s.sheet.section}
              setWorkspace={(n) => void bridge.showManage('workspaces', n)}
              connected={state.connected}
            />
          )}
        </div>
      )}
    </div>
  )
}

/**
 * Minimize, maximize and close, off a Mac: there the window has no title
 * bar of the desktop's (src-tauri windows.rs), and this one is its own.
 */
function WindowControls({ bridge }: { bridge: Bridge }) {
  return (
    <div className="window-controls">
      <button className="icon-btn" title={t('Minimize')} aria-label={t('Minimize')} onClick={() => void bridge.windowControl('minimize')}>
        <svg width="13" height="13" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden>
          <path d="M2.5 6h7" strokeLinecap="round" />
        </svg>
      </button>
      <button className="icon-btn" title={t('Maximize')} aria-label={t('Maximize')} onClick={() => void bridge.windowControl('maximize')}>
        <svg width="13" height="13" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden>
          <rect x="2.5" y="2.5" width="7" height="7" rx="1.5" />
        </svg>
      </button>
      <button className="icon-btn window-close" title={t('Close')} aria-label={t('Close')} onClick={() => void bridge.windowControl('close')}>
        <svg width="13" height="13" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden>
          <path d="M3 3l6 6M9 3l-6 6" strokeLinecap="round" />
        </svg>
      </button>
    </div>
  )
}

function InboxColumn({
  state,
  now,
  workspace,
  hosts,
  focused,
  style,
  onPick,
}: {
  state: DaemonState
  hosts: Hosts
  now: number
  workspace: number
  focused: string | null
  style: React.CSSProperties
  onPick(id: string): void
}) {
  const groups = groupMates(state.mates, now)
  const [openMap, setOpenMap] = useState<GroupOpen>(() => loadGroupOpen(workspace))
  useEffect(() => setOpenMap(loadGroupOpen(workspace)), [workspace])
  const toggle = (id: Attention) =>
    setOpenMap((m) => {
      const next = { ...m, [id]: !isOpen(m, id) }
      saveGroupOpen(workspace, next)
      return next
    })
  const lineOf = (m: MateView) => {
    const ask = m.status === 'ask' ? state.approvals.find((a) => a.mate_id === m.id) : undefined
    return ask ? askSummary(ask) : (offlineLine(hosts, m, now) ?? rowLine(m, now))
  }
  return (
    <aside className="window-inbox" style={style} aria-label={t('Inbox')}>
      {GROUPS.map((g) =>
        groups[g.id].length === 0 ? null : (
          <section key={g.id} className={g.id}>
            <h2 className="window-inbox-head">
              <button className="window-inbox-toggle" aria-expanded={isOpen(openMap, g.id)} onClick={() => toggle(g.id)}>
                <svg className="chev" width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                  <path d="M3.5 2 6.5 5 3.5 8" />
                </svg>
                {groups[g.id].length} {g.label}
              </button>
            </h2>
            {isOpen(openMap, g.id) && groups[g.id].map((m) => (
              <button key={m.id} className={`window-inbox-row${focused === m.id ? ' on' : ''}`} onClick={() => onPick(m.id)}>
                <Tile mate={m} n={m.workspace ?? 1} emoji={false} shimmer={2} host={hostTag(hosts, m)} />
                <span className="who">
                  <span className="name">
                    {m.name ?? label(m)}
                    {(m.workspace ?? 1) !== 1 && <span className="ws-tag mono">ws{m.workspace}</span>}
                  </span>
                  <span className="line">{lineOf(m)}</span>
                </span>
              </button>
            ))}
          </section>
        ),
      )}
      {state.mates.length === 0 && <div className="dim" style={{ padding: 12, fontSize: 12 }}>{t('Nothing yet.')}</div>}
    </aside>
  )
}
