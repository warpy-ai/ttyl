// The router's side panel state, per workspace (#767): whether it is open and
// which tab it is on. One window keeps one entry for each workspace it has
// opened it in, so switching workspaces doesn't carry the panel along.

import type { SideTab } from '../components/RouterSide.tsx'

export type SideState = { open: boolean; tab: SideTab }
export type SideMap = Record<number, SideState>

export const SIDE_KEY = 'ttyl.router.side'
const TABS: readonly string[] = ['details', 'artifacts', 'crew']

/** The stored map. The old key held '1' or '0' for the whole window: that is every workspace's start until it picks its own. */
export function readSides(raw: string | null): { all: boolean; map: SideMap } {
  if (raw === '1' || raw === '0') return { all: raw === '1', map: {} }
  const map: SideMap = {}
  let all = false
  try {
    const o = JSON.parse(raw ?? '{}') as Record<string, { open?: unknown; tab?: unknown }>
    all = (o['*'] as unknown) === true
    for (const [k, v] of Object.entries(o)) {
      const n = Number(k)
      if (Number.isInteger(n) && v && typeof v === 'object') map[n] = { open: v.open === true, tab: TABS.includes(v.tab as string) ? (v.tab as SideTab) : 'details' }
    }
  } catch {}
  return { all, map }
}

export const sideOf = (s: { all: boolean; map: SideMap }, workspace: number): SideState => s.map[workspace] ?? { open: s.all, tab: 'details' }

export function withSide(s: { all: boolean; map: SideMap }, workspace: number, patch: Partial<SideState>) {
  return { all: s.all, map: { ...s.map, [workspace]: { ...sideOf(s, workspace), ...patch } } }
}

/** What is stored: the map, and under `*` the start for workspaces not in it. */
export const writeSides = (s: { all: boolean; map: SideMap }) => JSON.stringify({ '*': s.all, ...s.map })
