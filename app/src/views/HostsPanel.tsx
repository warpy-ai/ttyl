// The Hosts panel (docs/HOSTS.md, "Hosts panel"): the fleet above the input
// bar, like the inbox but grouped by machine. Each host with its load, and
// under it the mates it runs; picking one addresses it, and dragging a mate
// onto another online host moves it there (#421).

import { useEffect, useState } from 'react'
import { Tile } from '../components/Tile.tsx'
import { clock, fleet, hostTag, loadShare, modeLabel, offlineLine, type FleetHost, type Hosts } from '../lib/hosts.ts'
import { label } from '../lib/store.ts'
import { statusLabel } from '../lib/status.ts'
import type { MateView } from '../lib/types.ts'
import { t, tn } from '../lib/i18n/index.ts'

export function HostsPanel({
  hosts,
  mates,
  now,
  onPick,
  onMove,
  onClose,
  onSettings,
}: {
  hosts: Hosts
  mates: MateView[]
  now: number
  onPick(m: MateView): void
  onMove?(m: MateView, hostId: string): Promise<void>
  onClose(): void
  onSettings(): void
}) {
  const [dragging, setDragging] = useState<string | null>(null)
  const [overHost, setOverHost] = useState<string | null>(null)
  const [moving, setMoving] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && (e.preventDefault(), e.stopPropagation(), onClose())
    window.addEventListener('keydown', esc, true)
    return () => window.removeEventListener('keydown', esc, true)
  }, [onClose])

  const groups = fleet(hosts, mates)
  const canMove = Boolean(onMove) && hosts.peers.length > 0

  const draggedMate = (id: string | null) => (id ? mates.find((m) => m.id === id) : undefined)
  const canDrop = (g: FleetHost, mateId: string | null) => {
    if (!canMove || !g.online || moving) return false
    const m = draggedMate(mateId)
    if (!m || m.parent || m.status === 'unreachable') return false
    return (m.host ?? '') !== g.id
  }

  async function dropOn(g: FleetHost, mateId: string | null) {
    setDragging(null)
    setOverHost(null)
    if (!onMove || !canDrop(g, mateId)) return
    const m = draggedMate(mateId)
    if (!m) return
    setError(null)
    setMoving(t('Moving {mate} to {host}…', { mate: label(m), host: g.name }))
    try {
      await onMove(m, g.id)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setMoving(null)
    }
  }

  return (
    <div className="hosts-fleet glass" role="dialog" aria-label={t('Hosts')}>
      <div className="fleet-list">
        {groups.map((g) => {
          const v = g.view
          const share = loadShare(v)
          const dropActive = overHost === g.id && canDrop(g, dragging)
          return (
            <section
              key={g.id || 'here'}
              className={`fleet-host${g.online ? '' : ' offline'}${dropActive ? ' drop-over' : ''}`}
              aria-label={g.name}
              onDragOver={(e) => {
                const mid = dragging || e.dataTransfer?.getData('text/plain') || null
                if (canDrop(g, mid)) {
                  e.preventDefault()
                  if (e.dataTransfer) e.dataTransfer.dropEffect = 'move'
                  if (overHost !== g.id) setOverHost(g.id)
                }
              }}
              onDragLeave={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                  setOverHost((cur) => (cur === g.id ? null : cur))
                }
              }}
              onDrop={(e) => {
                e.preventDefault()
                const mid = e.dataTransfer?.getData('text/plain') || dragging
                void dropOn(g, mid)
              }}
            >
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
                <div className="fleet-empty dim">{dropActive ? t('Drop here to move') : t('No mates here yet.')}</div>
              ) : (
                g.mates.map((m) => {
                  const draggable = canMove && !m.parent && m.status !== 'unreachable' && !moving
                  return (
                    <div
                      key={m.id}
                      className={`fleet-row${m.status === 'unreachable' ? ' offline' : ''}${dragging === m.id ? ' dragging' : ''}${draggable ? ' fleet-row-drag' : ''}`}
                      role="button"
                      tabIndex={-1}
                      draggable={draggable}
                      onDragStart={(e) => {
                        if (!draggable) return
                        e.dataTransfer?.setData('text/plain', m.id)
                        if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move'
                        setDragging(m.id)
                      }}
                      onDragEnd={() => {
                        setDragging(null)
                        setOverHost(null)
                      }}
                      onClick={() => onPick(m)}
                    >
                      <span className="fleet-icon">
                        <Tile mate={m} emoji={false} host={hostTag(hosts, m)} />
                      </span>
                      <span className="fleet-text">
                        <span className="fleet-who">
                          <span className="mono">#{m.number}</span> <b>{m.name ?? t('unnamed')}</b>
                          <span className="fleet-ws mono">{t('ws {n}', { n: m.workspace ?? 1 })}</span>
                        </span>
                        <span className="fleet-line">{offlineLine(hosts, m, now) ?? m.status_note ?? statusLabel(m.status)}</span>
                      </span>
                      <span className="fleet-age mono" title={label(m)}>
                        {statusLabel(m.status)}
                      </span>
                    </div>
                  )
                })
              )}
            </section>
          )
        })}
      </div>
      {(moving || error) && (
        <div className={`fleet-status${error ? ' error' : ' dim'}`} role="status">
          {error ?? moving}
        </div>
      )}
      <div className="fleet-foot dim">
        <button className="link" onMouseDown={(e) => (e.preventDefault(), onSettings())}>
          {t('Settings › Hosts')}
        </button>
        <span>{canMove ? t('Drag a mate to move · Esc closes') : t('Esc closes')}</span>
      </div>
    </div>
  )
}
