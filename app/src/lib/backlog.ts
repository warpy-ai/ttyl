// Picking up a backlog session (docs/PROJECTS-PHASE-5.md, 5.4): Mod+K "Pick
// up from the backlog…" lists the project's backlog, newest first, with
// each session's agent and age, typed to filter; ⏎ opens the project's
// roster, and the mate you pick carries the session on.

import { useEffect, useMemo, useRef, useState } from 'react'
import type { Shell } from './bridge.ts'
import { agentView } from './agents.ts'
import { ago } from './inbox.ts'
import type { PaletteAction } from './palette.ts'
import type { RosterRow } from './project.ts'
import { statusLabel } from './status.ts'
import { hint } from './keys.ts'
import { label } from './store.ts'
import type { MateView, SessionView } from './types.ts'
import { t } from './i18n/index.ts'

/** Each project's backlog as last read, so a list opened later (the box's switcher) shows at once. */
const lastRead = new WeakMap<object, Map<number, SessionView[]>>()
const readOf = (bridge: object) => lastRead.get(bridge) ?? lastRead.set(bridge, new Map()).get(bridge)!

/** Project `n`'s backlog, newest first, kept current. */
export function useBacklog(bridge: Pick<Shell, 'api' | 'onEvent'>, n: number): SessionView[] {
  const [list, setRead] = useState<SessionView[]>(() => readOf(bridge).get(n) ?? [])
  useEffect(() => {
    const read = readOf(bridge)
    const setList = (f: (l: SessionView[]) => SessionView[]) => setRead((l) => (read.set(n, f(l)), read.get(n)!))
    setRead(read.get(n) ?? [])
    let live = true
    /** Sessions the stream told of while the list was on its way: what it said is newer. */
    const told = new Set<string>()
    const off = bridge.onEvent((ev) => {
      if (ev.type !== 'session') return
      told.add(ev.session.id)
      setList((l) => mergeBacklog(l, ev.session, n))
    })
    bridge
      .api<SessionView[]>('GET', `/v1/workspaces/${n}/sessions?state=backlog&limit=500`)
      .then((got) => live && setList((l) => got.filter((s) => !told.has(s.id)).reduce((acc, s) => mergeBacklog(acc, s, n), l)))
      .catch(() => {})
    return () => {
      live = false
      off()
    }
  }, [bridge, n])
  return list
}

/**
 * How many sessions each of projects `ns` has in its backlog, kept current.
 * A project is read the first time it is asked for (a tab's count, its
 * hover card).
 */
export function useBacklogCounts(bridge: Pick<Shell, 'api' | 'onEvent'>, ns: readonly number[]): ReadonlyMap<number, number> {
  // Each project's backlog, by session id.
  const [ids, setIds] = useState<ReadonlyMap<number, ReadonlySet<string>>>(new Map())
  const asked = useRef(new Set<number>())
  // The projects whose list is on its way, each with the sessions the stream told of meanwhile: what it said is newer.
  const reading = useRef(new Map<number, Set<string>>())
  useEffect(
    () =>
      bridge.onEvent((ev) => {
        if (ev.type !== 'session') return
        for (const told of reading.current.values()) told.add(ev.session.id)
        setIds((m) => {
          let next = m
          for (const [n, set] of m) {
            const after = tally(set, ev.session, n)
            if (after !== set) next = new Map(next).set(n, after)
          }
          return next
        })
      }),
    [bridge],
  )
  useEffect(() => {
    for (const n of ns) {
      if (asked.current.has(n)) continue
      asked.current.add(n)
      const told = new Set<string>()
      reading.current.set(n, told)
      setIds((m) => (m.has(n) ? m : new Map(m).set(n, new Set())))
      bridge.api<SessionView[]>('GET', `/v1/workspaces/${n}/sessions?state=backlog&limit=500`).then(
        (got) => {
          reading.current.delete(n)
          setIds((m) => {
            const set = m.get(n) ?? new Set<string>()
            const after = got.filter((s) => !told.has(s.id)).reduce((acc, s) => tally(acc, s, n), set)
            return after === set ? m : new Map(m).set(n, after)
          })
        },
        () => (reading.current.delete(n), asked.current.delete(n)),
      )
    }
  }, [bridge, ns.join()])
  return useMemo(() => new Map([...ids].map(([n, set]) => [n, set.size])), [ids])
}

/** Backlog ids `ids` with `s` in them while it is in project `n`'s backlog: the same set when that changes nothing. */
function tally(ids: ReadonlySet<string>, s: SessionView, n: number): ReadonlySet<string> {
  const inIt = s.state === 'backlog' && (s.workspace ?? 1) === n
  if (inIt === ids.has(s.id)) return ids
  const next = new Set(ids)
  if (inIt) next.add(s.id)
  else next.delete(s.id)
  return next
}

/** The backlog with `s` in it while it is in project `n`'s backlog, and out once a mate has it. Newest first. */
export function mergeBacklog(list: SessionView[], s: SessionView, n: number): SessionView[] {
  const rest = list.filter((x) => x.id !== s.id)
  if (s.state !== 'backlog' || (s.workspace ?? 1) !== n) return rest.length === list.length ? list : rest
  return [s, ...rest].sort((a, b) => b.updated_at - a.updated_at)
}

/** Mod+K's list: the backlog only, newest first, each with its agent and how long ago it last ran. */
export function backlogActions(list: SessionView[], now: number, pick: (s: SessionView) => void): PaletteAction[] {
  return list
    .filter((s) => s.state === 'backlog')
    .sort((a, b) => b.updated_at - a.updated_at)
    .map((s) => {
      const agent = s.imported?.agent ?? s.agent
      return {
        id: `backlog:${s.id}`,
        group: 'Mates' as const,
        label: s.title,
        hint: t('{agent} · {age}', { agent: agentView(agent)?.label ?? agent, age: ago(s.imported?.last_active ?? s.updated_at, now) }),
        run: () => pick(s),
      }
    })
}

/** The mates that can pick `s` up: its project's roster (lib/project.ts), by Mod key or name. */
export function pickupActions(roster: readonly RosterRow[], give: (s: SessionView, c: MateView) => void, s: SessionView): PaletteAction[] {
  return roster.map(({ mate: c, key }) => ({
    id: `pickup:${c.id}`,
    group: 'Mates' as const,
    label: label(c),
    hint: c.role ?? statusLabel(c.status),
    keys: key ? hint('pick', key - 1) : undefined,
    run: () => give(s, c),
  }))
}

/** Mate `c` picks `s` up; the answer is the session, now `c`'s. */
export function pickUp(bridge: Pick<Shell, 'api'>, s: SessionView, c: MateView): Promise<SessionView> {
  return bridge.api<SessionView>('POST', `/v1/sessions/${s.id}/pickup`, { mate_id: c.id })
}
