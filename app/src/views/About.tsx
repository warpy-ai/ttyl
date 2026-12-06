// "About" in the manage window: what ttyl is, and the credits its
// third-party pieces ask for (app/THIRD_PARTY.md).

import type { Bridge } from '../lib/bridge.ts'
import { t } from '../lib/i18n/index.ts'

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
  const open = (url: string) => void bridge.openUrl(url).catch(() => {})
  return (
    <div className="manage-body about">
      <section>
        <h3>ttyl</h3>
        <p className="dim">{t('Talk to you later. A team of mates on your Mac.')}</p>
      </section>
      <section>
        <h3>{t('Credits')}</h3>
        <ul>
          {CREDITS.map((c) => (
            <li key={c.name}>
              <button className="link" onClick={() => open(c.url)}>
                {c.name} · {c.url.replace('https://', '')}
              </button>
              <div className="dim">{c.what}</div>
            </li>
          ))}
        </ul>
      </section>
    </div>
  )
}
