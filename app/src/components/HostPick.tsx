// The input bar's host picker (docs/HOSTS.md, "Host picker"): which machine
// the next new mate starts on. Shown beside the model picker only with more
// than one host and no mate addressed; `/host` and `@host` set the same.

import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { AUTO_HOST, hereName, hostName, loadShare, tagLetter, type Hosts } from '../lib/hosts.ts'
import { t } from '../lib/i18n/index.ts'

interface Row {
  id: string
  name: string
  online: boolean
  load: number
  hint: string
}

export function hostRows(h: Hosts): Row[] {
  const auto: Row[] = h.peers.some((p) => p.online)
    ? [{ id: AUTO_HOST, name: t('Auto'), online: true, load: 0, hint: t('least busy host') }]
    : []
  const here: Row = { id: '', name: hereName(h), online: true, load: loadShare(h.here ?? undefined), hint: t('this machine') }
  return [
    ...auto,
    here,
    ...h.peers.map((p) => ({
      id: p.id,
      name: p.name,
      online: p.online,
      load: loadShare(p.status),
      hint: p.online ? (p.status ? t('{n} of {max} mates', { n: p.status.mates, max: p.status.max_mates }) : t('online')) : t('offline'),
    })),
  ]
}

export function HostPick({ hosts, current, onPick, onOpenChange, returnFocus }: { hosts: Hosts; current: string; onPick(id: string): void; onOpenChange(open: boolean): void; returnFocus(): void }) {
  const [open, setOpen] = useState(false)
  const rows = hostRows(hosts)
  const [active, setActive] = useState(0)
  const root = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const toggle = (next: boolean, refocus = true) => {
    setOpen(next)
    onOpenChange(next)
    if (next) setActive(Math.max(0, rows.findIndex((r) => r.id === current)))
    else if (refocus) returnFocus()
  }
  useEffect(() => {
    if (!open) return
    list.current?.focus()
    const away = (e: PointerEvent) => !root.current?.contains(e.target as Node) && toggle(false, false)
    window.addEventListener('pointerdown', away)
    return () => window.removeEventListener('pointerdown', away)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])
  const pick = (r: Row) => {
    toggle(false)
    if (r.online && r.id !== current) onPick(r.id)
  }
  const onKey = (e: KeyboardEvent) => {
    const go = (j: number) => (e.preventDefault(), setActive((j + rows.length) % rows.length))
    if (e.key === 'Escape') return void (e.preventDefault(), e.stopPropagation(), toggle(false))
    if (e.key === 'ArrowDown') go(active + 1)
    else if (e.key === 'ArrowUp') go(active - 1)
    else if (e.key === 'Enter' && rows[active]) (e.preventDefault(), pick(rows[active]!))
  }
  const name = hostName(hosts, current)
  return (
    <div className="model-pick host-pick" ref={root}>
      <button
        type="button"
        className="mp-chip"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={t('Host: {host}', { host: name })}
        title={t('Where the next new mate runs (/host, or @host in the message)')}
        onClick={() => toggle(!open)}
      >
        <span className="host-tag">{tagLetter(name)}</span>
        <span className="mp-name">{name}</span>
      </button>
      {open && (
        <div className="mp-panel host-panel">
          <div className="mp-list" role="listbox" aria-label={t('Hosts')} tabIndex={-1} ref={list} onKeyDown={onKey}>
            {rows.map((r, i) => (
              <div
                key={r.id || 'here'}
                role="option"
                aria-selected={r.id === current}
                aria-disabled={!r.online}
                className={`mp-row${i === active ? ' active' : ''}${r.online ? '' : ' offline'}`}
                onMouseEnter={() => setActive(i)}
                onMouseDown={(e) => (e.preventDefault(), pick(r))}
              >
                <span className={`host-dot${r.online ? ' on' : ''}`} aria-hidden />
                <span className="mp-row-name">{r.name}</span>
                <span className="mp-row-agent">{r.hint}</span>
                {r.id !== AUTO_HOST && (
                  <span className="host-load" aria-hidden>
                    <span style={{ width: `${Math.round(r.load * 100)}%` }} />
                  </span>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
