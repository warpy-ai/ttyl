// Picking up a backlog session (docs/PROJECTS-PHASE-5.md, 5.4): ⌘K "Pick
// up from the backlog…" lists the project's backlog, newest first, with
// each session's agent and age, typed to filter; ⏎ opens the project's
// roster, and the mate you pick carries the session on.

import { useEffect, useState } from 'react'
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

/** The backlog with `s` in it while it is in project `n`'s backlog, and out once a mate has it. Newest first. */
export function mergeBacklog(list: SessionView[], s: SessionView, n: number): SessionView[] {
  const rest = list.filter((x) => x.id !== s.id)
  if (s.state !== 'backlog' || (s.workspace ?? 1) !== n) return rest.length === list.length ? list : rest
  return [s, ...rest].sort((a, b) => b.updated_at - a.updated_at)
}

/** ⌘K's list: the backlog only, newest first, each with its agent and how long ago it last ran. */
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

/** The mates that can pick `s` up: its project's roster (lib/project.ts), by ⌘ key or name. */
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
