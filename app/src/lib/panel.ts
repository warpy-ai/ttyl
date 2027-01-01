// The side panel's rules, and where its state lives.
//
// A mate's box and the Captain open the same side panel
// (components/SidePanelShell.tsx). This file says what each action does to its
// tabs as plain functions, so they can be tested without a browser, and keeps
// one state per panel: a mate's id, or `router.<n>` for the Captain of
// workspace `n`. Closing the panel hides it and keeps its tabs; closing the
// last tab closes the panel; with no tabs it shows the launcher.

import { useSyncExternalStore } from 'react'
import { loadPanel, savePanel } from './surfaces.ts'

export interface PanelState {
  open: boolean
  tabs: readonly string[]
  /** The tab in front, kept while the panel is hidden; null with no tabs. */
  active: string | null
  /** Over the whole conversation. */
  wide: boolean
  /** Tabs picked together with Shift-click, to drag or close as one. */
  selected: readonly string[]
  /** Closed tabs, newest last, for "Reopen closed tab". */
  closed: readonly string[]
  /** Tabs that came up on their own and have not been looked at. */
  fresh: readonly string[]
}

export const EMPTY_PANEL: PanelState = { open: false, tabs: [], active: null, wide: false, selected: [], closed: [], fresh: [] }

/** How many closed tabs are remembered. */
const CLOSED_MAX = 20

const without = (list: readonly string[], ids: ReadonlySet<string>) => (list.some((x) => ids.has(x)) ? list.filter((x) => !ids.has(x)) : list)

/** Opens the panel on `id`, adding its tab at the end if it has none. */
export function showTab(s: PanelState, id: string): PanelState {
  return {
    ...s,
    open: true,
    tabs: s.tabs.includes(id) ? s.tabs : [...s.tabs, id],
    active: id,
    selected: [],
    closed: without(s.closed, new Set([id])),
    fresh: without(s.fresh, new Set([id])),
  }
}

/** Adds `id` behind the tab in front, with a dot until it is looked at. */
export function addBehind(s: PanelState, id: string, dot = true): PanelState {
  if (s.tabs.includes(id)) return s
  return { ...s, tabs: [...s.tabs, id], active: s.active ?? id, fresh: dot && s.active !== null ? [...s.fresh, id] : s.fresh }
}

/** Hides the panel and keeps its tabs. It comes back at its normal size. */
export const hidePanel = (s: PanelState): PanelState => (s.open || s.wide ? { ...s, open: false, wide: false, selected: [] } : s)

export const openPanel = (s: PanelState): PanelState => (s.open ? s : { ...s, open: true, fresh: s.active ? without(s.fresh, new Set([s.active])) : s.fresh })

/** Over the whole conversation, or back. A hidden panel opens straight to it. */
export const toggleWide = (s: PanelState): PanelState => (s.open ? { ...s, wide: !s.wide } : { ...openPanel(s), wide: true })

/**
 * Takes `ids` off the strip. When the tab in front goes, the one that now sits
 * in its place comes up, or the last one; with none left the panel closes.
 * `remember` picks the ones "Reopen closed tab" can bring back.
 */
export function removeTabs(s: PanelState, ids: Iterable<string>, remember: (id: string) => boolean = () => true): PanelState {
  const gone = new Set([...ids].filter((id) => s.tabs.includes(id)))
  if (gone.size === 0) return s
  const tabs = s.tabs.filter((id) => !gone.has(id))
  let active = s.active
  if (active !== null && gone.has(active)) {
    const before = s.tabs.slice(0, s.tabs.indexOf(active)).filter((id) => !gone.has(id)).length
    active = tabs[Math.min(before, tabs.length - 1)] ?? null
  }
  return {
    open: s.open && tabs.length > 0,
    tabs,
    active,
    wide: s.wide && tabs.length > 0,
    selected: without(s.selected, gone),
    closed: [...without(s.closed, gone), ...s.tabs.filter((id) => gone.has(id) && remember(id))].slice(-CLOSED_MAX),
    fresh: without(s.fresh, active === null ? gone : new Set([...gone, active])),
  }
}

/** A tab that left on its own (a shell that ended, a helper that closed) is not one to bring back. */
export const dropTabs = (s: PanelState, ids: Iterable<string>) => removeTabs(s, ids, () => false)

/** The tabs "Close others" closes. */
export const othersOf = (tabs: readonly string[], id: string) => tabs.filter((x) => x !== id)

/** The tabs "Close to the right" closes. */
export const rightOf = (tabs: readonly string[], id: string) => (tabs.includes(id) ? tabs.slice(tabs.indexOf(id) + 1) : [])

/** Every tab from one to the other, whichever comes first. */
export function rangeOf(tabs: readonly string[], from: string, to: string): string[] {
  const a = tabs.indexOf(from)
  const b = tabs.indexOf(to)
  if (a < 0 || b < 0) return b < 0 ? [] : [to]
  return tabs.slice(Math.min(a, b), Math.max(a, b) + 1)
}

