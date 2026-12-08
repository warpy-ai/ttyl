// The `+` menu's Plugins submenu: connected apps and added plugins, each
// with an on/off switch. The list, the search and where the submenu goes,
// kept apart from the view so they can be tested.

import type { ManageTab } from './bridge.ts'
import { SHARED } from './apps.ts'
import { pluginSummary } from './plugins.ts'
import type { IntegrationView, PluginView } from './types.ts'

export interface ToggleRow {
  kind: 'app' | 'plugin'
  /** Unique across both kinds: `app:linear`, `plugin:huddle`. */
  key: string
  /** The app's id or the plugin's name. */
  id: string
  name: string
  detail: string
  enabled: boolean
}

export function appRow(a: IntegrationView): ToggleRow {
  return { kind: 'app', key: `app:${a.id}`, id: a.id, name: a.name, detail: a.blurb, enabled: a.enabled !== false }
}

export function pluginRow(p: PluginView): ToggleRow {
  return { kind: 'plugin', key: `plugin:${p.name}`, id: p.name, name: p.name, detail: p.description || pluginSummary(p), enabled: p.enabled !== false }
}

const byName = (a: ToggleRow, b: ToggleRow) => a.name.localeCompare(b.name)

/** Whether a row matches what was typed: every word in its name, id or detail. */
export function matchesQuery(row: ToggleRow, query: string): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  const hay = `${row.name} ${row.id} ${row.detail}`.toLowerCase()
  return words.every((w) => hay.includes(w))
}

/** Connected apps (on or off) and every added plugin, sorted by name and filtered by the search. */
export function toggleSections(apps: IntegrationView[], plugins: PluginView[], query: string): { apps: ToggleRow[]; plugins: ToggleRow[] } {
  return {
    apps: apps.filter((a) => a.state === 'connected').map(appRow).filter((r) => matchesQuery(r, query)).sort(byName),
    plugins: plugins.map(pluginRow).filter((r) => matchesQuery(r, query)).sort(byName),
  }
}

/** The list with one row switched, for the optimistic update and its rollback. */
export function withEnabled<T extends IntegrationView | PluginView>(list: T[], row: ToggleRow, enabled: boolean): T[] {
  return list.map((x) => ('blurb' in x ? (row.kind === 'app' && x.id === row.id) : (row.kind === 'plugin' && x.name === row.id)) ? { ...x, enabled } : x)
}

/** Where a switch is sent. Apps are switched where Manage lists them: the shared connections. */
export function togglePath(row: ToggleRow): string {
  return row.kind === 'plugin'
    ? `/v1/plugins/${encodeURIComponent(row.id)}`
    : `/v1/integrations/${encodeURIComponent(row.id)}?profile=${encodeURIComponent(SHARED)}`
}

/** Manage's tab for the footer: Apps when there are only apps, Skills & plugins otherwise. */
export function manageTab(apps: IntegrationView[], plugins: PluginView[]): ManageTab {
  return !plugins.length && apps.some((a) => a.state === 'connected') ? 'apps' : 'skills'
}

export type SubmenuSide = 'right' | 'left' | 'above'

/**
 * Where the submenu goes beside the `+` menu (`anchor`, in window
 * coordinates): to its right, else to its left, else over it, always
 * inside the window. `left` is in window coordinates.
 */
export function placeSubmenu(
  anchor: { left: number; right: number },
  width: number,
  viewport: number,
  gap = 6,
  margin = 8,
): { side: SubmenuSide; left: number } {
  if (anchor.right + gap + width <= viewport - margin) return { side: 'right', left: anchor.right + gap }
  if (anchor.left - gap - width >= margin) return { side: 'left', left: anchor.left - gap - width }
  return { side: 'above', left: Math.max(margin, Math.min(anchor.left, viewport - margin - width)) }
}
