// Integrations: Linear, Slack, Gmail, Google Drive and Jira, per profile.
// Shown as a tab of the routines and profiles panel, and reusable as a
// step of first-run setup (`IntegrationsList`).

import { useEffect, useState } from 'react'
import type { Bridge } from '../lib/bridge.ts'
import { afterConnect, appName, applyIntegration, look, publicClient, setupSteps } from '../lib/integrations.ts'
import type { ConnectStarted, IntegrationView, ProfileView } from '../lib/types.ts'
import { GithubAppExtras } from './GithubApp.tsx'
import { t } from '../lib/i18n/index.ts'

const errText = (e: unknown) => String((e as Error).message ?? e)

/** One profile's integrations, kept current from ttyld, and the one action each offers. */
export function useIntegrations(bridge: Bridge, profile: string) {
  const [items, setItems] = useState<IntegrationView[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  /** The integration whose one-time app form is open. */
  const [setup, setSetup] = useState<string | null>(null)

  useEffect(() => {
    setItems(null)
    bridge
      .api<IntegrationView[]>('GET', `/v1/integrations?profile=${encodeURIComponent(profile)}`)
      .then((xs) => {
        setItems(xs)
        setError(null)
      })
      .catch((e) => setError(errText(e)))
    return bridge.onEvent((ev) => {
      if (ev.type === 'integration') setItems((xs) => (xs ? applyIntegration(xs, ev.integration, profile) : xs))
      if (ev.type === 'integration_removed') setItems((xs) => (xs ? xs.filter((i) => i.id !== ev.id) : xs))
    })
  }, [bridge, profile])

  const act = async (i: IntegrationView) => {
    setError(null)
    try {
      switch (look(i).action) {
        case 'setup':
          setSetup(setup === i.id ? null : i.id)
          return
        case 'connect':
        case 'reconnect': {
          const r = await bridge.api<ConnectStarted>('POST', `/v1/integrations/${i.id}/connect`, { profile })
          afterConnect(r, (u) => bridge.openUrl(u))
          return
        }
        case 'cancel':
        case 'disconnect':
          await bridge.api('DELETE', `/v1/integrations/${i.id}?profile=${encodeURIComponent(profile)}`)
          return
      }
    } catch (e) {
      setError(errText(e))
    }
  }

  /** Stops a sign-in or disconnects, outside the row's one action (the GitHub App's Cancel). */
  const cancel = (i: IntegrationView) =>
    void bridge.api('DELETE', `/v1/integrations/${i.id}?profile=${encodeURIComponent(profile)}`).catch((e) => setError(errText(e)))

  return { items, error, setup, setSetup, act, cancel }
}

type Integrations = ReturnType<typeof useIntegrations>

/** What opens under an integration: the GitHub App's sign-in, or the one-time app form. */
export function IntegrationExtras({ bridge, apps, integration: i }: { bridge: Bridge; apps: Integrations; integration: IntegrationView }) {
  return (
    <>
      {i.sign_in === 'github_app' && !i.shared && (
        <GithubAppExtras bridge={bridge} integration={i} onCancel={() => apps.cancel(i)} />
      )}
      {apps.setup === i.id && (
        <AppForm
          bridge={bridge}
          integration={i}
          onSaved={() => {
            apps.setSetup(null)
            void apps.act({ ...i, needs_app: false })
          }}
        />
      )}
    </>
  )
}

/** Connect, disconnect and status for every integration in one profile. */
export function IntegrationsList({ bridge, profile = 'default' }: { bridge: Bridge; profile?: string }) {
  const apps = useIntegrations(bridge, profile)
  const { items, error, setup, setSetup, act } = apps
  return (
    <div className="integrations">
      {error && <div className="manage-error">{error}</div>}
      <ul className="profiles">
        {(items ?? []).map((i) => {
          const l = look(i)
          return (
            <li key={i.id} className="integration">
              <div className="row">
                <div className="main">
                  <div className="line1">
                    <span className="who">{i.name}</span>
                    <span className={`pill ${l.tone}`}>{l.label}</span>
                  </div>
                  <div className="dim blurb">{i.blurb}</div>
                  {i.note && i.state !== 'connected' && <div className="key-hint">{i.note}</div>}
                </div>
                <div className="row-actions">
                  {i.shared ? (
                    <small className="dim">{t('Shared · change it in Apps')}</small>
                  ) : (
                    <>
                  {i.state === 'disconnected' && !i.needs_app && i.app_console && (
                    <button className="btn link" onClick={() => setSetup(setup === i.id ? null : i.id)}>
                      {t('App…')}
                    </button>
                  )}
                  <button
                    className={`btn ${l.action === 'connect' || l.action === 'reconnect' ? 'primary' : ''}`}
                    onClick={() => act(i)}
                  >
                    {l.actionLabel}
                  </button>
                    </>
                  )}
                </div>
              </div>
              <IntegrationExtras bridge={bridge} apps={apps} integration={i} />
            </li>
          )
        })}
      </ul>
    </div>
  )
}

/** The one-time OAuth app for Slack or Google. */
export function AppForm({
  bridge,
  integration: i,
  onSaved,
}: {
  bridge: Bridge
  integration: IntegrationView
  onSaved(): void
}) {
  const [clientId, setClientId] = useState('')
  const [secret, setSecret] = useState('')
  const [error, setError] = useState<string | null>(null)
  const app = appName(i.id)
  return (
    <form
      className="app-form"
      onSubmit={(e) => {
        e.preventDefault()
        setError(null)
        bridge
          .api('PUT', `/v1/integrations/${i.id}/app`, { client_id: clientId, client_secret: secret || null })
          .then(onSaved, (e) => setError(errText(e)))
      }}
    >
      <ol className="dim">
        {setupSteps(i).map((s) => (
          <li key={s}>{s}</li>
        ))}
      </ol>
      {i.app_console && (
        <button type="button" className="btn link" onClick={() => bridge.openUrl(i.app_console!)}>
          {t('Open the {app} console ↗', { app })}
        </button>
      )}
      <input
        value={clientId}
        onChange={(e) => setClientId(e.target.value)}
        placeholder={t('Client ID')}
        aria-label={t('{app} client ID', { app })}
        autoComplete="off"
        spellCheck={false}
        required
      />
      {!publicClient(i.id) && (
        <input
          value={secret}
          onChange={(e) => setSecret(e.target.value)}
          placeholder={t('Client secret')}
          aria-label={t('{app} client secret', { app })}
          type="password"
          autoComplete="off"
        />
      )}
      {error && <div className="manage-error">{error}</div>}
      <div className="row-actions">
        <small className="dim">{t('Saved in your macOS Keychain, never in a profile folder.')}</small>
        <span style={{ flex: 1 }} />
        <button className="btn primary" type="submit">
          {t('Save and connect')}
        </button>
      </div>
    </form>
  )
}

/** The Integrations tab: pick a profile, then connect services to it. */
export function IntegrationsTab({ bridge, profiles }: { bridge: Bridge; profiles: ProfileView[] }) {
  const [profile, setProfile] = useState('default')
  return (
    <div className="manage-body">
      <div className="integrations-head">
        <p className="dim intro">
          {t('Mates in a profile can use the services connected to it. They ask you before each use of a service, so nothing is read, sent or changed without your yes.')}
        </p>
        {profiles.length > 1 && (
          <select value={profile} onChange={(e) => setProfile(e.target.value)} aria-label={t('Profile')}>
            {profiles.map((p) => (
              <option key={p.name} value={p.name}>
                {p.name}
              </option>
            ))}
          </select>
        )}
      </div>
      <IntegrationsList bridge={bridge} profile={profile} />
      <small className="dim">
        {t('Sign-ins are kept in your Keychain for this profile only. Mates started after you connect can use it.')}
      </small>
    </div>
  )
}
