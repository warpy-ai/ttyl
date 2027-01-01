// The one window's manager (views/Window.tsx): which sessions show as
// tiles (open, hide, expand, focus mode, side panel, arrange, minimize all,
// cycle), the huddle, and the Setup sheet over them (Settings too, in the
// browser demo; the app opens it in its own window). It wraps
// the shell into the Bridge everything inside the window uses, and runs
// what the shell asks to show (lib/bridge.ts, `Show`).

import { captainOf, captainScope } from './scope.ts'
import type { HomeTab } from './home.ts'
import type { CallMode } from './call.ts'
import type { Bridge, ManageTab, NumberKey, PaneView, RouteMove, Shell, Show, WorkspaceSection } from './bridge.ts'
import type { ArtifactRef, MateView, RouteView, SessionView } from './types.ts'
import { inRoster } from './roster.ts'
import type { CrewView } from './crew.ts'

type Listener<T> = (v: T) => void
class Bus<T> {
  private ls = new Set<Listener<T>>()
  on(l: Listener<T>) {
    this.ls.add(l)
    return () => void this.ls.delete(l)
  }
  emit(v: T) {
    for (const l of [...this.ls]) l(v)
  }
}

/**
 * Asks for one box, by its mate: the box that listens hears each one, and
 * one made before the box listens (it is still opening) waits for it.
 */
class BoxAsk<T = void> {
  private boxes = new Map<string, (v: T) => void>()
  private waiting = new Map<string, T>()
  ask(id: string, v: T) {
    const box = this.boxes.get(id)
    if (box) box(v)
    else this.waiting.set(id, v)
  }
  on(id: string, cb: (v: T) => void) {
    this.boxes.set(id, cb)
    if (this.waiting.has(id)) {
      const v = this.waiting.get(id) as T
      this.waiting.delete(id)
      cb(v)
    }
    return () => void (this.boxes.get(id) === cb && this.boxes.delete(id))
  }
}

export interface StageState {
  /** Open boxes by mate id, in the order they opened. */
  open: Map<string, { expanded: boolean; panel?: boolean }>
  focused: string | null
  /** Counts asks to put the keyboard on a box, so the one already focused hears another (Mod+J). */
  focusAsks: number
  /** Focus mode (Mod+Shift+F): this box attached above the bar. */
  focus: string | null
  huddle: boolean
  /** The huddle shows the team stand-up as a modal dialog (#753): asked for by the pill or the menu, never by a run moving. */
  standup: boolean
  /**
   * `@call`: the workspace's call in place of the boxes. Another workspace,
   * or a box you ask to see, ends it; a box opened for you stays behind it.
   */
  call: CallMode | null
  /**
   * Crew's full view (C2) in place of the boxes, on a run's detail (C6) when
   * `run` is set. It ends as the call does; a call ends it.
   */
  /** `tab` null: the home's own first tab, Graph with Crew on and Threads without. */
  crew: { run: string | null; tab: HomeTab | null } | null
  /** The workspace the window shows. */
  workspace: number
  /** Boxes put away by Alt+Mod+M, to bring back with the next Alt+Mod+M. */
  minimized: string[]
  /** Alt+Mod+A asks the tiling to start over. */
  arranged: number
  /** Settings, Setup or the import sheet, over the sessions. */
  sheet: Sheet | null
  /** Mod+B: the Inbox column on the left, closed at first. */
  inboxColumn: boolean
  /**
   * The workspaces whose router panel the owner closed: it is pinned
   * leftmost, open, wherever Crew is on (#663, #868), until they close it
   * (Mod+0 from the panel); it stays closed there across launches.
   */
  routerClosed: number[]
  /**
   * The workspaces whose router panel is expanded over the boxes (Mod+Shift+E
   * from the router, #915), as a mate's box is. Kept per workspace for the
   * session; an expanded box, hiding the router or Router only ends it.
   */
  routerExpanded: number[]
  /**
   * The workspaces whose Captain the owner unpinned (#1089): there it is a
   * panel among the others, under the id `captainScope(n)`, instead of a
   * column of its own. Kept across launches.
   */
  routerUnpinned: number[]
  /** The workspaces with Crew on: the ones with a Captain. */
  crewOn: number[]
  /** Mod+0 asked for the caret in the router panel's field: one shot, cleared once the field has it. */
  routerFocus: boolean
  /** Workspaces set to Chat with › Router only, with Crew on (R2, #668): their boxes stay hidden but for `peek`. */
  routerOnly: number[]
  /** Router only: the box shown over the router's chat, if any. A focusing openBox there peeks. */
  peek: string | null
}

