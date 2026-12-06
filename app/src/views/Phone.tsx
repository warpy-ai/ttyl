// Phone: reach this Mac's mates from a paired phone over Tailscale
// (docs/SPEC.md, "Remote access"). Off until you turn it on; then ttyld
// listens on this Mac's Tailscale address only, and a phone gets in by
// scanning a one-time code shown here.

import { useCallback, useEffect, useState } from 'react'
import type { Bridge } from '../lib/bridge.ts'
import { tailscaleStep, type TailscaleCheck } from '../lib/setup.ts'
import type { RemoteView } from '../lib/types.ts'
import { t, tx } from '../lib/i18n/index.ts'
import { Card, Page, Row, Section, Switch } from '../components/SettingsKit.tsx'

function ago(ms: number, now: number): string {
  const s = Math.max(0, Math.round((now - ms) / 1000))
  if (s < 90) return t('just now')
  const m = Math.round(s / 60)
  if (m < 90) return t('{n} min ago', { n: m })
  const h = Math.round(m / 60)
  if (h < 36) return t('{n} h ago', { n: h })
  return t('{n} days ago', { n: Math.round(h / 24) })
}

/** How often to look again while Tailscale installs or starts in Terminal. */
const POLL_MS = 3000
/** How long to keep looking after a button press. */
const WAIT_LIMIT_MS = 120_000

/**
 * Why phone access can't start yet, and the one button that fixes it:
 * install Tailscale, start it (the command-line install runs its daemon in
 * Terminal), open the app, or sign in. Same actions as setup's Phone page.
 */
