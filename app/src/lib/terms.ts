// The terminals a mate session owns, live: ttyld's list, kept up to date by
// the mate's `term` and `term_closed` events. The side panel draws each one
// as a Terminal tab (lib/term-tabs.ts, views/TerminalSurface.tsx) and the
// box header's view switch lists them. `scope` is a mate's id or the
// Captain's (lib/scope.ts).

import { useEffect, useState } from 'react'
import type { Bridge } from './bridge.ts'
import type { TermView } from './types.ts'
import { onMateEvent } from './mateEvents.ts'
import { scopePath } from './scope.ts'

/** The session's terminals, live; null until the first list arrives. */
export function useTerms(bridge: Bridge, scope: string): TermView[] | null {
  const [terms, setTerms] = useState<TermView[] | null>(null)
  useEffect(() => {
    let live = true
    bridge.api<TermView[]>('GET', `${scopePath(scope)}/terms`).then(
      (ts) => live && setTerms(Array.isArray(ts) ? ts : []),
      () => live && setTerms([]),
    )
    const off = onMateEvent(bridge, scope, (ev) => {
      if (ev.type === 'term') {
        setTerms((ts) => ts && (ts.some((x) => x.id === ev.term.id) ? ts.map((x) => (x.id === ev.term.id ? ev.term : x)) : [...ts, ev.term]))
      } else if (ev.type === 'term_closed') {
        setTerms((ts) => ts && ts.filter((x) => x.id !== ev.id))
      }
    })
    return () => {
      live = false
      off()
    }
  }, [bridge, scope])
  return terms
}
