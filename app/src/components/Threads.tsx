// The Project home's Threads tab (H2; frame H3): the project's sessions by
// what they need from you, Waiting on you first. A row opens its mate's box,
// resuming a finished session there first. The model is lib/threads.ts.

import { useEffect, useState } from 'react'
import type { Bridge } from '../lib/bridge.ts'
import { hostTag, offlineLine, useHosts } from '../lib/hosts.ts'
import { ago } from '../lib/inbox.ts'
import { keyLabel } from '../lib/keys.ts'
import { askSummary } from '../lib/panel-status.ts'
import { useProjectSessions } from '../lib/project.ts'
import type { DaemonState } from '../lib/store.ts'
import { THREAD_GROUPS, threadGroupName, threadsOf, toneWord, type Thread } from '../lib/threads.ts'
import { t } from '../lib/i18n/index.ts'
import { Tile } from './Tile.tsx'

/** Earlier threads shown before "Show more": the rest wait a click. */
const EARLIER = 8

export function Threads({ bridge, state, workspace }: { bridge: Bridge; state: DaemonState; workspace: number }) {
  const { sessions, more, loadMore } = useProjectSessions(bridge, workspace)
  const hosts = useHosts(bridge)
  const [now, setNow] = useState(Date.now)
  const [earlier, setEarlier] = useState(EARLIER)
  const [error, setError] = useState<string | null>(null)
  // Ages move on a minute at a time.
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(id)
  }, [])
  const groups = threadsOf(state.mates, sessions, workspace, now, (m) => {
    const ask = m.status === 'ask' ? state.approvals.find((a) => a.mate_id === m.id) : undefined
    return ask ? askSummary(ask) : offlineLine(hosts, m, now)
  })

  const open = async (th: Thread) => {
    const m = th.mate
    if (!m) return setError(t('No open mate holds “{title}”.', { title: th.title }))
    try {
      if (th.session && m.session !== th.session.id) await bridge.api('POST', `/v1/mates/${m.id}/sessions/${th.session.id}/resume`)
      await bridge.hideCrew()
      bridge.setTarget([{ kind: 'mate', id: m.id }])
      await bridge.openBox(m.id, { focus: true })
    } catch (e) {
      setError(String((e as Error).message ?? e))
    }
  }

  const total = THREAD_GROUPS.reduce((n, g) => n + groups[g].length, 0)
  return (
    <div className="threads">
      {error && (
        <p className="threads-error" role="alert">
          {error}
        </p>
      )}
      {total === 0 && <p className="dim threads-empty">{t('No threads yet. Ask the Captain, or press {key} to start a mate.', { key: keyLabel('Mod+1') })}</p>}
      {THREAD_GROUPS.map((g) => {
        const rows = groups[g]
        if (!rows.length) return null
        const shown = g === 'earlier' ? rows.slice(0, earlier) : rows
        const hidden = rows.length - shown.length
        return (
          <section key={g} className={`threads-group ${g}`} aria-label={threadGroupName(g)}>
            <h3 className="threads-head">
              {threadGroupName(g)} <span className="dim">{rows.length}</span>
            </h3>
            {shown.map((th) => (
              <button key={th.id} type="button" className="thread-row" data-row onClick={() => void open(th)}>
                <span className="thread-face">{th.mate && <Tile mate={th.mate} n={workspace} emoji={false} host={hostTag(hosts, th.mate)} />}</span>
                <span className="thread-text">
                  <span className="thread-title">{th.title}</span>
                  <span className="thread-line dim">{th.line}</span>
                </span>
                <span className={`thread-chip ${th.tone}`}>{toneWord(th.tone)}</span>
                <span className="thread-age dim mono">{ago(th.at, now)}</span>
              </button>
            ))}
            {g === 'earlier' && (hidden > 0 || more) && (
              <button type="button" className="link threads-more" onClick={() => (hidden > 0 ? setEarlier((n) => n + 20) : loadMore())}>
                {hidden > 0 ? t('Show {n} more', { n: Math.min(hidden, 20) }) : t('Load older')}
              </button>
            )}
          </section>
        )
      })}
    </div>
  )
}
