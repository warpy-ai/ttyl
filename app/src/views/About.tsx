// "About" in settings: what ttyl is, the app's and ttyld's versions, and
// the credits its third-party pieces ask for (app/THIRD_PARTY.md).

import { useEffect, useState } from 'react'
import type { Bridge } from '../lib/bridge.ts'
import { t } from '../lib/i18n/index.ts'
import { Card, Page, Row, Section } from '../components/SettingsKit.tsx'

const CREDITS: { name: string; url: string; what: string }[] = [
  {
    name: 'Rare UI',
    url: 'https://rareui.com',
    what: t(
      'The activity line, streaming replies, web searches, the voice orb, code blocks, the team activity graph and the sidebars. © 2026 Swami Malode.',
    ),
  },
]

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
      <Section title={t('More')}>
        <Card>
          <Row title={t('Credits')}>
            <button type="button" className="btn" aria-expanded={credits} onClick={() => setCredits(!credits)}>
              {credits ? t('Hide') : t('View all')}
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
        </Card>
      </Section>
    </Page>
  )
}
