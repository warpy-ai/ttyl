// What a side panel needs from its host, a mate's box (views/Box.tsx) or the
// Captain (components/RouterChat.tsx): its place and width, closing tabs, the
// keys, its terminals and its artifact tabs. The panel's rules are in
// lib/panel.ts and what it draws in components/SidePanelShell.tsx.

import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type RefObject, type SetStateAction } from 'react'
import type { Bridge } from './bridge.ts'
import type { ArtifactComment, ArtifactRef, ArtifactView, TermView } from './types.ts'
import { artifactTabId, onLatest, openAt, parseArtifactTab, reopen, type ArtifactTab } from './artifacts.ts'
import { applyDraft, isProvisional, type ArtifactDraft } from './artifactDraft.ts'
import { keyIndex, matches, terminalKeeps } from './keys.ts'
import { onMateEvent } from './mateEvents.ts'
import { dropPages } from './pages.ts'
import { PANEL_DEFAULT, PANEL_MIN, addBehind, clampPanel, dropTabs, hidePanel, isSheet, openPanel, removeTabs, reopenTab, sheetWidth, renameTab, showTab, toggleWide, usePanel, type PanelState, type PanelStore } from './panel.ts'
import { scopePath } from './scope.ts'
import { loadWidth, saveWidth, splitStep } from './split.ts'
import { useArtifactComments } from './store.ts'
import { loadDock, nextSurfaceTab, parseSurfaceTab, saveDock, type Dock } from './surfaces.ts'
import { inPanel, loadTermTabs, reconcileTerms, saveTermTabs, type TermTabs } from './term-tabs.ts'
import { useTerms } from './terms.ts'

const WIDTH_KEY = 'ttyl.panel-width'
/** How long a narrow row stays narrow before the panel lies over it. */
const SETTLE_MS = 300

// ---- place and width --------------------------------------------------------

export interface PanelFrame {
  /** Goes on the row the conversation and the panel share. */
  row: RefObject<HTMLDivElement | null>
  width: number
  /** The row has no room for both: the panel lies over the conversation. */
  sheet: boolean
  dock: Dock
  setDock(d: Dock): void
  dragging: boolean
  startSplit(e: ReactPointerEvent<HTMLDivElement>): void
  splitKey(e: ReactKeyboardEvent<HTMLDivElement>): void
  resetSplit(): void
}

