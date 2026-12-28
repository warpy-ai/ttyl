// Which ttyld term each Terminal tab of the side panel owns (#1086).
//
// A Terminal tab (`surface:terminal[:n]`, lib/surfaces.ts) holds one term.
// The tab asks for it, ttyld opens it, and the two are bound here so that
// closing the panel and opening it again comes back to the same shell
// instead of starting a second one. Closing the *tab* closes the term.
//
// The binding is remembered per mate, beside the panel's tabs, and never
// crosses mates or workspaces (`ttyl.term-tabs.<mate>`).
//
// A term that turns up while the app watches and has no tab — a dev server
// a mate started, an `nvim` from the CLI — gets one, with a dot while it has
// not been looked at. A term the owner asked for from a tab lands on that
// tab (`claim`), whichever arrives first, the POST's answer or the stream's
// `term` event. Terms that were already there when the box opened (`seen`)
// keep to the header's view switch until one is picked: an old shell should
// not fill the panel with tabs.

import type { TermView } from './types.ts'
import { nextSurfaceTab, parseSurfaceTab } from './surfaces.ts'

/** Tab id (`surface:terminal[:n]`) to term id. */
export type TermTabs = Record<string, string>

const KEY = (mate: string) => `ttyl.term-tabs.${mate}`

export function loadTermTabs(mate: string): TermTabs {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(KEY(mate)) ?? 'null')
    if (!raw || typeof raw !== 'object') return {}
    const out: TermTabs = {}
    for (const [tab, term] of Object.entries(raw as Record<string, unknown>)) {
      if (typeof term === 'string' && parseSurfaceTab(tab)?.kind === 'terminal') out[tab] = term
    }
    return out
  } catch {
    return {}
  }
}

export function saveTermTabs(mate: string, bind: TermTabs) {
  try {
    localStorage.setItem(KEY(mate), JSON.stringify(bind))
  } catch {}
}

/** A term the panel shows as a Terminal tab: an agent's sign-in shows in the chat instead. */
export const inPanel = (x: TermView) => x.kind !== 'login'

export interface Reconciled {
  bind: TermTabs
  tabs: string[]
  /** The tab waiting for a term the owner asked for, once it has one. */
  claim: string | null
  /** Tabs opened for a term that turned up on its own. */
  opened: string[]
  /** Of those, the ones a mate opened: they wear a dot until looked at. */
  fresh: string[]
  /** Tabs whose term is gone: they close. */
  closed: string[]
}

/**
 * The panel's Terminal tabs against the terms ttyld has:
 * - a binding whose term is gone closes its tab;
 * - the term the owner asked for lands on the tab that claimed one;
 * - any other term with no tab gets one, with a dot when a mate opened it.
 */
export function reconcileTerms(
  bind: TermTabs,
  tabs: string[],
  claim: string | null,
  terms: TermView[],
  /** Terms the box found already open: they get no tab of their own. */
  seen: ReadonlySet<string> = new Set(),
): Reconciled {
  const live = terms.filter(inPanel)
  const byId = new Set(live.map((x) => x.id))
  const next: TermTabs = {}
  const closed: string[] = []
  for (const [tab, term] of Object.entries(bind)) {
    if (!tabs.includes(tab)) continue
    if (byId.has(term)) next[tab] = term
    else closed.push(tab)
  }
  let out = tabs.filter((id) => !closed.includes(id))
  const bound = new Set(Object.values(next))
  const opened: string[] = []
  const fresh: string[] = []
  let left = claim && out.includes(claim) && !next[claim] ? claim : null
  for (const term of live) {
    if (bound.has(term.id)) continue
    // A shell that was already there never answers a claim: the tab asked
    // ttyld for one of its own, and the new term is the one it waits for.
    if (seen.has(term.id)) continue
    if (left && term.opened_by === 'owner') {
      next[left] = term.id
      left = null
      continue
    }
    const tab = nextSurfaceTab(out, 'terminal')
    out = [...out, tab]
    next[tab] = term.id
    opened.push(tab)
    if (term.opened_by !== 'owner') fresh.push(tab)
  }
  return { bind: next, tabs: out, claim: left, opened, fresh, closed }
}