export type Sheet =
  | {
      kind: 'settings'
      tab: ManageTab
      workspace: number
      /** "New routine…": the routine form, for `mate` if set, opened at `at`. */
      schedule?: { mate?: string; at: number }
      /** A tab of the workspace's settings to open, asked at `at`. */
      section?: { name: WorkspaceSection; at: number }
    }
  | { kind: 'setup' } | { kind: 'import' } | { kind: 'project'; n: number }

/**
 * A settings page by name, from the menu bar menu or a command
 * (`workspace:N` opens one workspace's settings, `crew-map:N` its crew map
 * tab). Old names still land on the page that took them over.
 */
export function settingsPage(name: string): { tab: ManageTab; workspace?: number; section?: WorkspaceSection } {
  const n = name.startsWith('workspace:') ? Number(name.slice(10)) : NaN
  if (Number.isInteger(n) && n >= 1) return { tab: 'workspaces', workspace: n }
  const c = name.startsWith('crew-map:') ? Number(name.slice(9)) : NaN
  if (Number.isInteger(c) && c >= 1) return { tab: 'workspaces', workspace: c, section: 'crew' }
  const tab: ManageTab =
    name === 'workspaces' || name === 'team'
      ? 'workspaces'
      : name === 'apps' || name === 'integrations'
        ? 'apps'
        : name === 'skills' || name === 'plugins'
          ? 'skills'
          : name === 'general' || name === 'profiles' || name === 'artifacts' || name === 'look' || name === 'voice' || name === 'router' || name === 'phone' || name === 'hosts' || name === 'about'
            ? name
            : 'routines'
  return { tab }
}

/** The settings sheet the browser demo opens with (`?sheet=<page>`). */
export function settingsSheet(name: string, workspace = 1): Sheet {
  const page = settingsPage(name)
  return { kind: 'settings', tab: page.tab, workspace: page.workspace ?? workspace }
}

export interface Stage {
  get(): StageState
  on(cb: (s: StageState) => void): () => void
  /** The bridge for everything inside the window. */
  bridge: Bridge
  setWorkspace(n: number): void
  /** Runs what the shell asked to show. */
  show(what: Show): void
  /** The workspace a mate lives in (helpers: their parent's), or the one
   *  you are in when it is invited there. */
  workspaceOf(id: string): number | null
}

const SAVE_KEY = 'ttyl.window.stage'

interface Saved {
  open: [string, boolean][]
  workspace: number
  /** The boxes each workspace had open when you last left it. */
  kept?: [number, [string, boolean][]][]
  /** The workspaces whose router panel the owner closed. */
  routerClosed?: number[]
  /** The workspaces whose Captain the owner unpinned. */
  routerUnpinned?: number[]
}

/** General's "When ttyl opens": the workspaces and boxes you left, or the first workspace with none open. */
export type OnOpen = 'restore' | 'fresh'
const ON_OPEN_KEY = 'ttyl.window.on-open'

export function onOpen(): OnOpen {
  try {
    return localStorage.getItem(ON_OPEN_KEY) === 'fresh' ? 'fresh' : 'restore'
  } catch {
    return 'restore'
  }
}

export function setOnOpen(v: OnOpen) {
  try {
    localStorage.setItem(ON_OPEN_KEY, v)
  } catch {
    // No storage: it restores, as before.
  }
}

