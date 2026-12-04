// The Marketplace's Apps tab: every hosted app mates can use, grouped,
// searchable, with the connected ones in a strip on top. Connecting opens a
// sheet in place that asks who can use it: every profile, or a few
// (docs/SPEC.md, "Integrations").

import { useEffect, useMemo, useState } from 'react'
import { APP_ICONS } from '../lib/app-icons.ts'
import type { Bridge } from '../lib/bridge.ts'
import {
  connectedApps,
  GROUP_PREVIEW,
  groupApps,
  monogram,
  searchApps,
  SHARED,
  signInText,
  tileHue,
} from '../lib/apps.ts'
import { afterConnect, applyIntegration, look } from '../lib/integrations.ts'
import type { ConnectStarted, IntegrationView, ProfileView } from '../lib/types.ts'
import { AppForm } from './Integrations.tsx'
import { GithubAppExtras } from './GithubApp.tsx'
import { WhoPicker } from '../components/WhoPicker.tsx'
import { AddCustomSheet } from './AddCustomApp.tsx'
import { t } from '../lib/i18n/index.ts'

const errText = (e: unknown) => String((e as Error).message ?? e)

export function Tile({ app, big }: { app: IntegrationView; big?: boolean }) {
  // An app the owner added may share an id with no catalog icon.
  const icon = app.custom ? undefined : APP_ICONS[app.id]
  if (icon) {
    return (
      <span
        className={`app-tile has-icon${big ? ' big' : ''}`}
        style={{ background: icon.bg }}
        aria-hidden="true"
      >
        <img src={icon.src} alt="" draggable={false} style={{ width: `${100 - 2 * icon.pad}%` }} />
      </span>
    )
  }
  // An app added to the catalog before its icon: a lettered tile.
  return (
    <span
      className={`app-tile${big ? ' big' : ''}`}
      style={{ background: `hsl(${tileHue(app.id)} 42% 36%)` }}
      aria-hidden="true"
    >
      {monogram(app.name)}
    </span>
  )
}

function StatePill({ app, row }: { app: IntegrationView; row?: boolean }) {
  // In the list, Manage already says it is connected.
  if (app.state === 'disconnected' || (row && app.state === 'connected')) return null
  const l = look(app)
  return <span className={`pill ${l.tone}`}>{app.state === 'connecting' ? t('Signing in…') : l.label}</span>
}

