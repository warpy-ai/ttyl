// A project's routing history (`GET /v1/workspaces/{n}/routes`): each
// message you sent to the project and who got it, newest first, kept
// current as the router decides and you undo or reassign.

import { useEffect, useRef, useState } from 'react'
import type { Shell } from './bridge.ts'
import { t } from './i18n/index.ts'
import type { RouteLogEntry, RouteRule, RouteView } from './types.ts'

/** The log with route `r` changed in it. A route it doesn't have yet, from a new send, asks for a reload. */
export function withRoute(log: RouteLogEntry[], r: RouteView): { log: RouteLogEntry[]; reload: boolean } {
  if (!r.id) return { log, reload: false }
  const i = log.findIndex((e) => e.route.id === r.id)
  if (i < 0) return { log, reload: true }
  return { log: log.map((e, j) => (j === i ? { ...e, route: r } : e)), reload: false }
}

/** How a route found its mate, in a word or two. */
export function ruleLabel(rule: RouteRule): string {
  switch (rule) {
    case 'mention':
      return t('mention')
    case 'leading':
      return t('named first')
    case 'sticky':
      return t('sticky')
    case 'box':
      return t('from its box')
    case 'new':
      return t('new mate')
    case 'only_mate':
      return t('only mate')
    case 'router':
      return t('captain')
    case 'lead':
      return t('lead')
    case 'last_used':
      return t('last used')
    case 'owner':
      return t('you reassigned')
    case 'handoff':
      return t('handoff')
    case 'import':
      return t('import')
    default:
      return t('unknown')
  }
}

/** Project `n`'s routing history, newest first. */
export function useRouteLog(bridge: Shell, n: number, limit = 200): RouteLogEntry[] {
  const [log, setLog] = useState<RouteLogEntry[]>([])
  const current = useRef(log)
  const setShown = (l: RouteLogEntry[]) => {
    current.current = l
    setLog(l)
  }
  useEffect(() => {
    let live = true
    let pending: ReturnType<typeof setTimeout> | undefined
    const load = () =>
      bridge
        .api<RouteLogEntry[]>('GET', `/v1/workspaces/${n}/routes?limit=${limit}`)
        .then((l) => live && setShown(Array.isArray(l) ? l : []))
        .catch(() => {})
    // Several sends in a burst load once.
    const reloadSoon = () => {
      clearTimeout(pending)
      pending = setTimeout(load, 300)
    }
    void load()
    const off = bridge.onEvent((ev) => {
      const r = ev.type === 'route' ? ev.route : ev.type === 'message' ? ev.message.route : undefined
      if (!r || (r.workspace != null && r.workspace !== n)) return
      // Not in a setLog updater, which StrictMode runs twice.
      const next = withRoute(current.current, r)
      setShown(next.log)
      if (next.reload) reloadSoon()
    })
    return () => {
      live = false
      clearTimeout(pending)
      off()
    }
  }, [bridge, n, limit])
  return log
}
