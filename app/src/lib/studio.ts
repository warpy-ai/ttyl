// Studio (site/src/docs/content/studio.md): the games in a mate's folders or the project's,
// each from a studio.json that names its art, screens, docs and commands.
// ttyld reads them; a mate's `studio` tool opens one thing in its panel.

import { useEffect, useSyncExternalStore } from 'react'
import type { Bridge } from './bridge.ts'
import { panelStore } from './panel.ts'
import { scopePath } from './scope.ts'
import { surfaceTabId } from './surfaces.ts'

export interface StudioItem {
  id: string
  name: string
  /** The heading it is listed under: `art`, `screen`, `doc`, or the game's own word. */
  kind: string
  /** `root/rest`, as the tree routes take it. */
  path: string
  note?: string | null
}

export interface StudioCommand {
  name: string
  run: string
  note?: string | null
}

export interface StudioGame {
  path: string
  /** The folder on ttyld's host: its commands run there. */
  abs?: string | null
  name: string
  items: StudioItem[]
  commands: StudioCommand[]
  /** Why its studio.json can't be read. */
  problem?: string | null
}

export interface StudioView {
  games: StudioGame[]
}

export const fetchStudio = (bridge: Pick<Bridge, 'api'>, scope: string) => bridge.api<StudioView>('GET', `${scopePath(scope)}/studio`)

/** A game's items under their headings, in the order the file first names each. */
export function byKind(items: readonly StudioItem[]): [string, StudioItem[]][] {
  const out = new Map<string, StudioItem[]>()
  for (const i of items) out.set(i.kind, [...(out.get(i.kind) ?? []), i])
  return [...out]
}

const quote = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`

/** The line a terminal runs: the command, in its game's folder. */
export const commandLine = (game: Pick<StudioGame, 'abs'>, c: Pick<StudioCommand, 'run'>) => (game.abs ? `cd ${quote(game.abs)} && ${c.run}` : c.run)

// ---- what each panel's Studio shows -----------------------------------------

export interface StudioState {
  /** The file in the viewer, `root/rest`. */
  path: string | null
  /** What the mate said when it opened that file. */
  note: string | null
  /** Goes up each time a mate opens something: the same path may hold new art. */
  seq: number
}

const KEY = (scope: string) => `ttyl.studio.${scope}`

class StudioStore {
  private state: StudioState
  private listeners = new Set<() => void>()
  constructor(private scope: string) {
    let path: string | null = null
    try {
      path = localStorage.getItem(KEY(scope))
    } catch {}
    this.state = { path, note: null, seq: 0 }
  }
  get = () => this.state
  on = (cb: () => void) => {
    this.listeners.add(cb)
    return () => void this.listeners.delete(cb)
  }
  private set(next: StudioState) {
    this.state = next
    try {
      if (next.path) localStorage.setItem(KEY(this.scope), next.path)
    } catch {}
    for (const cb of [...this.listeners]) cb()
  }
  /** The owner picked it: the mate's note was for another look. */
  pick(path: string) {
    if (path !== this.state.path) this.set({ ...this.state, path, note: null })
  }
  /** A mate opened it. */
  opened(path: string, note: string | null) {
    this.set({ path, note, seq: this.state.seq + 1 })
  }
  /** Reads the files again. */
  reload() {
    this.set({ ...this.state, seq: this.state.seq + 1 })
  }
}

/** Per window, as the panels are (lib/panel.ts). */
const stores = new WeakMap<object, Map<string, StudioStore>>()

export function studioStore(owner: object, scope: string): StudioStore {
  let all = stores.get(owner)
  if (!all) stores.set(owner, (all = new Map()))
  let store = all.get(scope)
  if (!store) all.set(scope, (store = new StudioStore(scope)))
  return store
}

export function useStudio(owner: object, scope: string): [StudioState, StudioStore] {
  const store = studioStore(owner, scope)
  return [useSyncExternalStore(store.on, store.get, store.get), store]
}

/** Shows what a mate opens with its `studio` tool in that mate's panel, where the panel's own rule says whether it comes forward. */
export function useStudioOpens(bridge: Bridge) {
  useEffect(
    () =>
      bridge.onEvent((ev) => {
        if (ev.type !== 'studio_open') return
        studioStore(bridge, ev.mate_id).opened(ev.path, ev.note ?? null)
        panelStore(bridge, ev.mate_id).reveal(surfaceTabId('studio'))
      }),
    [bridge],
  )
}