/** The panel's width, the same for every panel, kept to what its row allows. */
function usePanelFrame(): PanelFrame {
  const row = useRef<HTMLDivElement>(null)
  const [wanted, setWanted] = useState(() => loadWidth(WIDTH_KEY, PANEL_DEFAULT, PANEL_MIN))
  const keep = (w: number) => {
    setWanted(w)
    saveWidth(WIDTH_KEY, w)
  }
  const [dragging, setDragging] = useState(false)
  const [dock, setDockState] = useState<Dock>(loadDock)
  // The row's width lives in a ref, and the host re-renders only when it
  // changes what the panel gets: a tile gliding open, shut or resized fires
  // this every frame, and a full render of a long conversation costs more
  // than a frame.
  const rowW = useRef(0)
  const wantedRef = useRef(wanted)
  wantedRef.current = wanted
  const [, tick] = useState(0)
  // A tile grows when its panel opens, so a narrow row may be about to have
  // room: only one that stays narrow turns the panel into a sheet.
  const [sheet, setSheet] = useState(false)
  const fit = (w: number, r: number) => (r === 0 ? w : clampPanel(w, r))
  useEffect(() => {
    const el = row.current
    if (!el || typeof ResizeObserver === 'undefined') return
    let settle: ReturnType<typeof setTimeout> | undefined
    const ro = new ResizeObserver(() => {
      const before = fit(wantedRef.current, rowW.current)
      rowW.current = el.clientWidth
      if (fit(wantedRef.current, rowW.current) !== before) tick((n) => n + 1)
      clearTimeout(settle)
      if (isSheet(rowW.current)) settle = setTimeout(() => (setSheet(true), tick((n) => n + 1)), SETTLE_MS)
      else setSheet(false)
    })
    ro.observe(el)
    return () => (clearTimeout(settle), ro.disconnect())
  }, [])
  const startSplit = (e: ReactPointerEvent<HTMLDivElement>) => {
    const el = row.current
    if (!el || e.button !== 0) return
    e.preventDefault()
    const handle = e.currentTarget
    handle.setPointerCapture(e.pointerId)
    const right = el.getBoundingClientRect().right
    const room = el.clientWidth
    let w = wanted
    setDragging(true)
    const move = (ev: PointerEvent) => {
      w = clampPanel(right - ev.clientX, room)
      setWanted(w)
    }
    const up = () => {
      handle.removeEventListener('pointermove', move)
      handle.removeEventListener('pointerup', up)
      handle.removeEventListener('pointercancel', up)
      setDragging(false)
      keep(w)
    }
    handle.addEventListener('pointermove', move)
    handle.addEventListener('pointerup', up)
    handle.addEventListener('pointercancel', up)
  }
  const width = sheet ? sheetWidth(rowW.current) : fit(wanted, rowW.current)
  const splitKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const by = e.key === 'ArrowLeft' ? 1 : e.key === 'ArrowRight' ? -1 : 0
    if (!by) return
    e.preventDefault()
    keep(clampPanel(width + by * splitStep(e.shiftKey), row.current?.clientWidth || 99999))
  }
  const setDock = (d: Dock) => (setDockState(d), saveDock(d))
  return { row, width, sheet: dock === 'side' && sheet, dock, setDock, dragging, startSplit, splitKey, resetSplit: () => keep(PANEL_DEFAULT) }
}

// ---- the panel --------------------------------------------------------------

export interface PanelControl {
  bridge: Bridge
  scope: string
  state: PanelState
  store: PanelStore
  frame: PanelFrame
  /** The tab showing, or null while the panel is closed or empty. */
  showing: string | null
  show(id: string): void
  hide(): void
  /** Opens it on the tab you left, or closes it. */
  toggle(): void
  /** Closes tabs, asking first when one holds a running shell. */
  close(ids: string[]): void
  /** The tabs waiting for that yes, and the answer. */
  asking: string[] | null
  answer(yes: boolean): void
  /** The "+" menu. */
  plus: boolean
  setPlus(open: boolean): void
  /** Whether closing this tab ends something that runs. */
  runs(id: string): boolean
  /** The launcher takes the keyboard when it next draws: the owner opened the panel. */
  launchFocus: { current: boolean }
  /** The host's classes while the panel shows. */
  hostClass: string
}

export interface PanelOptions {
  /** A tab whose closing ends something that runs. */
  runs(id: string): boolean
  /** A tab left the strip: lets go of what it held. */
  release(id: string): void
  /** The owner opened the panel or brought a tab forward. */
  shown?(): void
}

const ASK_KEY = 'ttyl.panel.ask-before-closing'
/** Whether closing a terminal asks first: it does, until "Don't ask again". */
export const asksBeforeClosing = () => {
  try {
    return localStorage.getItem(ASK_KEY) !== 'no'
  } catch {
    return true
  }
}
export function setAsksBeforeClosing(on: boolean) {
  try {
    if (on) localStorage.removeItem(ASK_KEY)
    else localStorage.setItem(ASK_KEY, 'no')
  } catch {}
}

/** The keyboard's place before the panel took it, to give back when it closes. */
const inPanelEl = (el: Element | null) => !!el?.closest?.('.sub-panel')