function TailscaleFix({ bridge, error, recheck }: { bridge: Bridge; error: string; recheck: () => void }) {
  const [ts, setTs] = useState<TailscaleCheck | null>(null)
  const [waiting, setWaiting] = useState(false)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState<string | null>(null)
  const refresh = useCallback(async () => {
    try {
      setTs(await bridge.tailscaleStatus())
    } catch {
      // Keep the last answer; ttyld's own error still shows.
    }
  }, [bridge])
  useEffect(() => {
    void refresh()
    // Coming back from Terminal or Tailscale: look again.
    return bridge.onFocusChange((f) => f && void refresh())
  }, [bridge, refresh])
  const step = ts ? tailscaleStep(ts) : null
  useEffect(() => {
    if (!waiting || step === 'ready') return
    const poll = setInterval(() => void refresh(), POLL_MS)
    const stop = setTimeout(() => setWaiting(false), WAIT_LIMIT_MS)
    return () => {
      clearInterval(poll)
      clearTimeout(stop)
    }
  }, [waiting, step, refresh])
  // Tailscale came up: have ttyld look now instead of in a few seconds.
  useEffect(() => {
    if (step === 'ready') {
      setWaiting(false)
      recheck()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step])

  const run = async (action: string) => {
    setBusy(true)
    setFailed(null)
    try {
      await bridge.setupRun(action)
      setWaiting(true)
    } catch (e) {
      setFailed(String((e as Error).message ?? e))
    } finally {
      setBusy(false)
    }
  }

  const cli = ts?.kind === 'cli'
  let headline: string
  let how: React.ReactNode = null
  let button: React.ReactNode = null
  switch (step) {
    case 'install':
      headline = t('Tailscale isn’t installed on this Mac.')
      how = ts?.install
        ? tx('Runs {command} in Terminal. macOS asks for your password once.', {
            command: <code className="mono">{ts.install}</code>,
          })
        : t('Opens Tailscale in the Mac App Store.')
      button = (
        <button className="btn pri" disabled={busy} onClick={() => void run('tailscale:install')}>
          {waiting ? t('Open again') : t('Install Tailscale')}
        </button>
      )
      break
    case 'sign-in':
    case 'turn-on':
    case 'open':
      headline =
        step === 'sign-in'
          ? t('Sign in to Tailscale to put this Mac on your tailnet.')
          : step === 'turn-on'
            ? t('Tailscale is turned off.')
            : t('Tailscale isn’t running on this Mac.')
      how =
        cli && ts?.start
          ? tx('Runs {command} in Terminal. It asks for your password, then shows a link to sign in. Use the same account on your iPhone.', {
              command: <code className="mono">{ts.start}</code>,
            })
          : step === 'sign-in'
            ? t('Use the same account on your iPhone. Google, Apple, GitHub and Microsoft sign-ins all work.')
            : t('Opens Tailscale. Turn it on from its menu bar icon.')
      button = (
        <button className="btn pri" disabled={busy} onClick={() => void run('tailscale:open')}>
          {step === 'sign-in' && !cli ? t('Sign in') : cli ? t('Start Tailscale') : t('Open Tailscale')}
        </button>
      )
      break
    default:
      // Tailscale looks fine from here (or we don't know yet): show what
      // ttyld itself ran into.
      headline = error
  }

  return (
    <>
      <Row
        className="phone-fix"
        title={headline}
        hint={
          (how || waiting) && (
            <>
              {how}
              {waiting && step !== 'ready' && <> {t('Waiting for Tailscale… this page checks again on its own.')}</>}
            </>
          )
        }
      >
        <span className="set-actions">
          {button}
          <button
            className="btn"
            disabled={busy}
            onClick={() => {
              void refresh()
              recheck()
            }}
          >
            {t('Check again')}
          </button>
        </span>
      </Row>
      {failed && (
        <Row>
          <span className="set-error">{failed}</span>
        </Row>
      )}
    </>
  )
}

export function PhoneTab({ bridge }: { bridge: Bridge }) {
  const [r, setR] = useState<RemoteView | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [confirm, setConfirm] = useState<string | null>(null)
  const [now, setNow] = useState(Date.now())

  useEffect(() => {
    let live = true
    bridge
      .api<RemoteView>('GET', '/v1/remote')
      .then((x) => live && setR(x))
      .catch((e) => live && setError(String((e as Error).message ?? e)))
    const off = bridge.onEvent((ev) => {
      if (ev && ev.type === 'remote') setR(ev.remote)
    })
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => {
      live = false
      off()
      clearInterval(t)
    }
  }, [bridge])

  const call = async (method: string, path: string, body?: unknown) => {
    setError(null)
    setBusy(true)
    try {
      setR(await bridge.api<RemoteView>(method, path, body))
    } catch (e) {
      setError(String((e as Error).message ?? e))
    } finally {
      setBusy(false)
    }
  }

  const pairing = r?.pairing && r.pairing.expires_at > now ? r.pairing : null
  const left = pairing ? Math.max(0, Math.round((pairing.expires_at - now) / 1000)) : 0
  const ready = r?.enabled && !r.error && r.tailnet && r.listening.length > 0 ? r.tailnet : null

  return (
    <Page title={t('Phone')}>
      {error && <p className="set-error">{error}</p>}
      <Section title={t('Reach this Mac from your phone')}>
        <Card>
          <Row title={t('Phone access')} hint={t('Your mates keep running on this Mac. Your phone connects over Tailscale.')}>
            <Switch
              on={!!r?.enabled}
              disabled={!r || busy}
              onChange={(enabled) => void call('PUT', '/v1/remote', { enabled })}
              label={t('Reach this Mac from your phone')}
            />
          </Row>
          {r?.enabled &&
            (r.error ? (
              <TailscaleFix bridge={bridge} error={r.error} recheck={() => void call('PUT', '/v1/remote', { enabled: true })} />
            ) : ready ? (
              <Row
                title={t('Tailscale is on')}
                hint={tx('This Mac is on your tailnet as {host}. Only devices signed in as {login} get in.', {
                  host: <span className="mono">{ready.dns_name.split('.')[0]}</span>,
                  login: <span className="mono">{ready.login}</span>,
                })}
              >
                <span className="phone-on">{t('Connected')}</span>
              </Row>
            ) : (
              <Row title={t('Looking for Tailscale…')} />
            ))}
        </Card>
      </Section>

      {ready && (
        <Section title={t('Pair a phone')}>
          <Card>
            {pairing ? (
              <div className="set-row phone-pair">
                <span className="phone-qr" role="img" aria-label={t('Pairing QR code')} dangerouslySetInnerHTML={{ __html: pairing.qr_svg }} />
                <span className="set-l">
                  <b>{t('Scan this with ttyl on your phone.')}</b>
                  <span className="dim">
                    {t('Works once, for {time} more.', {
                      time: `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`,
                    })}{' '}
                    {tx('Or type the code {code}', { code: <span className="mono phone-code">{pairing.code}</span> })}
                  </span>
                  <span className="set-actions">
                    <button className="btn" disabled={busy} onClick={() => void call('POST', '/v1/remote/pair')}>
                      {t('New code')}
                    </button>
                    <button className="btn" disabled={busy} onClick={() => void call('DELETE', '/v1/remote/pair')}>
                      {t('Cancel')}
                    </button>
                  </span>
                </span>
              </div>
            ) : (
              <Row title={t('Show a pairing code')} hint={t('Scan it with ttyl on your phone. It works once, for five minutes.')}>
                <button className="btn pri" disabled={busy} onClick={() => void call('POST', '/v1/remote/pair')}>
                  {t('Pair a phone…')}
                </button>
              </Row>
            )}
          </Card>
        </Section>
      )}

      {r && r.devices.length > 0 && (
        <Section title={t('Paired')}>
          <Card>
            {r.devices.map((d) => (
              <Row
                key={d.id}
                title={d.name}
                hint={d.last_seen_at ? t('Last seen {when}', { when: ago(d.last_seen_at, now) }) : t('Paired {when}', { when: ago(d.created_at, now) })}
              >
                {confirm === d.id ? (
                  <button
                    className="btn danger"
                    onClick={() => {
                      setConfirm(null)
                      void call('DELETE', `/v1/remote/devices/${encodeURIComponent(d.id)}`)
                    }}
                  >
                    {t('Remove {name}', { name: d.name })}
                  </button>
                ) : (
                  <button className="btn" onClick={() => setConfirm(d.id)}>
                    {t('Remove')}
                  </button>
                )}
              </Row>
            ))}
          </Card>
        </Section>
      )}

      <p className="set-note">
        {t(
          'A paired phone can read mates and messages, answer questions and approvals, send messages and stop a mate. Workspaces, profiles, plugins and integrations stay on this Mac. This Mac has to be awake: ttyl keeps it from idle-sleeping while a mate works, but closing the lid still sleeps it.',
        )}
      </p>
    </Page>
  )
}
