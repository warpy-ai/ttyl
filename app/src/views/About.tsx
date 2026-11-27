// "About" in the manage window: what ttyl is, and the credits its
// third-party pieces ask for (app/THIRD_PARTY.md).

import { useState } from 'react'
import type { Bridge } from '../lib/bridge.ts'
import { t, LOCALES, languageChoice, type LanguageChoice, setLanguageChoice, systemLocale } from '../lib/i18n/index.ts'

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
  const [choice, setChoice] = useState<LanguageChoice>(languageChoice())
  const system = LOCALES.find((l) => l.tag === systemLocale())?.name ?? 'English'
  return (
    <div className="manage-body about">
      <section>
        <h3>ttyl</h3>
        <p className="dim">{t('Talk to you later. A team of mates on your Mac.')}</p>
      </section>
      <section className="language">
        <h3>{t('Language')}</h3>
        <select
          value={choice}
          aria-label={t('Language')}
          onChange={(e) => {
            const c = e.target.value as LanguageChoice
            setChoice(c)
            void setLanguageChoice(c, (x) => bridge.setLanguage(x)).catch(() => {})
          }}
        >
          <option value="system">{t('Same as macOS ({language})', { language: system })}</option>
          {LOCALES.map((l) => (
            <option key={l.tag} value={l.tag}>
              {l.name}
            </option>
          ))}
        </select>
        <p className="dim">
          {t(
            'Menus, notifications and new mates follow it. Mates always answer in the language you write to them in.',
          )}
        </p>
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