export function useSidePanel(bridge: Bridge, scope: string, opts: PanelOptions): PanelControl {
  const [state, store] = usePanel(bridge, scope)
  const frame = usePanelFrame()
  const [asking, setAsking] = useState<string[] | null>(null)
  const [plus, setPlus] = useState(false)
  const from = useRef<HTMLElement | null>(null)
  const launchFocus = useRef(false)
  const o = useRef(opts)
  o.current = opts
  const runs = (id: string) => asksBeforeClosing() && o.current.runs(id)
  const remember = () => {
    const el = document.activeElement as HTMLElement | null
    if (!inPanelEl(el)) from.current = el && el !== document.body ? el : null
  }
  /** The panel is about to go with the keyboard in it: back to where it came from, else to the button that opens it. */
  const giveBack = () => {
    if (!inPanelEl(document.activeElement) || !frame.row.current?.contains(document.activeElement)) return
    const host = frame.row.current.closest('[data-box], .router-panel')
    const back = from.current?.isConnected ? from.current : host?.querySelector<HTMLElement>('.side-btn')
    setTimeout(() => back?.focus({ preventScroll: true }), 0)
  }
  const show = (id: string) => {
    if (!state.open) remember()
    o.current.shown?.()
    store.act((s) => showTab(s, id))
  }
  const hide = () => {
    giveBack()
    setAsking(null)
    setPlus(false)
    store.act(hidePanel)
  }
  const toggle = () => {
    if (state.open) return hide()
    remember()
    launchFocus.current = true
    o.current.shown?.()
    store.act(openPanel)
  }
  const closeNow = (ids: string[]) => {
    if (store.get().tabs.every((id) => ids.includes(id))) giveBack()
    // The tabs go first, so nothing draws what is being let go.
    store.act((s) => removeTabs(s, ids, (id) => parseSurfaceTab(id)?.kind !== 'terminal'))
    for (const id of ids) o.current.release(id)
  }
  const close = (ids: string[]) => {
    const here = ids.filter((id) => state.tabs.includes(id))
    if (!here.length) return
    if (here.some(runs)) return setAsking(here)
    closeNow(here)
  }
  const answer = (yes: boolean) => {
    const ids = asking
    setAsking(null)
    if (yes && ids) closeNow(ids)
  }
  // What it asked about ended on its own, or the panel closed.
  const stale = asking !== null && (!state.open || !asking.some((id) => state.tabs.includes(id)))
  useEffect(() => void (stale && setAsking(null)), [stale])
  return {
    bridge,
    scope,
    state,
    store,
    frame,
    showing: state.open ? state.active : null,
    show,
    hide,
    toggle,
    close,
    asking,
    answer,
    plus,
    setPlus,
    runs,
    launchFocus,
    hostClass: state.open ? ` has-panel dock-${frame.dock}${state.wide ? ' panel-wide' : ''}${frame.sheet && !state.wide ? ' panel-sheet' : ''}` : '',
  }
}

/** Whether the press came from a field that keeps what you type. */
const typingInto = (el: EventTarget | null) => !!(el as Element | null)?.closest?.('input, textarea, select, [contenteditable="true"]')

/**
 * The panel's keys, while its host has the keyboard (`on`). In the capture
 * phase, so a terminal with the keyboard doesn't swallow them first.
 */