/** Shift-click: picks from the tab in front to `id`. */
export const selectTo = (s: PanelState, id: string): PanelState => {
  const selected = rangeOf(s.tabs, s.active ?? id, id)
  return { ...s, selected: selected.length > 1 ? selected : [] }
}

/**
 * Moves `ids`, kept together and in order, onto `target`: after it when they
 * come from its left, before it when they come from its right.
 */
export function moveTabs(tabs: readonly string[], ids: readonly string[], target: string): readonly string[] {
  const block = tabs.filter((id) => ids.includes(id))
  if (block.length === 0 || block.includes(target) || !tabs.includes(target)) return tabs
  const rightwards = tabs.indexOf(block[0]!) < tabs.indexOf(target)
  const rest = tabs.filter((id) => !block.includes(id))
  const at = rest.indexOf(target) + (rightwards ? 1 : 0)
  return [...rest.slice(0, at), ...block, ...rest.slice(at)]
}

/** One tab becomes another in the same place: a draft whose artifact was made. */
export function renameTab(s: PanelState, from: string, to: string): PanelState {
  if (!s.tabs.includes(from)) return s
  if (s.tabs.includes(to)) {
    const next = dropTabs(s, [from])
    return s.active === from ? { ...next, open: s.open, active: to } : next
  }
  const swap = (id: string) => (id === from ? to : id)
  return { ...s, tabs: s.tabs.map(swap), active: s.active === from ? to : s.active, selected: s.selected.map(swap), fresh: s.fresh.map(swap) }
}

/** Brings back the tab closed last that `can` still be opened. */
export function reopenTab(s: PanelState, can: (id: string) => boolean = () => true): PanelState {
  const id = [...s.closed].reverse().find((x) => !s.tabs.includes(x) && can(x))
  return id === undefined ? s : showTab(s, id)
}

// ---- width ------------------------------------------------------------------

export const PANEL_DEFAULT = 540
export const PANEL_MIN = 360
/** What the conversation beside the panel keeps. */
export const MAIN_MIN = 360
/** The most of the row the panel takes by dragging. */
const PANEL_SHARE = 0.7

/** `w` kept to what a row this wide allows. */
export const clampPanel = (w: number, row: number): number => Math.round(Math.max(PANEL_MIN, Math.min(w, row * PANEL_SHARE, row - MAIN_MIN)))

/** A row with no room for both: the panel lies over the conversation. */
export const isSheet = (row: number): boolean => row > 0 && row < PANEL_MIN + MAIN_MIN

/** The panel's width as a sheet. */
export const sheetWidth = (row: number): number => Math.round(Math.min(row * 0.88, 448))

// ---- the store --------------------------------------------------------------

export type PanelStep = (s: PanelState) => PanelState

export class PanelStore {
  private state: PanelState
  private listeners = new Set<() => void>()
  /** The owner did something to the panel since the agent's turn began. */
  private acted = false

  constructor(readonly scope: string) {
    const saved = loadPanel(scope)
    this.state = { ...EMPTY_PANEL, tabs: saved.tabs, active: saved.last ?? saved.tabs[0] ?? null, open: saved.open && saved.tabs.length > 0 }
  }

  get = (): PanelState => this.state
  on = (cb: () => void) => {
    this.listeners.add(cb)
    return () => void this.listeners.delete(cb)
  }

  /** A change the app makes on its own: a shell that ended, a tab that left. */
  apply(step: PanelStep) {
    const next = step(this.state)
    if (next === this.state) return
    this.state = next
    savePanel(this.scope, next)
    for (const cb of [...this.listeners]) cb()
  }

  /** What the owner did. */
  act(step: PanelStep) {
    this.acted = true
    this.apply(step)
  }

  /** An agent's turn began: it may bring one of its tabs forward again. */
  turnBegan() {
    this.acted = false
  }

  /**
   * An agent has something to show. It comes to the front, unless the owner
   * used the panel during this turn: then it waits behind, with a dot.
   */
  reveal(id: string) {
    if (this.acted && this.state.tabs.length > 0) this.apply((s) => (s.tabs.includes(id) ? s : addBehind(s, id)))
    else this.apply((s) => (s.open && s.active === id ? s : showTab(s, id)))
  }
}

/** Per window, so two windows (and two tests) never share one. */
const stores = new WeakMap<object, Map<string, PanelStore>>()

export function panelStore(owner: object, scope: string): PanelStore {
  let all = stores.get(owner)
  if (!all) stores.set(owner, (all = new Map()))
  let store = all.get(scope)
  if (!store) all.set(scope, (store = new PanelStore(scope)))
  return store
}

/** The panel's state, live. */
export function usePanel(owner: object, scope: string): [PanelState, PanelStore] {
  const store = panelStore(owner, scope)
  return [useSyncExternalStore(store.on, store.get, store.get), store]
}