export function AppsTab({ bridge }: { bridge: Bridge }) {
  const [apps, setApps] = useState<IntegrationView[] | null>(null)
  const [profiles, setProfiles] = useState<string[]>([])
  const [error, setError] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState<Set<string>>(new Set())
  const [selected, setSelected] = useState<string | null>(null)
  const [adding, setAdding] = useState(false)

  useEffect(() => {
    bridge
      .api<IntegrationView[]>('GET', `/v1/integrations?profile=${encodeURIComponent(SHARED)}`)
      .then((xs) => {
        setApps(xs)
        setError(null)
      })
      .catch((e) => setError(errText(e)))
    bridge
      .api<ProfileView[]>('GET', '/v1/profiles')
      .then((ps) => setProfiles(ps.map((p) => p.name)))
      .catch(() => {})
    return bridge.onEvent((ev) => {
      if (ev.type === 'integration') setApps((xs) => (xs ? applyIntegration(xs, ev.integration, SHARED) : xs))
      if (ev.type === 'integration_removed') setApps((xs) => (xs ? xs.filter((a) => a.id !== ev.id) : xs))
    })
  }, [bridge])

  const found = useMemo(() => searchApps(apps ?? [], query), [apps, query])
  const groups = useMemo(() => groupApps(found), [found])
  const connected = useMemo(() => connectedApps(apps ?? []), [apps])
  const app = apps?.find((a) => a.id === selected)

  const quick = async (a: IntegrationView) => {
    setError(null)
    try {
      const action = look(a).action
      if (action === 'cancel') {
        await bridge.api('DELETE', `/v1/integrations/${a.id}?profile=${encodeURIComponent(SHARED)}`)
      } else if (action === 'reconnect') {
        const r = await bridge.api<ConnectStarted>('POST', `/v1/integrations/${a.id}/connect`, {
          profile: SHARED,
          ...(a.profiles ? { profiles: a.profiles } : {}),
        })
        afterConnect(r, (u) => bridge.openUrl(u))
        // A device code shows in the app's sheet.
        if (r.user_code) setSelected(a.id)
      } else {
        setSelected(a.id)
      }
    } catch (e) {
      setError(errText(e))
    }
  }

  if (adding) {
    return (
      <div className="manage-body apps">
        <AddCustomSheet
          bridge={bridge}
          profiles={profiles}
          onBack={() => setAdding(false)}
          onAdded={(a) => {
            setApps((xs) => (xs ? applyIntegration(xs, a, SHARED) : xs))
            setAdding(false)
            setSelected(a.id)
          }}
        />
      </div>
    )
  }

  if (app) {
    return (
      <div className="manage-body apps">
        <AppSheet
          bridge={bridge}
          app={app}
          profiles={profiles}
          onBack={() => setSelected(null)}
          onRemoved={() => {
            setApps((xs) => (xs ? xs.filter((x) => x.id !== app.id) : xs))
            setSelected(null)
          }}
        />
      </div>
    )
  }

  return (
    <div className="manage-body apps">
      <p className="dim intro">
        {t('Connect the tools your mates work with. Connect an app once and every mate can use it, or only the profiles you pick. Mates ask you before each use.')}
      </p>
      <div className="apps-top">
        <input
          className="apps-search"
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={apps ? t('Search {n} apps', { n: apps.length }) : t('Search apps')}
          aria-label={t('Search apps')}
          spellCheck={false}
        />
        <button className="btn" onClick={() => setAdding(true)}>
          {t('+ Add custom app')}
        </button>
      </div>
      {error && <div className="manage-error">{error}</div>}
      {!query && connected.length > 0 && (
        <div className="apps-connected" aria-label={t('Connected apps')}>
          {connected.map((a) => (
            <button key={a.id} className="app-chip" onClick={() => setSelected(a.id)} title={a.note ?? look(a).label}>
              <Tile app={a} />
              {a.name}
              <span className={`app-dot ${look(a).tone}`} />
            </button>
          ))}
        </div>
      )}
      {apps && found.length === 0 && (
        <div className="empty dim">
          <p>{t('No app matches “{query}”.', { query: query.trim() })}</p>
          <p>
            {t('Not in the list?')}{' '}
            <button className="btn link" onClick={() => setAdding(true)}>
              {t('Add it by its address or command')}
            </button>
          </p>
        </div>
      )}
      {groups.map((g) => {
        const all = open.has(g.id) || !!query
        const shown = all ? g.apps : g.apps.slice(0, GROUP_PREVIEW)
        return (
          <section key={g.id} className="apps-group" aria-label={g.label}>
            <div className="apps-group-head">
              <b>{g.label}</b>
              <span className="dim">{g.apps.length}</span>
              <span style={{ flex: 1 }} />
              {!query && g.apps.length > GROUP_PREVIEW && (
                <button
                  className="btn link"
                  onClick={() =>
                    setOpen((s) => {
                      const n = new Set(s)
                      if (n.has(g.id)) n.delete(g.id)
                      else n.add(g.id)
                      return n
                    })
                  }
                >
                  {all ? t('Show fewer') : t('See all ›')}
                </button>
              )}
            </div>
            <ul className="apps-grid">
              {shown.map((a) => {
                const l = look(a)
                const label =
                  l.action === 'connect' || l.action === 'setup'
                    ? t('+ Connect')
                    : l.action === 'disconnect'
                      ? t('Manage')
                      : l.actionLabel
                return (
                  <li key={a.id} className="app-row">
                    <button className="app-open" onClick={() => setSelected(a.id)}>
                      <Tile app={a} />
                      <span className="tx">
                        <span className="nm">
                          {a.name} <StatePill app={a} row />
                        </span>
                        <span className="ds dim">{a.blurb}</span>
                      </span>
                    </button>
                    <button className={`btn ${l.action === 'reconnect' ? 'primary' : ''}`} onClick={() => void quick(a)}>
                      {label}
                    </button>
                  </li>
                )
              })}
            </ul>
          </section>
        )
      })}
    </div>
  )
}