export function usePanelKeys(p: PanelControl, on: boolean, act: { openTerm(): void; canReopen(id: string): boolean; onPick?(id: string): void }) {
  useEffect(() => {
    if (!on) return
    const onKey = (e: KeyboardEvent) => {
      if (terminalKeeps(e) || e.defaultPrevented) return
      const { state, store } = p
      const take = (run: () => void) => (e.preventDefault(), e.stopImmediatePropagation(), run())
      const el = e.target as Element | null
      // Another box's or the Captain's: the press belongs to the one it came from.
      const HOST = '[data-box], .router-panel'
      const at = el?.closest?.(HOST)
      if (at && at !== p.frame.row.current?.closest(HOST)) return
      const inThis = inPanelEl(el)
      const front = state.open ? state.active : null
      const step = keyIndex(e, 'box-tab')
      if (step >= 0 && state.open && state.tabs.length > 1) {
        take(() => {
          const at = state.tabs.indexOf(front ?? '')
          const next = state.tabs[(Math.max(at, 0) + (step === 1 ? state.tabs.length - 1 : 1)) % state.tabs.length]!
          p.show(next)
          act.onPick?.(next)
        })
      } else if (matches(e, 'panel-toggle')) take(() => e.repeat || p.toggle())
      else if (matches(e, 'panel-wide')) take(() => e.repeat || store.act(toggleWide))
      else if (matches(e, 'panel-reopen')) take(() => store.act((s) => reopenTab(s, act.canReopen)))
      else if (matches(e, 'box-terminal')) take(() => (state.open && !el?.closest?.('.xterm') ? p.setPlus(true) : act.openTerm()))
      else if (matches(e, 'terminal-close') && front && parseSurfaceTab(front)?.kind === 'terminal') take(() => p.close([front]))
      else if (inThis && matches(e, 'panel-tab-close')) take(() => (front === null ? p.hide() : p.close(state.selected.length ? [...state.selected] : [front])))
      else if (matches(e, 'panel-leave') && !e.repeat && inThis && !typingInto(el) && !p.plus && !p.asking && !el?.closest?.('.menu')) {
        if (state.selected.length) take(() => store.act((s) => ({ ...s, selected: [] })))
        else if (p.frame.sheet) take(p.hide)
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  })
}

// ---- its terminals ----------------------------------------------------------

/** A Terminal tab and the shell it holds, listed by ttyld under `scope` (#1086). */
export interface PanelTerms {
  /** ttyld answered with the list. */
  listed: boolean
  terms: TermView[]
  termOf(tab: string): TermView | null
  /** A new shell, in a tab of its own. */
  openTerm(): void
  /** A command, in a tab of its own. */
  runTerm(command: string, title: string): void
  /** Shows a term's tab, or the newest Terminal tab, and opens one if there is none. */
  showTerm(termId?: string): void
  /** Its tab closed: the shell ends. */
  endTerm(tab: string): void
  /** False after `/view term` from the input bar, which keeps the keyboard. */
  takesKeys: boolean
  setTakesKeys(on: boolean): void
}

const newTermTab = (s: PanelState) => nextSurfaceTab([...s.tabs], 'terminal')

export function usePanelTerms(bridge: Bridge, scope: string, store: PanelStore, state: PanelState): PanelTerms {
  const list = useTerms(bridge, scope)
  const terms = useMemo(() => list?.filter(inPanel) ?? [], [list])
  // The tab and its term are bound in lib/term-tabs.ts and remembered beside
  // the tabs, so closing the panel and opening it again comes back to the
  // same shell instead of starting a second one.
  const [termTabs, setTermTabs] = useState<TermTabs>(() => loadTermTabs(scope))
  const bound = useRef(termTabs)
  bound.current = termTabs
  useEffect(() => saveTermTabs(scope, termTabs), [scope, termTabs])
  // The tab waiting for the term it asked ttyld for, whichever answer comes
  // first: the POST's or the stream's `term` event.
  const claim = useRef<string | null>(null)
  // The terms the panel found already open: they keep to the header's view
  // switch until one is picked, instead of filling the panel with tabs.
  const seen = useRef<Set<string> | null>(null)
  const [takesKeys, setTakesKeys] = useState(true)
  // Terminal tabs against the terms ttyld has: a term the owner asked for
  // lands on the tab that asked, a term a mate or the CLI opened gets a tab of
  // its own (with a dot, until it is looked at), and a tab whose term is gone
  // closes.
  useEffect(() => {
    if (!list) return
    if (seen.current === null) seen.current = new Set(terms.map((x) => x.id))
    const next = reconcileTerms(bound.current, [...state.tabs], claim.current, terms, seen.current)
    claim.current = next.claim
    const same = Object.keys(next.bind).length === Object.keys(bound.current).length && Object.entries(next.bind).every(([k, v]) => bound.current[k] === v)
    if (!same) setTermTabs(next.bind)
    if (next.closed.length) store.apply((s) => dropTabs(s, next.closed))
    // A terminal you asked for yourself (`ttyl term` from the CLI) comes to
    // the front, opening the panel; one a mate opened waits behind its dot.
    for (const id of next.opened) store.apply((s) => (next.fresh.includes(id) ? addBehind(s, id) : showTab(s, id)))
  }, [list, terms, state.tabs, store])
  const start = (term: { kind: string; command?: string; title?: string }) => {
    const tab = newTermTab(store.get())
    claim.current = tab
    store.act((s) => showTab(s, tab))
    setTakesKeys(true)
    void bridge.api('POST', `${scopePath(scope)}/terms`, term).catch(() => {
      if (claim.current === tab) claim.current = null
      store.apply((s) => dropTabs(s, [tab]))
    })
  }
  const openTerm = () => start({ kind: 'shell' })
  const runTerm = (command: string, title: string) => start({ kind: 'run', command, title })
  const showTerm = (termId?: string) => {
    setTakesKeys(true)
    const { tabs } = store.get()
    const termTab = termId ? Object.keys(bound.current).find((tab) => bound.current[tab] === termId && tabs.includes(tab)) : null
    const tab = termTab ?? (termId ? null : tabs.filter((id) => parseSurfaceTab(id)?.kind === 'terminal').at(-1) ?? null)
    if (tab) return store.act((s) => showTab(s, tab))
    // A term with no tab: one the CLI opened as the list arrives, or the
    // shell this session already had. `/view term` shows that one rather
    // than opening another.
    const held = new Set(Object.values(bound.current))
    const free = termId ? terms.find((x) => x.id === termId) : [...terms].reverse().find((x) => x.kind === 'shell' && !held.has(x.id))
    if (!free) return openTerm()
    const made = newTermTab(store.get())
    setTermTabs((b) => ({ ...b, [made]: free.id }))
    bound.current = { ...bound.current, [made]: free.id }
    store.act((s) => showTab(s, made))
  }
  const endTerm = (tab: string) => {
    const held = bound.current[tab]
    if (claim.current === tab) claim.current = null
    if (!held) return
    setTermTabs(({ [tab]: _closed, ...rest }) => rest)
    void bridge.api('DELETE', `/v1/terms/${held}`).catch(() => {})
  }
  return { listed: list !== null, terms, termOf: (tab) => terms.find((x) => x.id === termTabs[tab]) ?? null, openTerm, runTerm, showTerm, endTerm, takesKeys, setTakesKeys }
}

/** Lets go of what a closed tab held: a terminal's shell, a browser's pages. */
export function releaseSurface(bridge: Bridge, scope: string, terms: Pick<PanelTerms, 'endTerm'>, id: string) {
  const kind = parseSurfaceTab(id)?.kind
  if (kind === 'browser') dropPages(bridge.pages, scope, id)
  if (kind === 'terminal') terms.endTerm(id)
}

// ---- its artifact tabs ------------------------------------------------------

export interface PanelArtifacts {
  tabOf(id: string): ArtifactTab
  setTab(id: string, next: SetStateAction<ArtifactTab>): void
  drafts: Record<string, ArtifactDraft>
  comments: Map<string, ArtifactComment[]>
  /** Opens its tab at the version named. */
  open(a: Pick<ArtifactRef, 'id' | 'version'>): void
}

/**
 * What each artifact tab shows: its version, the draft being written now
 * (#839) and its comments. `mates` are the ones whose drafts it follows; with
 * `follow`, a draft opens its tab on the first words, and when its version is
 * made the tab carries on as that artifact's. Without it, the panel is the
 * Captain's: every mate's work, opened only by hand.
 */
export function usePanelArtifacts(bridge: Bridge, mates: readonly string[], artifacts: Map<string, ArtifactView>, store: PanelStore, follow: boolean): PanelArtifacts {
  // A mate's chat counts the comments on all it published. The Captain's doesn't,
  // and a project can hold hundreds of docs, so there only the ones with a tab are read.
  const shown = store.get().tabs
  const docIds = useMemo(
    () => (follow ? [...artifacts.keys()] : shown.flatMap((id) => parseArtifactTab(id) ?? [])).filter((id) => artifacts.get(id)?.kind === 'doc'),
    [artifacts, shown, follow],
  )
  const comments = useArtifactComments(bridge, docIds)
  const [tabs, setTabs] = useState<Record<string, ArtifactTab>>({})
  const [drafts, setDrafts] = useState<Record<string, ArtifactDraft>>({})
  const draftKeys = useRef(new Map<string, string>())
  const now = useRef(artifacts)
  now.current = artifacts
  const mateKey = mates.join(' ')
  useEffect(() => {
    setDrafts({})
    draftKeys.current.clear()
    const offs = mateKey.split(' ').filter(Boolean).map((mate) =>
      onMateEvent(bridge, mate, (ev) => {
        if (ev.type !== 'artifact_draft') return
        const known = draftKeys.current.get(ev.id)
        const key = known ?? (ev.artifact ?? `draft:${ev.id}`)
        if (!follow && isProvisional(key)) return
        // Another call is already writing this artifact: its draft is the one shown.
        if (!known && [...draftKeys.current.values()].includes(key)) return
        if (!known && ev.end) return
        if (ev.end) {
          draftKeys.current.delete(ev.id)
          setDrafts((d) => {
            if (!(key in d)) return d
            const { [key]: _, ...rest } = d
            return rest
          })
          if (!isProvisional(key)) return
          const tab = artifactTabId(key)
          const real = ev.end === 'committed' ? ev.artifact : undefined
          // Its version is made: the tab carries on as that artifact's, in the same place.
          if (real) setTabs((t) => ({ ...t, [real]: t[real] ?? openAt(now.current.get(real)?.latest ?? 1) }))
          store.apply((s) => (real ? renameTab(s, tab, artifactTabId(real)) : dropTabs(s, [tab])))
          return
        }
        setDrafts((d) => {
          const next = applyDraft(d[key], ev)
          return next ? { ...d, [key]: next } : d
        })
        if (known) return
        draftKeys.current.set(ev.id, key)
        if (!follow) return
        // The first words: its tab opens, on the latest version, or on none yet.
        setTabs((t) => {
          const latest = now.current.get(key)?.latest
          return { ...t, [key]: latest ? reopen(t[key], latest, latest) : (t[key] ?? openAt(0)) }
        })
        store.reveal(artifactTabId(key))
      }),
    )
    return () => offs.forEach((off) => off())
  }, [bridge, mateKey, store, follow])
  // A new version moves a tab that was on the latest; one on an older version stays.
  useEffect(() => {
    setTabs((old) => {
      let changed = false
      const next: Record<string, ArtifactTab> = {}
      for (const [id, tab] of Object.entries(old)) {
        next[id] = onLatest(tab, artifacts.get(id)?.latest ?? tab.version)
        changed ||= next[id] !== tab
      }
      return changed ? next : old
    })
  }, [artifacts])
  const latestTab = useCallback((id: string) => openAt(now.current.get(id)?.latest ?? 0), [])
  return {
    tabOf: (id) => tabs[id] ?? latestTab(id),
    setTab: (id, next) => setTabs((t) => ({ ...t, [id]: typeof next === 'function' ? next(t[id] ?? latestTab(id)) : next })),
    drafts,
    comments,
    open: (a) => {
      setTabs((t) => ({ ...t, [a.id]: reopen(t[a.id], a.version, now.current.get(a.id)?.latest) }))
      store.act((s) => showTab(s, artifactTabId(a.id)))
    },
  }
}

/** Tabs "Reopen closed tab" can bring back: a surface, a pull request, a built-in view, an artifact still there. */
export const canReopen = (id: string, artifacts: Map<string, ArtifactView>, live: (id: string) => boolean) => {
  const art = parseArtifactTab(id)
  return art ? artifacts.has(art) : live(id)
}