function load(): Saved | null {
  if (onOpen() === 'fresh') return null
  try {
    const raw = localStorage.getItem(SAVE_KEY)
    return raw ? (JSON.parse(raw) as Saved) : null
  } catch {
    return null
  }
}

/** `mates()` reads the live mate list (store.ts). */
export function createStage(outer: Shell, mates: () => MateView[], first: Sheet | null = null): Stage {
  const saved = load()
  const s: StageState = {
    open: new Map((saved?.open ?? []).map(([id, expanded]) => [id, { expanded }])),
    focused: null,
    focusAsks: 0,
    focus: null,
    huddle: false,
    standup: false,
    call: null,
    crew: null,
    workspace: saved?.workspace ?? 1,
    minimized: [],
    arranged: 0,
    sheet: first,
    inboxColumn: false,
    routerClosed: (saved?.routerClosed ?? []).filter((n) => Number.isInteger(n)),
    routerExpanded: [],
    routerUnpinned: (saved?.routerUnpinned ?? []).filter((n) => Number.isInteger(n)),
    crewOn: [],
    routerFocus: false,
    routerOnly: [],
    peek: null,
  }
  const kept = new Map<number, [string, boolean][]>(saved?.kept ?? [])
  /** Remembers the boxes open in the workspace you're leaving. */
  const keep = () => kept.set(s.workspace, [...s.open].map(([id, w]) => [id, w.expanded]))
  const bus = new Bus<StageState>()
  const palettes = new Bus<boolean>()
  const numberKeys = new Bus<{ which: NumberKey; n: number }>()
  const quotes = new Bus<{ mateId: string; text: string; note?: string }>()
  const routeAsks = new Bus<{ route: RouteView; move: RouteMove }>()
  const reassignAsks = new Bus<SessionView>()
  // Artifacts to open in a box, by the box's mate; kept until that box listens.
  const artifactBoxes = new Map<string, Set<(a: ArtifactRef) => void>>()
  const artifactAsks = new Map<string, ArtifactRef>()
  // Boxes asked to show their journal, their session switcher, the archive
  // card, their role line to edit, or a view of their panel.
  const journalAsks = new BoxAsk()
  const sessionAsks = new BoxAsk()
  const archiveAsks = new BoxAsk()
  const roleAsks = new BoxAsk()
  const viewAsks = new BoxAsk<{ view: PaneView; keep: boolean; term?: string }>()
  const crewAsks = new BoxAsk<CrewView>()
  const routerOnlyHere = () => s.routerOnly.includes(s.workspace)
  /** The Captain's place among the boxes here, or null: it is pinned, closed, or there is none. */
  const captainBox = (): string | null =>
    s.crewOn.includes(s.workspace) && s.routerUnpinned.includes(s.workspace) && !s.routerClosed.includes(s.workspace) && !routerOnlyHere() ? captainScope(s.workspace) : null
  /** The keyboard is in the Captain's panel. */
  const inCaptain = () => !!document.activeElement?.closest?.('.router-panel')
  const closeCaptain = () => {
    if (!s.routerClosed.includes(s.workspace)) s.routerClosed = [...s.routerClosed, s.workspace].sort((a, b) => a - b)
    s.routerExpanded = s.routerExpanded.filter((n) => n !== s.workspace)
    if (s.focus === captainScope(s.workspace)) s.focus = null
  }
  /**
   * Tells the shell what is on screen (for its notification rules). The sheet and the call cover the boxes;
   * in Router only, only the box you peek into shows.
   */
  const report = () =>
    outer.windowShows(s.sheet || s.call || s.crew ? [] : routerOnlyHere() ? (s.peek ? [s.peek] : []) : s.focus ? (captainOf(s.focus) === null ? [s.focus] : []) : [...s.open.keys()], s.huddle && !s.sheet)
  const publish = () => {
    try {
      localStorage.setItem(SAVE_KEY, JSON.stringify({ open: [...s.open].map(([id, w]) => [id, w.expanded]), workspace: s.workspace, kept: [...kept], routerClosed: s.routerClosed, routerUnpinned: s.routerUnpinned }))
    } catch {}
    report()
    bus.emit({ ...s, open: new Map(s.open) })
  }

  const workspaceOf = (id: string): number | null => {
    const all = mates()
    const m = all.find((x) => x.id === id)
    if (!m) return null
    const top = (m.parent ? all.find((x) => x.id === m.parent) : m) ?? m
    // Opening a global mate invited here keeps you here.
    return inRoster(top, s.workspace) ? s.workspace : (top.workspace ?? 1)
  }
  /** Helpers open in their parent's side panel, not as their own tile. */
  const topOf = (id: string): string => {
    const all = mates()
    const m = all.find((x) => x.id === id)
    return m?.parent && all.some((x) => x.id === m.parent) ? m.parent : id
  }

  /** Asks the mate's box, out from under a sheet, with the keyboard on it unless `focus` is false. */
  const askBox = <T,>(asks: BoxAsk<T>) => async (raw: string, v: T, focus = true) => {
    const id = topOf(raw)
    asks.ask(id, v)
    s.sheet = null
    await bridge.openBox(id, { focus })
  }

  /**
   * The keyboard to the Mod+K bar when it is up; while it is away, to
   * the focused box's own line instead (views/InlineComposer.tsx). A box
   * that just opened gets a few frames to show its line.
   */
  const focusBar = async () => {
    const bar = document.querySelector<HTMLElement>('.window-bar .bar-wrap:not(.away) .bar textarea, .window-bar .bar-wrap:not(.away) .bar input')
    if (bar || !document.querySelector('.window-bar .bar-wrap.away')) return bar?.focus()
    for (let tries = 0; tries < 5; tries++) {
      const line = [...document.querySelectorAll<HTMLElement>('[data-composer]')].find((el) => el.dataset.composer === s.focused)?.querySelector('textarea')
      if (line) return line.focus()
      await new Promise((r) => requestAnimationFrame(r))
    }
  }

  const bridge: Bridge = {
    ...outer,
    openBox: async (raw, opts) => {
      // Unpinned, the Captain is a box by another name.
      if (captainOf(raw) !== null) return bridge.showRouter()
      const id = topOf(raw)
      const ws = workspaceOf(id)
      if (ws != null && ws !== s.workspace) (s.workspace = ws), (s.call = null), (s.crew = null), (s.peek = null)
      if (s.focus && s.focus !== id) s.focus = id
      const prev = s.open.get(id)
      s.open.set(id, { ...prev, expanded: opts?.expand ? !prev?.expanded : (prev?.expanded ?? false) })
      if (s.open.get(id)?.expanded) s.routerExpanded = s.routerExpanded.filter((n) => n !== s.workspace)
      if (opts?.focus !== false) {
        s.focused = id
        s.focusAsks++
        s.call = null
        s.crew = null
        // A box you ask to see ends the router's expansion.
        s.routerExpanded = s.routerExpanded.filter((n) => n !== s.workspace)
        // Router only: a box you ask to see shows over the router's chat.
        if (routerOnlyHere()) s.peek = id
      }
      // Pre-warm a sleeping mate as soon as its box opens so the session is
      // booting while the owner reads and types.
      if (mates().find((m) => m.id === id)?.asleep) {
        void outer.api('POST', `/v1/mates/${id}/wake`).catch(() => {})
      }
      publish()
    },
    hideBox: async (id) => {
      if (captainOf(id) !== null) return bridge.hideRouter()
      if (s.focus === id) s.focus = null
      if (s.peek === id) s.peek = null
      s.open.delete(id)
      if (s.focused === id) s.focused = [...s.open.keys()].pop() ?? null
      publish()
    },
    toggleExpand: async (id) => {
      if (captainOf(id) !== null) return bridge.toggleRouterExpand()
      s.focus = null
      s.call = null
      s.crew = null
      const w = s.open.get(id)
      if (w) w.expanded = !w.expanded
      for (const [other, ow] of s.open) if (other !== id) ow.expanded = false
      if (w?.expanded) s.routerExpanded = s.routerExpanded.filter((n) => n !== s.workspace)
      if (routerOnlyHere() && w?.expanded) (s.peek = id), (s.focused = id)
      publish()
    },
    boxPanel: async (id, open) => {
      const w = s.open.get(id)
      if (!w || !!w.panel === open) return
      w.panel = open
      publish()
    },
    toggleFocus: async (id) => {
      const captain = id === captainBox()
      if (!s.open.has(id) && !captain) return
      s.focus = s.focus === id ? null : id
      if (s.focus) {
        s.routerExpanded = s.routerExpanded.filter((n) => n !== s.workspace)
        if (captain) s.routerFocus = true
        else s.focused = id
        s.call = null
        s.crew = null
        if (routerOnlyHere()) s.peek = id
      }
      publish()
    },
    showHuddle: async (standup) => {
      s.huddle = true
      s.standup = !!standup
      publish()
    },
    hideHuddle: async () => {
      s.huddle = false
      s.standup = false
      publish()
    },
    showCall: async (mode) => {
      s.call = mode ?? s.call ?? 'call'
      s.crew = null
      s.routerExpanded = s.routerExpanded.filter((n) => n !== s.workspace)
      publish()
    },
    hideCall: async () => {
      if (!s.call) return
      s.call = null
      publish()
    },
    showCrew: async (run = null, tab) => {
      s.crew = { run, tab: tab ?? (run ? 'graph' : (s.crew?.tab ?? null)) }
      s.call = null
      s.routerExpanded = s.routerExpanded.filter((n) => n !== s.workspace)
      s.sheet = null
      publish()
    },
    hideCrew: async () => {
      if (!s.crew) return
      s.crew = null
      publish()
    },
    focusBar,
    arrangeBoxes: async () => {
      s.arranged++
      for (const w of s.open.values()) w.expanded = false
      if (captainBox()) s.routerExpanded = s.routerExpanded.filter((n) => n !== s.workspace)
      s.focus = null
      publish()
    },
    // Alt+Mod+M: put every box away; again, bring them back.
    minimizeAll: async () => {
      const captain = captainBox()
      const here = [...s.open.keys()]
      if (here.length || captain) {
        s.minimized = captain ? [captain, ...here] : here
        for (const id of here) s.open.delete(id)
        if (captain) closeCaptain()
        s.focus = null
        s.focused = null
        s.peek = null
      } else {
        const back = s.minimized.filter((id) => captainOf(id) === null)
        for (const id of back) s.open.set(id, { expanded: false })
        if (s.minimized.includes(captainScope(s.workspace))) s.routerClosed = s.routerClosed.filter((n) => n !== s.workspace)
        s.focused = back.at(-1) ?? s.focused
        s.minimized = []
      }
      publish()
    },
    setWorkspace: (n) => {
      if (s.workspace === n) return
      keep()
      s.workspace = n
      s.call = null
      s.crew = null
      s.peek = null
      publish()
    },
    showWorkspace: async (n, roster) => {
      // Already there with its own boxes open: nothing to bring back. Its tab
      // can still show it after a switch that left other boxes open (a mate
      // moved there) or after every box was closed.
      if (n === s.workspace && s.open.size && [...s.open.keys()].every((id) => roster.includes(id))) return
      if (n !== s.workspace) keep()
      s.workspace = n
      s.call = null
      s.crew = null
      s.peek = null
      const back = kept.get(n)?.filter(([id]) => roster.includes(id)) ?? roster.map((id): [string, boolean] => [id, false])
      s.open = new Map(back.map(([id, expanded]) => [id, { expanded }]))
      s.focus = null
      s.focused = back.at(-1)?.[0] ?? null
      s.minimized = []
      publish()
    },
    cycleBoxes: async () => {
      const captain = captainBox()
      const ids = [...(captain ? [captain] : []), ...s.open.keys()]
      if (!ids.length) return
      const from = captain && inCaptain() ? captain : (s.focused ?? '')
      const to = ids[(ids.indexOf(from) + 1) % ids.length]!
      if (to === captain) return bridge.showRouter()
      s.focused = to
      s.call = null
      s.crew = null
      if (routerOnlyHere()) s.peek = s.focused
      publish()
      // From the Captain the box may be the one focused before: its line takes the keyboard back.
      if (from === captain) void focusBar()
    },
    palette: (open = false) => (palettes.emit(open), void focusBar()),
    onPalette: (cb) => palettes.on(cb),
    numberKey: (which, n) => numberKeys.emit({ which, n }),
    onNumberKey: (cb) => numberKeys.on(({ which, n }) => cb(which, n)),
    quote: (mateId, text, note) => quotes.emit({ mateId, text, ...(note !== undefined ? { note } : {}) }),
    onQuote: (cb) => quotes.on(cb),
    askArchive: askBox(archiveAsks),
    onAskArchive: (id, cb) => archiveAsks.on(id, cb),
    askSessions: askBox(sessionAsks),
    onAskSessions: (id, cb) => sessionAsks.on(id, cb),
    askRole: askBox(roleAsks),
    onAskRole: (id, cb) => roleAsks.on(id, cb),
    askView: (id, view, opts) => {
      const keep = !!opts?.keep
      return askBox(viewAsks)(id, { view, keep, ...(opts?.term ? { term: opts.term } : {}) }, !keep)
    },
    onAskView: (id, cb) => viewAsks.on(id, (a) => cb(a.view, a.keep, a.term)),
    askCrew: (id, view) => askBox(crewAsks)(id, view),
    onAskCrew: (id, cb) => crewAsks.on(id, cb),
    toggleInboxColumn: async () => {
      s.inboxColumn = !s.inboxColumn
      publish()
    },
    showRouter: () => {
      s.routerClosed = s.routerClosed.filter((n) => n !== s.workspace)
      s.routerFocus = true
      s.peek = null
      const captain = captainBox()
      if (captain) {
        // Among the boxes, what covers them covers it: a box you ask to see comes out.
        s.call = null
        s.crew = null
        if (s.focus) s.focus = captain
        for (const w of s.open.values()) w.expanded = false
      }
      publish()
    },
    toggleRouterPin: () => {
      const unpinned = s.routerUnpinned.includes(s.workspace)
      s.routerUnpinned = unpinned ? s.routerUnpinned.filter((n) => n !== s.workspace) : [...s.routerUnpinned, s.workspace].sort((a, b) => a - b)
      if (s.focus === captainScope(s.workspace)) s.focus = null
      bridge.showRouter()
    },
    setCrewOn: (list) => {
      const next = [...new Set(list)].sort((a, b) => a - b)
      if (next.join() === s.crewOn.join()) return
      s.crewOn = next
      publish()
    },
    setRouterOnly: (list) => {
      const next = [...new Set(list)].sort((a, b) => a - b)
      if (next.join() === s.routerOnly.join()) return
      s.routerOnly = next
      if (!routerOnlyHere()) s.peek = null
      publish()
    },
    hidePeek: () => {
      if (!s.peek) return
      s.peek = null
      // Back to the router's chat, caret in its field.
      s.routerFocus = true
      publish()
    },
    toggleRouterExpand: () => {
      const on = s.routerExpanded.includes(s.workspace)
      s.routerExpanded = on ? s.routerExpanded.filter((n) => n !== s.workspace) : [...s.routerExpanded, s.workspace].sort((a, b) => a - b)
      if (!on) {
        // It covers the boxes, the focus box and the full views, so none of them stays expanded behind it.
        s.routerClosed = s.routerClosed.filter((n) => n !== s.workspace)
        for (const w of s.open.values()) w.expanded = false
        s.focus = null
        s.call = null
        s.crew = null
        s.peek = null
        s.routerFocus = true
      }
      publish()
    },
    routerFocused: () => {
      if (!s.routerFocus) return
      s.routerFocus = false
      publish()
    },
    hideRouter: () => {
      if (s.routerClosed.includes(s.workspace)) return
      closeCaptain()
      publish()
      void focusBar()
    },
    askRoute: (route, move) => (routeAsks.emit({ route, move }), void focusBar()),
    onAskRoute: (cb) => routeAsks.on(cb),
    askReassign: (session) => (reassignAsks.emit(session), void focusBar()),
    onAskReassign: (cb) => reassignAsks.on(cb),
    openArtifact: async (raw, a) => {
      const id = topOf(raw)
      const boxes = artifactBoxes.get(id)
      if (boxes?.size) for (const cb of [...boxes]) cb(a)
      else artifactAsks.set(id, a)
      s.sheet = null
      await bridge.openBox(id, { focus: true })
    },
    openJournal: askBox(journalAsks),
    onOpenJournal: (id, cb) => journalAsks.on(id, cb),
    onOpenArtifact: (id, cb) => {
      const boxes = artifactBoxes.get(id) ?? new Set()
      artifactBoxes.set(id, boxes.add(cb))
      const asked = artifactAsks.get(id)
      if (asked) {
        artifactAsks.delete(id)
        cb(asked)
      }
      return () => void boxes.delete(cb)
    },
    showManage: async (tab, workspace, schedule, section) => {
      const ask = {
        tab: workspace ? (section === 'crew' ? `crew-map:${workspace}` : 'workspaces') : (tab ?? ''),
        workspace: workspace ?? s.workspace,
        ...(schedule && workspace ? { schedule } : {}),
      }
      if (await outer.openSettings(ask)) return
      const prev = s.sheet?.kind === 'settings' ? s.sheet : null
      s.sheet = {
        kind: 'settings',
        tab: workspace ? 'workspaces' : (tab ?? prev?.tab ?? 'general'),
        workspace: workspace ?? prev?.workspace ?? s.workspace,
        ...(schedule && workspace ? { schedule: { ...schedule, at: Date.now() } } : {}),
        ...(section && workspace ? { section: { name: section, at: Date.now() } } : {}),
      }
      publish()
    },
    hideManage: async () => {
      if (s.sheet?.kind !== 'settings') return
      s.sheet = null
      publish()
      void focusBar()
    },
    showOnboarding: async () => {
      s.sheet = { kind: 'setup' }
      publish()
    },
    hideOnboarding: async () => {
      if (s.sheet?.kind !== 'setup') return
      s.sheet = null
      publish()
      void focusBar()
    },
    showImport: async () => {
      s.sheet = { kind: 'import' }
      publish()
    },
    hideImport: async () => {
      if (s.sheet?.kind !== 'import') return
      s.sheet = null
      publish()
      void focusBar()
    },
    showProject: async (n) => {
      s.sheet = { kind: 'project', n: n ?? s.workspace }
      publish()
    },
    hideProject: async () => {
      if (s.sheet?.kind !== 'project') return
      s.sheet = null
      publish()
      void focusBar()
    },
  }

  const show = (what: Show) => {
    if (what.kind === 'mate') {
      // A mate you asked to see comes out from under a sheet.
      if (what.focus) s.sheet = null
      void bridge.openBox(what.id, { focus: what.focus })
    }
    else if (what.kind === 'bar') {
      s.sheet = null
      publish()
      void focusBar()
    }
    else if (what.kind === 'huddle') void bridge.showHuddle(true)
    // A fresh merge card never opens the stand-up on its own (#753): it
    // shows in the top bar's pill and the mate's badge until you ask.
    else if (what.kind === 'merge') return
    else if (what.kind === 'arrange') void bridge.arrangeBoxes()
    else void bridge.showOnboarding()
  }

  report()
  return {
    get: () => ({ ...s, open: new Map(s.open) }),
    on: (cb) => bus.on(cb),
    bridge,
    setWorkspace: (n) => bridge.setWorkspace(n),
    show,
    workspaceOf,
  }
}
