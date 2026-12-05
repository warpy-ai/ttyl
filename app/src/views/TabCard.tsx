// A workspace tab's hover card (docs/DESIGN.md, "Workspaces"): the
// workspace's number, name and counts, then one row per mate in roster
// order with its state, a quiet tag and its key. Holding Mod opens the
// current tab's, to show each mate's key.

import { MateStatus } from '../components/MateStatus.tsx'
import { Tile } from '../components/Tile.tsx'
import { t, tn } from '../lib/i18n/index.ts'
import { hint } from '../lib/keys.ts'
import { guestIn, projectName } from '../lib/roster.ts'
import { statusLabel } from '../lib/status.ts'
import { ago } from '../lib/store.ts'
import type { MateView } from '../lib/types.ts'

interface Props {
  n: number
  name: string
  /** In roster order: the lead first. */
  mates: readonly MateView[]
  lead: string | undefined
  /** Each mate's Mod key, in the current workspace only. */
  keys: ReadonlyMap<string, number | null>
  backlog: number
  names: ReadonlyMap<number, string>
  style: React.CSSProperties
}

export function TabCard({ n, name, mates, lead, keys, backlog, names, style }: Props) {
  const tag = (c: MateView) =>
    c.id === lead ? t('lead') : guestIn(c, n) ? t('guest from {project}', { project: projectName(c.workspace ?? 1, names) }) : c.global ? t('global') : null
  return (
    <div className="tab-card" style={style} role="tooltip">
      <div className="head">
        <span className="num mono">{n}</span>
        {name}
        <span className="sub">
          {tn(mates.length, '{n} mate', '{n} mates')}
          {backlog > 0 && ` · ${t('{n} in the backlog', { n: backlog })}`}
        </span>
      </div>
      {mates.map((c) => {
        const key = keys.get(c.id)
        return (
          <div key={c.id} className="row">
            <Tile mate={c} n={n} emoji={false} />
            <div className="text">
              <div className="line">
                <span className="what">
                  <span className="num mono">#{c.number}</span> {c.name ?? t('unnamed')} · <span className={`state ${c.status}`}>{statusLabel(c.status)}</span>
                  {c.asleep && ` · ${t('asleep')}`} · {ago(c.status_since)}
                </span>
                {tag(c) && <span className="tag">{tag(c)}</span>}
              </div>
              {c.status === 'running' || c.status === 'stalled' ? <MateStatus mate={c} className="mate-status" /> : c.status_note && <div className="note">{c.status_note}</div>}
            </div>
            {key && <kbd>{hint('mate', key - 1)}</kbd>}
          </div>
        )
      })}
      {mates.length === 0 && (
        <div className="empty">
          <b>{t('No mates yet.')}</b> {backlog > 0 ? tn(backlog, '{n} session in the backlog.', '{n} sessions in the backlog.') : t('Nothing in the backlog.')}
        </div>
      )}
      <div className="foot">
        {mates.length ? t('Click to show its boxes · {key} finds it by name', { key: hint('palette')! }) : t('Click to show it · {key} finds it by name', { key: hint('palette')! })}
      </div>
    </div>
  )
}
