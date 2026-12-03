// A project as the keyboard sees it (docs/PROJECTS-PHASE-6.md, "The data
// shape"). The roster's order gives each mate its ⌘ key, so the workspace
// row's hints, ⌘1–⌘9, ⌘K and the roster pickers agree on which key reaches
// which mate.

import { guestIn, leadOf } from './roster.ts'
import type { MateView } from './types.ts'

export interface RosterRow {
  mate: MateView
  /** 1–9: its ⌘ key in this project; null past the ninth. */
  key: number | null
  lead: boolean
  /** A global mate invited in. */
  guest: boolean
}

/**
 * Project `n`'s roster in key order: the lead, then the project's own mates
 * by number, then invited guests by number. Helpers are left out, and so are
 * archived mates, which aren't in `mates` (`GET /v1/mates` lists open ones).
 * `pick` is the lead the owner picked (`WorkspaceView.lead`).
 */
export function projectRoster(n: number, pick: string | null | undefined, mates: readonly MateView[]): RosterRow[] {
  const lead = leadOf(n, pick, mates)
  const byNumber = (a: MateView, b: MateView) => a.number - b.number
  const rest = mates.filter((m) => !m.parent && m !== lead)
  const order = [
    ...(lead ? [lead] : []),
    ...rest.filter((m) => (m.workspace ?? 1) === n).sort(byNumber),
    ...rest.filter((m) => guestIn(m, n)).sort(byNumber),
  ]
  return order.map((mate, i) => ({ mate, key: i < 9 ? i + 1 : null, lead: mate === lead, guest: guestIn(mate, n) }))
}

/** The mate on ⌘`key` in a roster. */
export function mateOnKey(rows: readonly RosterRow[], key: number): MateView | undefined {
  return rows.find((r) => r.key === key)?.mate
}

/** A mate's key in a roster, or null. */
export function keyOf(rows: readonly RosterRow[], id: string): number | null {
  return rows.find((r) => r.mate.id === id)?.key ?? null
}
