// The Hosts panel (docs/HOSTS.md, "Hosts panel"): the fleet above the input
// bar, like the inbox but grouped by machine. Each host with its load, and
// under it the mates it runs; picking one addresses it. Moving a mate onto
// another host by dragging comes with phase 8 (#421).

import { useEffect } from 'react'
import { Tile } from '../components/Tile.tsx'
import { clock, fleet, hostTag, loadShare, modeLabel, offlineLine, type Hosts } from '../lib/hosts.ts'
import { label } from '../lib/store.ts'
import { statusLabel } from '../lib/status.ts'
import type { MateView } from '../lib/types.ts'
import { t, tn } from '../lib/i18n/index.ts'

export function HostsPanel({ hosts, mates, now, onPick, onClose, onSettings }: { hosts: Hosts; mates: MateView[]; now: number; onPick(m: MateView): void; onClose(): void; onSettings(): void }) {
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && (e.preventDefault(), e.stopPropagation(), onClose())
    window.addEventListener('keydown', esc, true)
    return () => window.removeEventListener('keydown', esc, true)
  }, [onClose])
  const groups = fleet(hosts, mates)
  return (
    <div className="inbox hosts-fleet glass" role="dialog" aria-label={t('Hosts')}>
      <div className="ib-list">
        {groups.map((g) => {
          const v = g.view
          const share = loadShare(v)
          return (
            <section key={g.id || 'here'} className={`fleet-host${g.online ? '' : ' offline'}`} aria-label={g.name}>
              <header className="fleet-head">
                <span className={`host-dot${g.online ? ' on' : ''}`} aria-hidden />
                <b>{g.name}</b>
                {v && (
                  <span className="host-load wide" title={t('{n} of {max} mates', { n: v.mates, max: v.max_mates })}>
                    <span style={{ width: `${Math.round(share * 100)}%` }} />
                  </span>
                )}
                <span className="dim mono">
                  {v ? `${v.mates}/${v.max_mates}` : tn(g.mates.length, '{n} mate', '{n} mates')}
                </span>
                {v && <span className="dim">{modeLabel(v.mode)}</span>}
                {!g.online && <span className="dim">{g.peer?.last_seen_at ? t('offline since {time}', { time: clock(g.peer.last_seen_at, now) }) : t('offline')}</span>}
              </header>
              {g.mates.length === 0 ? (
                <div className="fleet-empty dim">{t('No mates here yet.')}</div>
              ) : (
                g.mates.map((m) => (
                  <div key={m.id} className={`ib-row${m.status === 'unreachable' ? ' offline' : ''}`} role="button" tabIndex={-1} onMouseDown={(e) => (e.preventDefault(), onPick(m))}>
                    <span className="ib-icon">
                      <Tile mate={m} emoji={false} host={hostTag(hosts, m)} />
                    </span>
                    <span className="ib-text">
                      <span className="ib-who">
                        <span className="mono">#{m.number}</span> <b>{m.name ?? t('unnamed')}</b>
                        <span className="ib-ws mono">{t('ws {n}', { n: m.workspace ?? 1 })}</span>
                      </span>
                      <span className="ib-line">{offlineLine(hosts, m, now) ?? m.status_note ?? m.host_reason ?? statusLabel(m.status)}</span>
                    </span>
                    <span className="ib-age mono" title={label(m)}>
                      {statusLabel(m.status)}
                    </span>
                  </div>
                ))
              )}
            </section>
          )
        })}
      </div>
      <div className="fleet-foot dim">
        <button className="link" onMouseDown={(e) => (e.preventDefault(), onSettings())}>
          {t('Settings › Hosts')}
        </button>
        <span>{t('Esc closes')}</span>
      </div>
    </div>
  )
}
