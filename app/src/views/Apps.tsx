// Settings → Apps: every hosted app mates can use, searchable, the connected
// ones in a card on top, then the rest and "add your own". Connecting opens
// the app's page in place, which asks who can use it: every profile, or a
// few (docs/SPEC.md, "Integrations").

import { useEffect, useMemo, useState } from 'react'
import { APP_ICONS } from '../lib/app-icons.ts'
import type { Bridge } from '../lib/bridge.ts'
import { connectedApps, monogram, searchApps, SHARED, signInText, tileHue } from '../lib/apps.ts'
import { afterConnect, applyIntegration, look } from '../lib/integrations.ts'
import type { ConnectStarted, IntegrationView, ProfileView } from '../lib/types.ts'
import { AppForm } from './Integrations.tsx'
import { GithubAppExtras } from './GithubApp.tsx'
import { WhoPicker } from '../components/WhoPicker.tsx'
import { AddCustomSheet } from './AddCustomApp.tsx'
import { Card, Page, Row, Section } from '../components/SettingsKit.tsx'
import { t } from '../lib/i18n/index.ts'

const errText = (e: unknown) => String((e as Error).message ?? e)

/** Rows of "All apps" shown before "See all". */
const PREVIEW = 4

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

/** What an app's row says about it besides its button: nothing once connected. */
function StateText({ app }: { app: IntegrationView }) {
  if (app.state === 'disconnected' || app.state === 'connected') return null
  const l = look(app)
  return <span className={`set-app-state ${l.tone}`}>{app.state === 'connecting' ? t('Signing in…') : l.label}</span>
}

function AppRow({ app: a, onOpen, onAction }: { app: IntegrationView; onOpen(): void; onAction(): void }) {
  const l = look(a)
  const label =
    l.action === 'connect' || l.action === 'setup' ? t('+ Connect') : l.action === 'disconnect' ? t('Manage') : l.actionLabel
  return (
    <div className="set-row set-app-row">
      <button type="button" className="set-app-open" onClick={onOpen}>
        <Tile app={a} />
        <span className="set-l">
          <b>{a.name}</b>
          <span className="dim">{a.blurb}</span>
        </span>
      </button>
      <StateText app={a} />
      <button type="button" className="btn" onClick={onAction}>
        {label}
      </button>
    </div>
  )
}

export function AppsTab({ bridge }: { bridge: Bridge }) {
  const [apps, setApps] = useState<IntegrationView[] | null>(null)
  const [profiles, setProfiles] = useState<string[]>([])
  const [error, setError] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [all, setAll] = useState(false)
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

  const searching = query.trim() !== ''
  const connected = useMemo(() => connectedApps(apps ?? []), [apps])
  const rest = useMemo(
    () => (searching ? searchApps(apps ?? [], query) : (apps ?? []).filter((a) => !connected.includes(a))),
    [apps, connected, query, searching],
  )
  const shown = all || searching ? rest : rest.slice(0, PREVIEW)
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
        // A device code shows on the app's page.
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
    )
  }

  if (app) {
    return (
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
    )
  }

  const row = (a: IntegrationView) => <AppRow key={a.id} app={a} onOpen={() => setSelected(a.id)} onAction={() => void quick(a)} />

  return (
    <Page title={t('Apps')}>
      <input
        className="set-search set-find"
        type="search"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder={apps ? t('Search {n} apps', { n: apps.length }) : t('Search apps')}
        aria-label={t('Search apps')}
        spellCheck={false}
      />
      {error && <p className="set-error">{error}</p>}
      {!searching && connected.length > 0 && (
        <Section title={t('Connected apps')}>
          <Card>{connected.map(row)}</Card>
        </Section>
      )}
      {apps && (
        <Section title={t('All apps')}>
          <Card>
            {shown.map(row)}
            {searching && rest.length === 0 && <Row hint={t('No app matches “{query}”.', { query: query.trim() })} />}
            {!searching && rest.length > PREVIEW && (
              <div className="set-row">
                <span className="set-l dim">{all ? '' : t('{n} more', { n: rest.length - PREVIEW })}</span>
                <button type="button" className="set-app-more" aria-expanded={all} onClick={() => setAll(!all)}>
                  {all ? t('Show fewer') : t('See all ›')}
                </button>
              </div>
            )}
          </Card>
        </Section>
      )}
      <Section title={t('Not in the list?')}>
        <Card>
          <Row title={t('Add a custom app')} hint={t('Add it by its address or command.')}>
            <button type="button" className="btn" onClick={() => setAdding(true)}>
              {t('+ Add custom app')}
            </button>
          </Row>
        </Card>
      </Section>
    </Page>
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
  const state = a.state === 'connecting' ? t('Signing in…') : l.label
  return (
    <Page
      title={
        <span className="set-app-title">
          <Tile app={a} big />
          {a.name}
        </span>
      }
      actions={
        <button type="button" className="btn" onClick={onBack}>
          {t('‹ All apps')}
        </button>
      }
    >
      <p className="set-intro">{a.blurb}</p>
      {error && <p className="set-error">{error}</p>}
      <Card>
        <Row title={<span className={`set-app-state ${l.tone}`}>{state}</span>} hint={signInText(a)}>
          {a.state === 'connecting' ? (
            <button type="button" className="btn" disabled={busy} onClick={() => void disconnect()}>
              {t('Cancel sign-in')}
            </button>
          ) : a.custom ? (
            <>
              <button type="button" className="btn" disabled={busy} onClick={() => void remove()}>
                {t('Remove')}
              </button>
              {(a.state === 'expired' || (!live && a.sign_in === 'browser')) && (
                <button type="button" className="btn primary" disabled={busy} onClick={() => void connect()}>
                  {a.state === 'expired' ? t('Sign in again') : t('Sign in')}
                </button>
              )}
            </>
          ) : live ? (
            <>
              <button type="button" className="btn" disabled={busy} onClick={() => void disconnect()}>
                {t('Disconnect')}
              </button>
              {a.state === 'expired' && (
                <button type="button" className="btn primary" disabled={busy} onClick={() => void connect()}>
                  {t('Sign in again')}
                </button>
              )}
            </>
          ) : a.needs_app ? null : (
            <button type="button" className="btn primary" disabled={busy} onClick={() => void connect()}>
              {a.sign_in === 'none' ? t('Add') : l.action === 'connect' && a.state === 'error' ? t('Try again') : t('Connect')}
            </button>
          )}
        </Row>
        {a.address && (
          <div className="set-row">
            <code className="set-fld mono set-app-address" title={a.address}>
              {a.address}
            </code>
          </div>
        )}
        {a.note && a.state !== 'connected' && <Row hint={<span className="key-hint">{a.note}</span>} />}
        {a.sign_in === 'github_app' && (
          <div className="set-app-extra">
            <GithubAppExtras bridge={bridge} integration={a} onCancel={() => void disconnect()} />
          </div>
        )}
        {a.needs_app && (
          <div className="set-app-extra">
            <AppForm bridge={bridge} integration={a} onSaved={() => void connect()} />
          </div>
        )}
      </Card>
      <Card className="set-form">
        <WhoPicker id={a.id} profiles={profiles} who={who} setWho={setWho} busy={busy} />
      </Card>
      <p className="set-note">
        {t('Every tool call shows an approval card until you allow it. Open mates get changes on their next restart.')}
      </p>
    </Page>
  )
}
