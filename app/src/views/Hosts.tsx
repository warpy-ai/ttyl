// Settings › Hosts (docs/HOSTS.md, "UI"): the machines this hub runs mates
// on. One row per host with its status dot, load bar, mates out of the
// maximum, mode and when it was last seen; add one by its pairing code,
// rename it, set its mode and maximum, remove it; and the audit of it all.

import { useCallback, useEffect, useState, type FormEvent } from 'react'
import type { Bridge } from '../lib/bridge.ts'
import { auditLine, clock, hereName, loadShare, MODES, reloadHosts, useHosts } from '../lib/hosts.ts'
import type { HostAuditEntry, HostMode, HostView, MateView, PatchHost, PeerView } from '../lib/types.ts'
import { t, tn } from '../lib/i18n/index.ts'
import { Card, Menu, Page, Row, Section } from '../components/SettingsKit.tsx'

/** How often the page reads the hosts' load again while it is open. */
const POLL_MS = 15_000

function ago(ms: number, now: number): string {
  const s = Math.max(0, Math.round((now - ms) / 1000))
  if (s < 90) return t('just now')
  const m = Math.round(s / 60)
  if (m < 90) return t('{n} min ago', { n: m })
  const h = Math.round(m / 60)
  if (h < 36) return t('{n} h ago', { n: h })
  return t('{n} days ago', { n: Math.round(h / 24) })
}

/** The load bar and "3 of 8 mates", or a dash when the host hasn't said. */
function Load({ v }: { v?: HostView }) {
  if (!v) return <span className="dim">—</span>
  return (
    <span className="host-load-cell" title={v.load_avg ? t('Load {load} on {n} cores', { load: v.load_avg[0].toFixed(2), n: v.cpu_cores }) : undefined}>
      <span className="host-load wide" aria-hidden>
        <span style={{ width: `${Math.round(loadShare(v) * 100)}%` }} />
      </span>
      <span className="mono dim">{t('{n} of {max} mates', { n: v.mates, max: v.max_mates })}</span>
    </span>
  )
}

/** What the row says under the name: where it is, and when it was last seen. */
function seen(p: PeerView, now: number): string {
  const where = `${p.address}:${p.port}`
  if (p.online) return `${where} · ${t('online')}`
  const since = p.last_seen_at ? t('offline since {time}', { time: clock(p.last_seen_at, now) }) : t('offline')
  const queued = p.queued ? ` · ${tn(p.queued, '{n} message waits', '{n} messages wait')}` : ''
  return `${where} · ${since}${p.error ? ` (${p.error})` : ''}${queued}`
}

function PeerRow({ p, now, busy, onPatch, onRemove }: { p: PeerView; now: number; busy: boolean; onPatch(patch: PatchHost): void; onRemove(): void }) {
  const [renaming, setRenaming] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const v = p.status
  return (
    <div className={`set-row host-row${p.online ? '' : ' offline'}`}>
      <span className={`host-dot${p.online ? ' on' : ''}`} role="img" aria-label={p.online ? t('online') : t('offline')} />
      <span className="set-l">
        {renaming ? (
          <input
            autoFocus
            defaultValue={p.name}
            maxLength={60}
            aria-label={t('Rename {name}', { name: p.name })}
            onKeyDown={(e) => {
              if (e.key === 'Escape') setRenaming(false)
              if (e.key !== 'Enter') return
              const name = (e.target as HTMLInputElement).value.trim()
              setRenaming(false)
              if (name && name !== p.name) onPatch({ name })
            }}
            onBlur={() => setRenaming(false)}
          />
        ) : (
          <b onDoubleClick={() => setRenaming(true)} title={t('Double-click to rename')}>
            {p.name}
          </b>
        )}
        <span className="dim">{seen(p, now)}</span>
      </span>
      <Load v={v} />
      <span className="set-actions">
        <Menu<HostMode>
          value={v?.mode ?? 'always'}
          options={MODES.map((m) => ({ value: m.id, label: m.label }))}
          onChange={(mode) => onPatch({ mode })}
          label={t('Mode of {name}', { name: p.name })}
          disabled={!p.online || busy}
        />
        <input
          type="number"
          className="mono host-max"
          min={1}
          max={64}
          disabled={!p.online || busy}
          defaultValue={v?.max_mates ?? ''}
          key={v?.max_mates ?? 0}
          aria-label={t('Most mates on {name}', { name: p.name })}
          title={t('Most mates at once')}
          onBlur={(e) => {
            const n = Number(e.target.value)
            if (Number.isInteger(n) && n >= 1 && n !== v?.max_mates) onPatch({ max_mates: n })
          }}
        />
        <button className="btn" disabled={busy} onClick={() => setRenaming(true)}>
          {t('Rename')}
        </button>
        {confirm ? (
          <button className="btn danger" disabled={busy} onClick={() => (setConfirm(false), onRemove())}>
            {t('Remove {name}', { name: p.name })}
          </button>
        ) : (
          <button className="btn" disabled={busy} onClick={() => setConfirm(true)}>
            {t('Remove')}
          </button>
        )}
      </span>
    </div>
  )
}

