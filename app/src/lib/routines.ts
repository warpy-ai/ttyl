// Routines by workspace (docs/ROUTINES.md): every routine belongs to one
// workspace and runs in the mate with its name there. Older ttyld builds
// leave `workspace` out of a routine; those count where ttyld's migration
// will put them. The pure parts are tested; `useRoutines` shares one live
// list across every box and panel that shows routines.

import { useEffect, useState } from 'react'
import type { Shell } from './bridge.ts'
import { describe, isGithub, until } from './schedule.ts'
import { t } from './i18n/index.ts'
import type { MateView, RoutineView } from './types.ts'

type Named = Pick<MateView, 'number' | 'name' | 'workspace' | 'parent'>

/**
 * The workspace a routine belongs to: its own, or for an unscoped one, the
 * workspace of the lowest-numbered open mate with its name, else 1 (the
 * migration in docs/ROUTINES.md).
 */
export function routineWorkspace(r: Pick<RoutineView, 'mate' | 'workspace'>, mates: readonly Named[]): number {
  if (r.workspace != null) return r.workspace
  const named = mates.filter((m) => !m.parent && m.name === r.mate).sort((a, b) => a.number - b.number)[0]
  return named?.workspace ?? 1
}

/** Mate `m`'s enabled routines: its name, in its workspace. */
export function routinesOf(list: readonly RoutineView[], m: Named, mates: readonly Named[]): RoutineView[] {
  if (!m.name || m.parent) return []
  const ws = m.workspace ?? 1
  return list.filter((r) => r.enabled && r.mate === m.name && routineWorkspace(r, mates) === ws)
}

/** Routines grouped by workspace, lowest first; each group by mate, then by when it was made. */
export function byWorkspace(list: readonly RoutineView[], mates: readonly Named[]): [number, RoutineView[]][] {
  const groups = new Map<number, RoutineView[]>()
  for (const r of list) {
    const n = routineWorkspace(r, mates)
    groups.set(n, [...(groups.get(n) ?? []), r])
  }
  return [...groups.entries()]
    .sort(([a], [b]) => a - b)
    .map(([n, rs]) => [n, [...rs].sort((a, b) => a.mate.localeCompare(b.mate) || a.created_at - b.created_at)])
}

/** The names a workspace's routine can target: its open mates, by number. */
export function mateNames(mates: readonly Named[], workspace: number): string[] {
  return [
    ...new Set(
      mates
        .filter((m) => !m.parent && m.name && (m.workspace ?? 1) === workspace)
        .sort((a, b) => a.number - b.number)
        .map((m) => m.name!),
    ),
  ]
}

/** The open mate a routine for `name` in `workspace` would run in, if any. */
export function openMate<M extends Named>(mates: readonly M[], name: string, workspace: number): M | undefined {
  const n = name.trim()
  return n ? mates.find((m) => !m.parent && m.name === n && (m.workspace ?? 1) === workspace) : undefined
}

/** One line per routine for the mate marker's hover: "Weekdays at 08:00 · next tomorrow 08:00". */
export function nextRunLines(list: readonly RoutineView[], now: number): string {
  const soonest = [...list].sort((a, b) => (a.next_run_at ?? Infinity) - (b.next_run_at ?? Infinity))
  return soonest
    .map((r) => `${describe(r.schedule)} · ${isGithub(r.schedule) ? t('on GitHub events') : t('next {when}', { when: until(r.next_run_at, now) })}`)
    .join('\n')
}

/** Applies a `routine` or `routine_deleted` event to a list. */
export function mergeRoutine(list: readonly RoutineView[], ev: { type: 'routine'; routine: RoutineView } | { type: 'routine_deleted'; id: string }): RoutineView[] {
  if (ev.type === 'routine_deleted') return list.filter((r) => r.id !== ev.id)
  return list.some((r) => r.id === ev.routine.id) ? list.map((r) => (r.id === ev.routine.id ? ev.routine : r)) : [...list, ev.routine]
}

interface Shared {
  list: RoutineView[] | null
  subs: Set<(l: RoutineView[]) => void>
  off: (() => void) | null
}
const shared = new WeakMap<Shell, Shared>()

/**
 * Every routine, kept current, loaded once per bridge however many boxes
 * ask; null until the first load. It reloads when ttyld comes back.
 */
export function useRoutines(bridge: Shell): RoutineView[] | null {
  let s = shared.get(bridge)
  if (!s) shared.set(bridge, (s = { list: null, subs: new Set(), off: null }))
  const [list, setList] = useState<RoutineView[] | null>(s.list)
  useEffect(() => {
    const st = shared.get(bridge)!
    const publish = (l: RoutineView[]) => {
      st.list = l
      for (const f of st.subs) f(l)
    }
    if (!st.off) {
      const load = () => bridge.api<RoutineView[]>('GET', '/v1/routines').then(publish, () => {})
      load()
      const offEvent = bridge.onEvent((ev) => {
        if (ev.type === 'routine' || ev.type === 'routine_deleted') publish(mergeRoutine(st.list ?? [], ev))
      })
      const offConn = bridge.onConnection((up) => void (up && load()))
      st.off = () => (offEvent(), offConn())
    }
    st.subs.add(setList)
    if (st.list) setList(st.list)
    return () => {
      st.subs.delete(setList)
      if (!st.subs.size) {
        st.off?.()
        st.off = null
      }
    }
  }, [bridge])
  return list
}
