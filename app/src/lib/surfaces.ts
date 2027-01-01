// The side panel's tabs and surfaces (#762).
//
// A *surface* is something the "+" menu can open as a tab in the side panel:
// Browser, Terminal, Files, Diff, Pull request, Linked items. A surface is
// backed when `views/Box.tsx` passes the panel a backend for its kind
// (`SurfaceBackends`); one with no backend is greyed out in the menu.
//
// To add a surface (the Browser surface, #764, is the first):
//   1. give the panel a backend: `{ render: (tabId, visible) => <MyView /> }`
//      opens a tab `surface:<kind>` (a second one is `surface:<kind>:2`, and
//      so on) and draws your view in its body; `{ open: () => … }` runs your
//      own action instead, such as opening an existing tab.
//   2. `surfaceTabId(kind, n)` and `parseSurfaceTab(id)` are the tab ids, if
//      you need to open or find one yourself.
// Open tabs are remembered per panel (`loadPanel` / `savePanel`): a mate's id,
// or the Captain's `router.<n>` (lib/panel.ts).

import type { ReactNode } from 'react'
import { parsePullTab } from './pulls.ts'

export type SurfaceKind = 'browser' | 'terminal' | 'files' | 'studio' | 'diff' | 'pr' | 'linked'

/** The menu's order and each surface's key (the letter shown beside it). */
export const SURFACES: readonly { kind: SurfaceKind; key: string }[] = [
  { kind: 'browser', key: 'B' },
  { kind: 'terminal', key: 'T' },
  { kind: 'files', key: 'F' },
  { kind: 'studio', key: 'S' },
  { kind: 'diff', key: 'D' },
  { kind: 'pr', key: 'P' },
  { kind: 'linked', key: 'L' },
]

export interface SurfaceBackend {
  /** What a tab of it is called, when that isn't the surface's own name: the command a terminal runs. */
  name?(tabId: string): string | undefined
  /**
   * Draws the body of the tab `tabId` (`surface:<kind>[:n]`): a tab opens
   * for it. Every open surface tab is drawn and kept mounted; `visible`
   * says whether it is the one in front, and the panel hides the rest. A
   * surface that costs something off screen (a native page, a screencast)
   * pauses on `visible: false` instead of tearing down (#1086).
   */
  render?: (tabId: string, visible: boolean) => ReactNode
  /** Items for the panel’s “…” menu when this surface is in front. */
  menu?: (tabId: string, close: () => void) => ReactNode
  /** Runs instead of opening a tab of its own. */
  open?: () => void
}
export type SurfaceBackends = Partial<Record<SurfaceKind, SurfaceBackend>>

const PREFIX = 'surface:'

/** `surface:browser`, and `surface:browser:2` for the second one open. */
export const surfaceTabId = (kind: SurfaceKind, n = 1) => `${PREFIX}${kind}${n > 1 ? `:${n}` : ''}`

export function parseSurfaceTab(id: string): { kind: SurfaceKind; n: number } | null {
  if (!id.startsWith(PREFIX)) return null
  const [kind, n] = id.slice(PREFIX.length).split(':')
  if (!SURFACES.some((s) => s.kind === kind)) return null
  const num = n === undefined ? 1 : Number(n)
  return Number.isInteger(num) && num >= 1 ? { kind: kind as SurfaceKind, n: num } : null
}

/** The id for a new tab of `kind`: the first number no open tab uses. */
export function nextSurfaceTab(tabs: string[], kind: SurfaceKind): string {
  const used = new Set(tabs.map(parseSurfaceTab).filter((p) => p?.kind === kind).map((p) => p!.n))
  let n = 1
  while (used.has(n)) n++
  return surfaceTabId(kind, n)
}

/** Where the panel sits: beside the conversation, or under it. */
export type Dock = 'side' | 'bottom'

const KEY = (scope: string) => `ttyl.panel-tabs.${scope}`
const DOCK_KEY = 'ttyl.panel-dock'

/** Tabs whose content the panel can bring back on its own: the others (artifacts, subagents, helpers) need live state. */
export const persistable = (id: string) =>
  id === 'details' || id === 'artifacts' || id === 'crew' || id === 'journal' || parseSurfaceTab(id) != null || parsePullTab(id) != null

export interface SavedPanel {
  tabs: string[]
  /** The tab in front. */
  last: string | null
  open: boolean
}

/** Saves before #800 hold the Details, Artifacts and Crew tabs every panel
 * used to open with; read once, those drop, and they come back only when asked.
 * Version 2 kept Details outside the tabs. */
const VERSION = 3
const OLD_DEFAULTS = ['details', 'artifacts', 'crew']

export function loadPanel(scope: string): SavedPanel {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY(scope)) ?? 'null')
    const saved: string[] = Array.isArray(raw?.tabs) ? raw.tabs.filter((t: unknown): t is string => typeof t === 'string') : []
    const dropped = raw?.v === VERSION ? [] : raw?.v === 2 ? ['details'] : OLD_DEFAULTS
    const tabs = [...new Set(saved.filter((t) => !dropped.includes(t) && persistable(t)))]
    const last = typeof raw?.last === 'string' && tabs.includes(raw.last) ? raw.last : null
    return { tabs, last, open: raw?.open === true }
  } catch {
    return { tabs: [], last: null, open: false }
  }
}

export function savePanel(scope: string, s: { tabs: readonly string[]; active: string | null; open: boolean }) {
  try {
    const tabs = s.tabs.filter(persistable)
    const last = s.active && tabs.includes(s.active) ? s.active : null
    localStorage.setItem(KEY(scope), JSON.stringify({ v: VERSION, tabs, last, open: s.open && tabs.length > 0 }))
  } catch {}
}

export function loadDock(): Dock {
  try {
    return localStorage.getItem(DOCK_KEY) === 'bottom' ? 'bottom' : 'side'
  } catch {
    return 'side'
  }
}

export function saveDock(d: Dock) {
  try {
    localStorage.setItem(DOCK_KEY, d)
  } catch {}
}