/** Pairs with a host by the code `ttyl host pair` printed on it. */
function AddHost({ busy, onAdd }: { busy: boolean; onAdd(body: { code: string; address: string; name?: string }): Promise<boolean> }) {
  const [open, setOpen] = useState(false)
  const [code, setCode] = useState('')
  const [address, setAddress] = useState('')
  const [name, setName] = useState('')
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    const ok = await onAdd({ code: code.trim().toUpperCase(), address: address.trim(), ...(name.trim() ? { name: name.trim() } : {}) })
    if (ok) {
      setOpen(false)
      setCode('')
      setAddress('')
      setName('')
    }
  }
  if (!open)
    return (
      <Row title={t('Add a host')} hint={t('On the other machine, run ttyl host pair. It prints a code and its tailnet name, good for five minutes.')}>
        <button className="btn pri" onClick={() => setOpen(true)}>
          {t('Add host…')}
        </button>
      </Row>
    )
  return (
    <form className="set-row host-add" onSubmit={(e) => void submit(e)}>
      <input className="mono" value={code} onChange={(e) => setCode(e.target.value)} placeholder={t('Code')} aria-label={t('Pairing code')} maxLength={12} required autoFocus />
      <input className="mono" value={address} onChange={(e) => setAddress(e.target.value)} placeholder="linux-box.tail1234.ts.net" aria-label={t('Tailnet name')} required />
      <input value={name} onChange={(e) => setName(e.target.value)} placeholder={t('Name (optional)')} aria-label={t('Name')} maxLength={60} />
      <span className="set-actions">
        <button className="btn pri" type="submit" disabled={busy || !code.trim() || !address.trim()}>
          {t('Pair')}
        </button>
        <button className="btn" type="button" onClick={() => setOpen(false)}>
          {t('Cancel')}
        </button>
      </span>
    </form>
  )
}

export function HostsTab({ bridge, mates = [] }: { bridge: Bridge; mates?: MateView[] }) {
  const hosts = useHosts(bridge)
  const [audit, setAudit] = useState<HostAuditEntry[]>([])
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [now, setNow] = useState(Date.now())

  const loadAudit = useCallback(() => {
    bridge.api<HostAuditEntry[]>('GET', '/v1/hosts/audit?limit=50').then(setAudit, () => {})
  }, [bridge])
  useEffect(() => {
    loadAudit()
    const tick = setInterval(() => {
      setNow(Date.now())
      void reloadHosts(bridge)
    }, POLL_MS)
    const off = bridge.onEvent((ev) => ev.type === 'hosts' && loadAudit())
    return () => {
      clearInterval(tick)
      off()
    }
  }, [bridge, loadAudit])

  const run = async (f: () => Promise<unknown>): Promise<boolean> => {
    setError(null)
    setBusy(true)
    try {
      await f()
      await reloadHosts(bridge)
      loadAudit()
      return true
    } catch (e) {
      setError(String((e as Error).message ?? e))
      return false
    } finally {
      setBusy(false)
    }
  }

  const here = hosts.here
  const local = mates.filter((m) => !m.host).length
  return (
    <Page title={t('Hosts')}>
      {error && <p className="set-error">{error}</p>}
      <Section title={t('Machines')}>
        <Card>
          <div className="set-row host-row">
            <span className="host-dot on" role="img" aria-label={t('online')} />
            <span className="set-l">
              <b>{hereName(hosts)}</b>
              <span className="dim">
                {t('This machine, the hub')}
                {here ? ` · ${here.os} ${here.arch}` : ''}
              </span>
            </span>
            {here ? <Load v={here} /> : <span className="mono dim">{tn(local, '{n} mate', '{n} mates')}</span>}
            <span className="set-actions">
              <span className="dim">{here ? MODES.find((m) => m.id === here.mode)?.label : ''}</span>
            </span>
          </div>
          {hosts.peers.map((p) => (
            <PeerRow
              key={p.id}
              p={p}
              now={now}
              busy={busy}
              onPatch={(patch) => void run(() => bridge.api('PATCH', `/v1/hosts/${encodeURIComponent(p.id)}`, patch))}
              onRemove={() => void run(() => bridge.api('DELETE', `/v1/hosts/${encodeURIComponent(p.id)}`))}
            />
          ))}
          <AddHost busy={busy} onAdd={(body) => run(() => bridge.api('POST', '/v1/hosts', body))} />
        </Card>
      </Section>

      {audit.length > 0 && (
        <Section title={t('Activity')}>
          <Card>
            {audit.map((e, i) => (
              <Row key={`${e.at}-${i}`} title={auditLine(hosts, e)}>
                <span className="dim mono" title={new Date(e.at).toLocaleString()}>
                  {ago(e.at, now)}
                </span>
              </Row>
            ))}
          </Card>
        </Section>
      )}

      <p className="set-note">
        {t(
          'Hosts are your own machines on your own Tailscale account. Each runs its mates on its own agent logins; this hub only shows them and passes your messages on. A host that goes offline keeps its mates; messages to them wait here and go out when it is back. Starting mates on a host: the host button beside the model, /host, or @host at the start of a message.',
        )}
      </p>
    </Page>
  )
}
