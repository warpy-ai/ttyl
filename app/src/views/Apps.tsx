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
  toggleProfile,
  whoText,
} from '../lib/apps.ts'
import { applyIntegration, look } from '../lib/integrations.ts'
import type { ConnectStarted, IntegrationView, ProfileView } from '../lib/types.ts'
import { AppForm } from './Integrations.tsx'

const errText = (e: unknown) => String((e as Error).message ?? e)

function Tile({ app, big }: { app: IntegrationView; big?: boolean }) {
  const icon = APP_ICONS[app.id]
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
  return <span className={`pill ${l.tone}`}>{app.state === 'connecting' ? 'Signing in…' : l.label}</span>
}

export function AppsTab({ bridge }: { bridge: Bridge }) {
  const [apps, setApps] = useState<IntegrationView[] | null>(null)
  const [profiles, setProfiles] = useState<string[]>([])
  const [error, setError] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState<Set<string>>(new Set())
  const [selected, setSelected] = useState<string | null>(null)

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
        if (!r.done) await bridge.openUrl(r.auth_url)
      } else {
        setSelected(a.id)
      }
    } catch (e) {
      setError(errText(e))
    }
  }

  if (app) {
    return (
      <div className="manage-body apps">
        <AppSheet bridge={bridge} app={app} profiles={profiles} onBack={() => setSelected(null)} />
      </div>
    )
  }

  return (
    <div className="manage-body apps">
      <p className="dim intro">
        Connect the tools your mates work with. Connect an app once and every mate can use it, or only the profiles
        you pick. Mates ask you before each use.
      </p>
      <input
        className="apps-search"
        type="search"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder={apps ? `Search ${apps.length} apps` : 'Search apps'}
        aria-label="Search apps"
        spellCheck={false}
      />
      {error && <div className="manage-error">{error}</div>}
      {!query && connected.length > 0 && (
        <div className="apps-connected" aria-label="Connected apps">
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
          <p>No app matches “{query.trim()}”.</p>
          <p>Hosted servers you add yourself come with the next update.</p>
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
                  {all ? 'Show fewer' : 'See all ›'}
                </button>
              )}
            </div>
            <ul className="apps-grid">
              {shown.map((a) => {
                const l = look(a)
                const label =
                  l.action === 'connect' || l.action === 'setup'
                    ? '+ Connect'
                    : l.action === 'disconnect'
                      ? 'Manage'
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
}: {
  bridge: Bridge
  app: IntegrationView
  profiles: string[]
  onBack(): void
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
      if (!r.done) await bridge.openUrl(r.auth_url)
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
        ‹ All apps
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
      <p className="dim">{signInText(a)}</p>
      {a.note && a.state !== 'connected' && <div className="key-hint">{a.note}</div>}
      <fieldset className="app-who">
        <legend>Who can use it</legend>
        <label className={`app-opt${who === undefined ? ' on' : ''}`}>
          <input type="radio" name={`who-${a.id}`} checked={who === undefined} onChange={() => setWho(undefined)} />
          <span>
            <span>Every profile</span>
            <small className="dim">
              {profiles.length ? `${profiles.join(', ')}, and any you add later` : 'Including profiles you add later'}
            </small>
          </span>
        </label>
        <label className={`app-opt${who !== undefined ? ' on' : ''}`}>
          <input
            type="radio"
            name={`who-${a.id}`}
            checked={who !== undefined}
            onChange={() => setWho(who ?? (profiles.includes('default') ? ['default'] : profiles.slice(0, 1)))}
          />
          <span>
            <span>Only some profiles</span>
            <small className="dim">{who ? whoText(who) : 'Pick the profiles whose mates get it'}</small>
          </span>
        </label>
        {who !== undefined && (
          <div className="app-profiles">
            {profiles.map((p) => (
              <button
                key={p}
                className={`chip${who.includes(p) ? ' on' : ''}`}
                aria-pressed={who.includes(p)}
                disabled={busy || (who.length === 1 && who.includes(p))}
                onClick={() => setWho(toggleProfile(who, p, profiles))}
              >
                {p}
              </button>
            ))}
          </div>
        )}
      </fieldset>
      {a.needs_app && <AppForm bridge={bridge} integration={a} onSaved={() => void connect()} />}
      {error && <div className="manage-error">{error}</div>}
      <footer>
        <small className="dim">
          Every tool call shows an approval card until you allow it. Open mates get changes on their next restart.
        </small>
        <span style={{ flex: 1 }} />
        {a.state === 'connecting' ? (
          <button className="btn" disabled={busy} onClick={() => void disconnect()}>
            Cancel sign-in
          </button>
        ) : live ? (
          <>
            <button className="btn" disabled={busy} onClick={() => void disconnect()}>
              Disconnect
            </button>
            {a.state === 'expired' && (
              <button className="btn primary" disabled={busy} onClick={() => void connect()}>
                Sign in again
              </button>
            )}
          </>
        ) : a.needs_app ? null : (
          <button className="btn primary" disabled={busy} onClick={() => void connect()}>
            {a.sign_in === 'none' ? 'Add' : l.action === 'connect' && a.state === 'error' ? 'Try again' : 'Connect'}
          </button>
        )}
      </footer>
    </div>
  )
}
