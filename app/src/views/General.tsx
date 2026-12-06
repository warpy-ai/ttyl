// "General" in settings: the language, and every key in the key table
// (lib/keys.ts), grouped by where it works.

import { useEffect, useState } from 'react'
import type { Bridge } from '../lib/bridge.ts'
import { KEYS, SCOPES, shownCaps, shownLabel, type KeyDef, type Scope } from '../lib/keys.ts'
import { t, LOCALES, languageChoice, type LanguageChoice, setLanguageChoice, systemLocale } from '../lib/i18n/index.ts'
import { NewDefaults } from './NewDefaults.tsx'

const GROUPS = (Object.keys(SCOPES) as Scope[])
  .map((scope) => ({ where: SCOPES[scope].where, keys: KEYS.filter((k: KeyDef) => k.scope === scope) }))
  .filter((g) => g.keys.length > 0)

export function General({ bridge }: { bridge: Bridge }) {
  const [choice, setChoice] = useState<LanguageChoice>(languageChoice())
  const [atLogin, setAtLogin] = useState(false)
  const [loginError, setLoginError] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    bridge.openAtLogin().then((on) => live && setAtLogin(on), () => {})
    return () => {
      live = false
    }
  }, [bridge])
  const system = LOCALES.find((l) => l.tag === systemLocale())?.name ?? 'English'
  return (
    <div className="manage-body voice-settings general">
      <section>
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
        <small className="dim">
          {t(
            'Menus, notifications and new mates follow it. Mates always answer in the language you write to them in.',
          )}
        </small>
      </section>
      <section>
        <div className="alerts-head">
          <h3>{t('Open ttyl at login')}</h3>
          <label className="switch" title={atLogin ? t('On') : t('Off')}>
            <input
              type="checkbox"
              checked={atLogin}
              onChange={(e) => {
                const on = e.target.checked
                setAtLogin(on)
                setLoginError(null)
                bridge.setOpenAtLogin(on).catch((err) => {
                  setAtLogin(!on)
                  setLoginError(t('Couldn’t switch it: {error}', { error: String((err as Error).message ?? err) }))
                })
              }}
              aria-label={t('Open ttyl at login')}
            />
            <span />
          </label>
        </div>
        <small className="dim">{t('ttyld starts at login either way, so mates and routines keep running.')}</small>
        {loginError && <div className="manage-error">{loginError}</div>}
      </section>
      <NewDefaults bridge={bridge} />
      <section className="shortcuts">
        <h3>{t('Keyboard shortcuts')}</h3>
        {GROUPS.map((g) => (
          <div key={g.where}>
            <h4>{g.where}</h4>
            <ul>
              {g.keys.map((k) => (
                <li key={k.id}>
                  <span className="caps">
                    {shownCaps(k).map((c) => (
                      <kbd key={c}>{c}</kbd>
                    ))}
                  </span>
                  <span>{shownLabel(k)}</span>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </section>
    </div>
  )
}
