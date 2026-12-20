// "About" in settings: what ttyl is, the app's and ttyld's versions, and
// the credits its third-party pieces ask for (app/THIRD_PARTY.md).

import { useEffect, useState } from 'react'
import type { Bridge } from '../lib/bridge.ts'
import { t } from '../lib/i18n/index.ts'
import { Card, Page, Row, Section } from '../components/SettingsKit.tsx'
import { ago } from '../lib/store.ts'
import { useUpdates, type UpdateRow } from '../lib/updates.ts'

const CREDITS: { name: string; url: string; what: string }[] = [
  {
    name: 'Rare UI',
    url: 'https://rareui.com',
    what: t(
      'The activity line, streaming replies, web searches, the voice orb, code blocks, the team activity graph and the sidebars. © 2026 Swami Malode.',
    ),
  },
]

function UpdatesRow({ bridge }: { bridge: Bridge }) {
  const { row, checked, check, install } = useUpdates(bridge)
  const when = checked === null ? undefined : Date.now() - checked < 60_000 ? t('Checked just now') : t('Checked {time} ago', { time: ago(checked) })
  const again = (r: UpdateRow) => (
    <button type="button" className="btn" disabled={r.state === 'checking'} onClick={check}>
      {r.state === 'failed' ? t('Try again') : t('Check again')}
    </button>
  )
  switch (row.state) {
    case 'checking':
      return <Row title={t('Checking for updates…')} hint={when}>{again(row)}</Row>
    case 'unsigned':
      return <Row title={t('Updates need a signed release')} hint={t('See docs/RELEASING.md.')} />
    case 'current':
      return <Row title={t('ttyl is up to date')} hint={when}>{again(row)}</Row>
    case 'available':
      return (
        <Row title={t('ttyl {version} is ready', { version: row.version })} hint={t('It installs, then ttyl restarts.')}>
          <button type="button" className="btn primary" onClick={() => install(row.version)}>
            {t('Install and restart')}
          </button>
        </Row>
      )
    case 'installing':
      return <Row title={t('Installing ttyl {version}…', { version: row.version })} hint={t('ttyl restarts when it’s done.')} />
    case 'failed':
      return <Row title={t('Couldn’t reach the updates')} hint={row.error}>{again(row)}</Row>
  }
}

/** Reset this Mac: a typed "reset" confirms; the app goes away and comes back as a first run. */
function ResetRow({ bridge }: { bridge: Bridge }) {
  const [ready, setReady] = useState(false)
  const [asking, setAsking] = useState(false)
  const [typed, setTyped] = useState('')
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    bridge.resetReady().then((r) => setReady(r.ready), () => setReady(false))
  }, [bridge])
  const go = () => {
    setError(null)
    bridge.resetMac(typed).catch((e) => setError(String((e as Error).message ?? e)))
  }
  const ok = typed.trim().toLowerCase() === 'reset'
  return (
    <>
      <Row
        title={t('Reset this Mac')}
        hint={ready ? t('Wipes ttyl’s state for a fresh first run.') : t('From a checkout, run scripts/reset-local.sh.')}
      >
        {!asking && (
          <button type="button" className="btn about-reset" disabled={!ready} onClick={() => setAsking(true)}>
            {t('Reset…')}
          </button>
        )}
      </Row>
      {asking && (
        <Row
          title={t('Type {word} to confirm', { word: 'reset' })}
          hint={error ?? t('Stops ttyld, deletes every mate, profile, routine, sign-in and setting, then opens ttyl again. The app and its macOS permissions stay.')}
        >
          <input
            className="about-reset-input"
            aria-label={t('Type {word} to confirm', { word: 'reset' })}
            value={typed}
            autoFocus
            onChange={(e) => setTyped(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && ok) go()
              if (e.key === 'Escape') setAsking(false)
            }}
          />
          <button type="button" className="btn" onClick={() => (setAsking(false), setTyped(''), setError(null))}>
            {t('Cancel')}
          </button>
          <button type="button" className="btn danger" disabled={!ok} onClick={go}>
            {t('Reset this Mac')}
          </button>
        </Row>
      )}
    </>
  )
}

export function About({ bridge }: { bridge: Bridge }) {
  const [app, setApp] = useState<string | null>(null)
  const [ttyld, setTtyld] = useState<string | null>(null)
  const [credits, setCredits] = useState(false)
  useEffect(() => {
    let live = true
    bridge.appVersion().then((v) => live && setApp(v), () => {})
    bridge.api<{ version?: unknown }>('GET', '/v1/version').then((v) => live && typeof v?.version === 'string' && setTtyld(v.version), () => {})
    return () => {
      live = false
    }
  }, [bridge])
  const open = (url: string) => void bridge.openUrl(url).catch(() => {})
  const versions = [app && t('Version {version}', { version: app }), ttyld && `ttyld ${ttyld}`].filter(Boolean).join(' · ')

  return (
    <Page title={t('About')}>
      <Card className="about-hero">
        <span className="mono about-name">ttyl</span>
        <p className="about-line">{t('Talk to you later. A team of mates on your Mac.')}</p>
        {versions && <p className="dim">{versions}</p>}
      </Card>
      <Section title={t('Updates')}>
        <Card>
          <UpdatesRow bridge={bridge} />
        </Card>
      </Section>
      <Section title={t('More')}>
        <Card>
          <Row title={t('Credits')}>
            <button type="button" className="btn" aria-expanded={credits} onClick={() => setCredits(!credits)}>
              {credits ? t('Hide') : t('verb|Open')}
            </button>
          </Row>
          {credits &&
            CREDITS.map((c) => (
              <Row
                key={c.name}
                title={
                  <button type="button" className="about-link" onClick={() => open(c.url)}>
                    {c.name} · {c.url.replace('https://', '')}
                  </button>
                }
                hint={c.what}
              />
            ))}
          <ResetRow bridge={bridge} />
        </Card>
      </Section>
    </Page>
  )
}