function AppSheet({
  bridge,
  app: a,
  profiles,
  onBack,
  onRemoved,
}: {
  bridge: Bridge
  app: IntegrationView
  profiles: string[]
  onBack(): void
  onRemoved(): void
}) {
  const live = a.state === 'connected' || a.state === 'expired'
  // Before connecting, the choice is local; after, each change is saved.
  const [draft, setDraft] = useState<string[] | undefined>(a.profiles)
  const who = live ? a.profiles : draft
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const run = async (f: () => Promise<unknown>) => {
    setError(null)
    setBusy(true)
    try {
      await f()
    } catch (e) {
      setError(errText(e))
    } finally {
      setBusy(false)
    }
  }

  const connect = (only = who) =>
    run(async () => {
      const r = await bridge.api<ConnectStarted>('POST', `/v1/integrations/${a.id}/connect`, {
        profile: SHARED,
        ...(only ? { profiles: only } : {}),
      })
      afterConnect(r, (u) => bridge.openUrl(u))
    })
  const remove = () =>
    run(async () => {
      await bridge.api('DELETE', `/v1/custom-apps/${a.id}`)
      onRemoved()
    })
  const disconnect = () =>
    run(() => bridge.api('DELETE', `/v1/integrations/${a.id}?profile=${encodeURIComponent(SHARED)}`))
  const setWho = (next: string[] | undefined) => {
    if (next && next.length === 0) return
    if (!live) {
      setDraft(next)
      return
    }
    void run(() => bridge.api('PUT', `/v1/integrations/${a.id}/profiles`, { profiles: next ?? null }))
  }

  const l = look(a)
  return (
    <div className="app-sheet">
      <button className="btn link back" onClick={onBack}>
        {t('‹ All apps')}
      </button>
      <div className="app-sheet-head">
        <Tile app={a} big />
        <div className="tx">
          <h3>
            {a.name} <StatePill app={a} />
          </h3>
          <div className="dim">{a.blurb}</div>
        </div>
      </div>
      {a.address && (
        <code className="custom-address" title={a.address}>
          {a.address}
        </code>
      )}
      <p className="dim">{signInText(a)}</p>
      {a.note && a.state !== 'connected' && <div className="key-hint">{a.note}</div>}
      {a.sign_in === 'github_app' && <GithubAppExtras bridge={bridge} integration={a} onCancel={() => void disconnect()} />}
      <WhoPicker id={a.id} profiles={profiles} who={who} setWho={setWho} busy={busy} />
      {a.needs_app && <AppForm bridge={bridge} integration={a} onSaved={() => void connect()} />}
      {error && <div className="manage-error">{error}</div>}
      <footer>
        <small className="dim">
          {t('Every tool call shows an approval card until you allow it. Open mates get changes on their next restart.')}
        </small>
        <span style={{ flex: 1 }} />
        {a.state === 'connecting' ? (
          <button className="btn" disabled={busy} onClick={() => void disconnect()}>
            {t('Cancel sign-in')}
          </button>
        ) : a.custom ? (
          <>
            <button className="btn" disabled={busy} onClick={() => void remove()}>
              {t('Remove')}
            </button>
            {(a.state === 'expired' || (!live && a.sign_in === 'browser')) && (
              <button className="btn primary" disabled={busy} onClick={() => void connect()}>
                {a.state === 'expired' ? t('Sign in again') : t('Sign in')}
              </button>
            )}
          </>
        ) : live ? (
          <>
            <button className="btn" disabled={busy} onClick={() => void disconnect()}>
              {t('Disconnect')}
            </button>
            {a.state === 'expired' && (
              <button className="btn primary" disabled={busy} onClick={() => void connect()}>
                {t('Sign in again')}
              </button>
            )}
          </>
        ) : a.needs_app ? null : (
          <button className="btn primary" disabled={busy} onClick={() => void connect()}>
            {a.sign_in === 'none' ? t('Add') : l.action === 'connect' && a.state === 'error' ? t('Try again') : t('Connect')}
          </button>
        )}
      </footer>
    </div>
  )
}
