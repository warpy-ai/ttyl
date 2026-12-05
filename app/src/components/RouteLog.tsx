// A project's routing history (views/Project.tsx, "Routing"): every message
// you sent to the project, newest first, with who got it and how. ↑↓ move,
// ⏎ opens the mate's box, typing filters by what you sent or who got it.

import { useEffect, useRef, useState } from 'react'
import type { Bridge } from '../lib/bridge.ts'
import { t } from '../lib/i18n/index.ts'
import { ago } from '../lib/inbox.ts'
import { matchesQuery } from '../lib/project.ts'
import { ruleLabel, useRouteLog } from '../lib/routelog.ts'
import { routedTo, routeLine } from '../lib/routing.ts'

/** `onOpen` shows a mate's box as the sheet's other rows do: the sheet closes and the input bar addresses it. */
export function RouteLog({
  bridge,
  n,
  nameOf,
  now,
  onOpen,
}: {
  bridge: Bridge
  n: number
  nameOf(id: string): string
  now: number
  onOpen(mateId: string): void
}) {
  const log = useRouteLog(bridge, n)
  const [query, setQuery] = useState('')
  const [at, setAt] = useState(0)
  const list = useRef<HTMLUListElement>(null)
  const rows = log.filter((e) => {
    const to = routedTo(e.route)
    return matchesQuery(query, e.sent, to ? nameOf(to) : undefined, routeLine(e.route, nameOf))
  })
  const cursor = Math.min(at, Math.max(0, rows.length - 1))
  useEffect(() => {
    list.current?.querySelector('.cursor')?.scrollIntoView({ block: 'nearest' })
  }, [cursor])

  const open = (i: number) => {
    const to = rows[i] && routedTo(rows[i]!.route)
    if (to) onOpen(to)
  }
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') (e.preventDefault(), setAt(Math.max(0, Math.min(cursor + 1, rows.length - 1))))
    else if (e.key === 'ArrowUp') (e.preventDefault(), setAt(Math.max(cursor - 1, 0)))
    else if (e.key === 'Enter') (e.preventDefault(), open(cursor))
  }

  return (
    <section className="project-col route-log on" aria-label={t('Routing history')}>
      <div className="project-head">
        <span>{t('Routing history')}</span>
        <span className="mono">{log.length}</span>
      </div>
      <input
        className="project-find"
        autoFocus
        value={query}
        placeholder={t('Filter by message or mate')}
        aria-label={t('Filter the routing history')}
        onChange={(e) => (setQuery(e.target.value), setAt(0))}
        onKeyDown={onKeyDown}
      />
      <ul className="project-rows" ref={list} role="listbox">
        {rows.length === 0 && <li className="project-empty dim">{log.length ? t('Nothing matches.') : t('Nothing sent to this project yet.')}</li>}
        {rows.map((e, i) => {
          const to = routedTo(e.route)
          return (
            <li
              key={e.route.id ?? `${e.created_at}-${i}`}
              role="option"
              aria-selected={i === cursor}
              className={`project-row route-row${i === cursor ? ' cursor' : ''} ${e.route.state ?? ''}`}
              onMouseEnter={() => setAt(i)}
              onClick={() => open(i)}
            >
              <span className="tx">
                <span className="line1">
                  {/* Plain text only: what you sent is shown as written. */}
                  <b title={e.sent}>{e.sent || t('(no message)')}</b>
                </span>
                <small className={to ? undefined : 'dim'}>{routeLine(e.route, nameOf)}</small>
              </span>
              <span className="tag" title={e.agent ? `${e.agent}${e.model ? ` · ${e.model}` : ''}` : undefined}>
                {ruleLabel(e.route.rule)}
                {e.call_ms != null ? ` · ${(e.call_ms / 1000).toFixed(1)}s` : ''}
              </span>
              <span className="mono dim when">{ago(e.created_at, now)}</span>
            </li>
          )
        })}
      </ul>
    </section>
  )
}
