// A project as the keyboard sees it (docs/PROJECTS-PHASE-6.md, "The data
// shape"). The roster's order gives each mate its Mod key, so the workspace
// row's hints, Mod+1–Mod+9, Mod+K and the roster pickers agree on which key reaches
// which mate.

import { useEffect, useRef, useState } from 'react'
import type { Shell } from './bridge.ts'
import { guestIn, projectName, shownLead } from './roster.ts'
import type { MateView, SessionView, WorkspaceView } from './types.ts'

export interface RosterRow {
  mate: MateView
  /** 1–9: its Mod key in this project; null past the ninth. */
  key: number | null
  lead: boolean
  /** A global mate invited in. */
  guest: boolean
  /** Its current session, when that is one of this project's (`projectModel` fills it in). */
  session: SessionView | null
}

/**
 * Project `n`'s roster in key order: the lead, then the project's own mates
 * by number, then invited guests by number. Helpers are left out, and so are
 * archived mates, which aren't in `mates` (`GET /v1/mates` lists open ones).
 * `pick` is the lead the owner picked (`WorkspaceView.lead`). `retired` is
 * the lead the router chat stands in for while Crew is on
 * (`WorkspaceView.retired_lead`, #578): it is left out, and nobody leads.
 */
export function projectRoster(n: number, pick: string | null | undefined, mates: readonly MateView[], retired?: string | null): RosterRow[] {
  const lead = shownLead(n, pick, mates, retired)
  const byNumber = (a: MateView, b: MateView) => a.number - b.number
  const rest = mates.filter((m) => !m.parent && m !== lead && !(retired && m.id === retired))
  const order = [
    ...(lead ? [lead] : []),
    ...rest.filter((m) => (m.workspace ?? 1) === n).sort(byNumber),
    ...rest.filter((m) => guestIn(m, n)).sort(byNumber),
  ]
  return order.map((mate, i) => ({ mate, key: i < 9 ? i + 1 : null, lead: mate === lead, guest: guestIn(mate, n), session: null }))
}

/** The mate on Mod+`key` in a roster. */
export function mateOnKey(rows: readonly RosterRow[], key: number): MateView | undefined {
  return rows.find((r) => r.key === key)?.mate
}

/** A mate's key in a roster, or null. */
export function keyOf(rows: readonly RosterRow[], id: string): number | null {
  return rows.find((r) => r.mate.id === id)?.key ?? null
}

/** A project as its view shows it (docs/PROJECTS-PHASE-6.md, 6.3). */
export interface ProjectModel {
  n: number
  name: string
  /** Its folders: sessions start in the first. */
  dirs: string[]
  /** Own mates, then invited guests; the lead first. */
  roster: RosterRow[]
  /** State `backlog`, newest last activity first. */
  backlog: SessionView[]
  /** Every other state, newest first. */
  sessions: SessionView[]
}

/** When a session last ran: outside ttyl, for one an import brought in. */
export const lastActive = (s: SessionView) => s.imported?.last_active ?? s.updated_at

/**
 * Project `w.n` from what the app holds: its workspace, the open mates, its
 * backlog (`useBacklog`) and the pages of its other sessions loaded so far
 * (`useProjectSessions`). Each list keeps only its own state and project.
 */
export function projectModel(
  w: Pick<WorkspaceView, 'n' | 'name' | 'lead' | 'dirs' | 'dir'> & Partial<Pick<WorkspaceView, 'retired_lead'>>,
  mates: readonly MateView[],
  backlog: readonly SessionView[],
  sessions: readonly SessionView[],
): ProjectModel {
  const here = (s: SessionView) => (s.workspace ?? 1) === w.n
  const others = sessions.filter((s) => here(s) && s.state !== 'backlog').sort((a, b) => b.updated_at - a.updated_at)
  const byId = new Map(others.map((s) => [s.id, s]))
  return {
    n: w.n,
    name: w.name || projectName(w.n),
    dirs: w.dirs ?? (w.dir ? [w.dir] : []),
    roster: projectRoster(w.n, w.lead, mates, w.retired_lead).map((r) => ({ ...r, session: (r.mate.session && byId.get(r.mate.session)) || null })),
    backlog: backlog.filter((s) => here(s) && s.state === 'backlog').sort((a, b) => lastActive(b) - lastActive(a)),
    sessions: others,
  }
}

/** Whether every word typed is in one of `fields`, ignoring case. */
export function matchesQuery(query: string, ...fields: (string | null | undefined)[]): boolean {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length) return true
  const all = fields.filter(Boolean).join(' ').toLowerCase()
  return words.every((w) => all.includes(w))
}

/** Project `n`'s sessions out of the backlog with `s` in them, newest first; out once it is in the backlog or another project. */
export function mergeOthers(list: SessionView[], s: SessionView, n: number): SessionView[] {
  const rest = list.filter((x) => x.id !== s.id)
  if (s.state === 'backlog' || (s.workspace ?? 1) !== n) return rest.length === list.length ? list : rest
  return [s, ...rest].sort((a, b) => b.updated_at - a.updated_at)
}

/** How many sessions one `GET /v1/workspaces/{n}/sessions` asks for. */
export const SESSIONS_PAGE = 100

/** One project's paging: the oldest `updated_at` seen, and the sessions the stream told of meanwhile. */
type Paging = { before: number; busy: boolean; live: boolean; told: Set<string> }

/**
 * Project `n`'s sessions out of the backlog, newest first, kept current.
 * The first page comes at once; `loadMore` asks for the next with
 * `?before=` the oldest one seen, as the column scrolls.
 */
export function useProjectSessions(bridge: Pick<Shell, 'api' | 'onEvent'>, n: number): { sessions: SessionView[]; more: boolean; loadMore(): void } {
  const [list, setList] = useState<SessionView[]>([])
  const [more, setMore] = useState(false)
  /** This project's paging; a new project starts a new one, and the old one's answers go nowhere. */
  const page = useRef<Paging>({ before: Infinity, busy: false, live: false, told: new Set() })
  const load = () => {
    const at = page.current
    if (at.busy || !at.live) return
    at.busy = true
    const before = Number.isFinite(at.before) ? `&before=${at.before}` : ''
    bridge
      .api<SessionView[]>('GET', `/v1/workspaces/${n}/sessions?limit=${SESSIONS_PAGE}${before}`)
      .then((got) => {
        if (!at.live) return
        at.busy = false
        at.before = Math.min(at.before, ...got.map((s) => s.updated_at))
        setMore(got.length === SESSIONS_PAGE)
        // What the stream told of while the page was on its way is newer.
        setList((l) => got.filter((s) => !at.told.has(s.id)).reduce((acc, s) => mergeOthers(acc, s, n), l))
      })
      .catch(() => void (at.busy = false))
  }
  useEffect(() => {
    const at: Paging = { before: Infinity, busy: false, live: true, told: new Set() }
    page.current = at
    setList([])
    setMore(false)
    const off = bridge.onEvent((ev) => {
      if (ev.type !== 'session') return
      at.told.add(ev.session.id)
      setList((l) => mergeOthers(l, ev.session, n))
    })
    load()
    return () => {
      at.live = false
      off()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bridge, n])
  return { sessions: list, more, loadMore: () => void (more && load()) }
}
