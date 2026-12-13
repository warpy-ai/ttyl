// A project's roster in the app (docs/PROJECTS-PHASE-3.md, 3.3 and 3.4):
// its own mates plus the global mates the owner invited in. ttyld decides
// membership with `Record::in_roster` and the lead with `roster::lead`
// (docs/PROJECTS-PHASE-4.md, 4.1); these are the same rules, so the
// workspace row, Mod+K and the mate menu agree on who is where and who leads.

import type { Shell } from './bridge.ts'
import type { MateView } from './types.ts'
import { label } from './store.ts'
import { t } from './i18n/index.ts'

type Member = Pick<MateView, 'workspace' | 'invited'>

/** Whether the mate is in workspace `n`'s roster: its own, or invited in. */
export function inRoster(m: Member, n: number): boolean {
  return (m.workspace ?? 1) === n || !!m.invited?.includes(n)
}

/** Whether it is a guest in `n`: invited in, so it can be removed from there. */
export function guestIn(m: Member, n: number): boolean {
  return (m.workspace ?? 1) !== n && !!m.invited?.includes(n)
}

/** Whether it can be invited into `n`: a global mate not in that roster yet. */
export function canInvite(m: Member & Pick<MateView, 'global'>, n: number): boolean {
  return !!m.global && !inRoster(m, n)
}

/**
 * Workspace `n`'s lead: `pick`, the mate the owner picked
 * (`WorkspaceView.lead`), while it is open and in the roster; else the
 * project's first mate, its own open mate created first, helpers and
 * guests aside.
 */
export function leadOf<M extends Member & Pick<MateView, 'id' | 'number' | 'created_at' | 'parent'>>(n: number, pick: string | null | undefined, mates: readonly M[]): M | undefined {
  const picked = pick ? mates.find((m) => m.id === pick && !m.parent && inRoster(m, n)) : undefined
  if (picked) return picked
  return mates.filter((m) => !m.parent && (m.workspace ?? 1) === n).sort((a, b) => a.created_at - b.created_at || a.number - b.number)[0]
}

/**
 * The lead the app shows for workspace `n`: `leadOf`, unless it is
 * `retired`, the lead the router chat stands in for while Crew is on
 * (`WorkspaceView.retired_lead`, #578). Then nobody leads there.
 */
export function shownLead<M extends Member & Pick<MateView, 'id' | 'number' | 'created_at' | 'parent'>>(n: number, pick: string | null | undefined, mates: readonly M[], retired?: string | null): M | undefined {
  const lead = leadOf(n, pick, mates)
  return lead && retired && lead.id === retired ? undefined : lead
}

/**
 * Each workspace's roster, by workspace number: its own mates by number,
 * then the global mates invited in by number. Helpers aren't in any.
 */
export function rosters(mates: MateView[]): Map<number, MateView[]> {
  const own = new Map<number, MateView[]>()
  const guests = new Map<number, MateView[]>()
  const add = (to: Map<number, MateView[]>, n: number, m: MateView) => to.set(n, [...(to.get(n) ?? []), m])
  for (const m of [...mates].filter((x) => !x.parent).sort((a, b) => a.number - b.number)) {
    add(own, m.workspace ?? 1, m)
    for (const n of m.invited ?? []) if (n !== (m.workspace ?? 1)) add(guests, n, m)
  }
  const ns = [...new Set([...own.keys(), ...guests.keys()])].sort((a, b) => a - b)
  return new Map(ns.map((n) => [n, [...(own.get(n) ?? []), ...(guests.get(n) ?? [])]]))
}

/** How a project reads in a sentence: its name, else "workspace 2". */
export function projectName(n: number, names?: ReadonlyMap<number, string | null>): string {
  return names?.get(n) || t('workspace {n}', { n })
}

/** Which memory folder to open: a mate's own, or a project's. */
export type MemoryOf = { mate: string } | { workspace: number }

/**
 * The roster's calls, for Mod+K and the mate menu. Each resolves to a line
 * for the owner, or throws ttyld's refusal (a name the project already
 * has, a mate still working there).
 */
export function rosterCalls(bridge: Shell, names?: ReadonlyMap<number, string | null>) {
  const project = (n: number) => projectName(n, names)
  return {
    async makeGlobal(m: MateView): Promise<string> {
      await bridge.api('PATCH', `/v1/mates/${m.id}`, { global: true })
      return t('{name} is global: invite it into any project.', { name: label(m) })
    },
    async invite(m: MateView, n: number): Promise<string> {
      await bridge.api('POST', `/v1/workspaces/${n}/roster`, { mate_id: m.id })
      return t('{name} joined {project}.', { name: label(m), project: project(n) })
    },
    async uninvite(m: MateView, n: number): Promise<string> {
      await bridge.api('DELETE', `/v1/workspaces/${n}/roster/${m.id}`)
      return t('{name} left {project}. Its sessions there are kept.', { name: label(m), project: project(n) })
    },
    async makeLead(m: MateView, n: number): Promise<string> {
      await bridge.api('PATCH', `/v1/workspaces/${n}`, { lead: m.id })
      return t('{name} leads {project} now.', { name: label(m), project: project(n) })
    },
    /** A new session in project `n`: `clear` with a workspace. */
    async startIn(m: MateView, n: number): Promise<string> {
      await bridge.api('POST', `/v1/mates/${m.id}/clear`, { workspace: n })
      return t('{name} saved its session and started a new one in {project}.', { name: label(m), project: project(n) })
    },
  }
}
