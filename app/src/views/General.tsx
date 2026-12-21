// Settings → General: startup, what new mates start with, the keyboard
// shortcuts (every key in lib/keys.ts, grouped by where it works) and the
// language.

import { useEffect, useState } from 'react'
import type { Bridge } from '../lib/bridge.ts'
import { keyLabel, KEYS, SCOPES, sendKey, setSendKey, shownCaps, shownLabel, type KeyDef, type Scope, type SendKey } from '../lib/keys.ts'
import { t, LOCALES, languageChoice, type LanguageChoice, setLanguageChoice, systemLocale } from '../lib/i18n/index.ts'
import { loadAgents, offeredAgents, useAgents } from '../lib/agents.ts'
import { MODES } from '../lib/commands-builtin.ts'
import { loadDefaults, saveDefaults, useDefaults } from '../lib/defaults.ts'
import { shortPath } from '../lib/import.ts'
import { onOpen, setOnOpen, type OnOpen } from '../lib/stage.ts'
import { setSoundOn, soundOn } from '../lib/sound.ts'
import type { Defaults } from '../lib/types.ts'
import { Card, Menu, Page, Row, Section, Seg, Switch } from '../components/SettingsKit.tsx'

const GROUPS = (Object.keys(SCOPES) as Scope[])
  .map((scope) => ({ where: SCOPES[scope].where, keys: KEYS.filter((k: KeyDef) => k.scope === scope) }))
  .filter((g) => g.keys.length > 0)

const errorText = (e: unknown) => String((e as Error).message ?? e)

/** A switch kept in the shell: shows what the shell says, and goes back if it refuses. */
function useShellSwitch(get: () => Promise<boolean>, set: (on: boolean) => Promise<void>, setError: (e: string | null) => void) {
  const [on, setOn] = useState<boolean | null>(null)
  useEffect(() => {
    let live = true
    get().then((v) => live && setOn(v), () => {})
    return () => {
      live = false
    }
  }, [])
  const flip = (v: boolean) => {
    setOn(v)
    setError(null)
    set(v).catch((err) => {
      setOn(!v)
      setError(t('Couldn’t switch it: {error}', { error: errorText(err) }))
    })
  }
  return [on, flip] as const
}

export function General({ bridge }: { bridge: Bridge }) {
  const [error, setError] = useState<string | null>(null)
  const [atLogin, setAtLogin] = useShellSwitch(bridge.openAtLogin, bridge.setOpenAtLogin, setError)
  const [menuBar, setMenuBar] = useShellSwitch(bridge.menuBar, bridge.setMenuBar, setError)
  const [opening, setOpening] = useState<OnOpen>(onOpen)
  const [choice, setChoice] = useState<LanguageChoice>(languageChoice())
  const [keys, setKeys] = useState(false)
  const [sending, setSending] = useState<SendKey>(sendKey)
  const [sounds, setSounds] = useState(soundOn)
  const [auto, setAuto] = useState<{ on: boolean; signed: boolean } | null>(null)
  useEffect(() => {
    bridge.updateAuto().then(setAuto, () => {})
  }, [bridge])
  const agents = useAgents()
  const d = useDefaults()
  useEffect(() => {
    void loadAgents(bridge)
    void loadDefaults(bridge)
  }, [bridge])
  const save = (patch: Partial<Defaults>) => {
    if (!d) return
    setError(null)
    saveDefaults(bridge, { ...d, ...patch }).catch((e) => setError(errorText(e)))
  }
  const system = LOCALES.find((l) => l.tag === systemLocale())?.name ?? 'English'

  return (
    <Page title={t('General')}>
      {error && <p className="set-error">{error}</p>}
      <Section title={t('Startup')}>
        <Card>
          <Row title={t('Open ttyl when you log in')}>
            <Switch on={!!atLogin} disabled={atLogin === null} onChange={setAtLogin} label={t('Open ttyl when you log in')} />
          </Row>
          <Row title={t('Show ttyl in the menu bar')} hint={t('The crescent shows when a mate needs you.')}>
            <Switch on={!!menuBar} disabled={menuBar === null} onChange={setMenuBar} label={t('Show ttyl in the menu bar')} />
          </Row>
          <Row title={t('Keep mates working when the window is closed')} hint={t('ttyld keeps running in the background.')}>
            <Switch on disabled onChange={() => {}} label={t('Keep mates working when the window is closed')} />
          </Row>
          <Row title={t('When ttyl opens')}>
            <Menu
              value={opening}
              label={t('When ttyl opens')}
              options={[
                { value: 'restore', label: t('Restore the last workspaces') },
                { value: 'fresh', label: t('Start on the first workspace') },
              ]}
              onChange={(v) => (setOnOpen(v), setOpening(v))}
            />
          </Row>
        </Card>
      </Section>
      {d && agents.length > 0 && (
        <Section title={t('New mates')}>
          <Card>
            <Row title={t('Default agent')} hint={t('You can change it for each mate.')}>
              <Seg
                value={d.agent}
                label={t('Agent for new mates')}
                options={offeredAgents(agents, d.agent).map((a) => ({ value: a.id, label: a.label }))}
                onChange={(agent) => save({ agent })}
              />
            </Row>
            <Row title={t('Default folder for new workspaces')}>
              <button
                type="button"
                className="set-fld set-pick mono"
                aria-label={t('Default folder for new workspaces')}
                onClick={async () => {
                  const picked = await bridge.pickFolder(d.clone_folder ?? undefined).catch(() => null)
                  if (picked) save({ clone_folder: picked })
                }}
              >
                {shortPath(d.clone_folder ?? '~/ttyl/repos')}
                <svg aria-hidden width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M6 9l6 6 6-6" />
                </svg>
              </button>
              {d.clone_folder != null && (
                <button type="button" className="btn link" onClick={() => save({ clone_folder: null })}>
                  {t('Reset')}
                </button>
              )}
            </Row>
            <Row title={t('Ask before a mate runs a command')}>
              <Menu
                value={d.permission_mode}
                label={t('Permissions for new mates')}
                options={MODES.map((m) => ({ value: m.id, label: m.label }))}
                onChange={(permission_mode) => save({ permission_mode })}
              />
            </Row>
          </Card>
        </Section>
      )}
      <Section title={t('Composer')}>
        <Card>
          <Row title={t('Send a message with')} hint={sending === 'mod-enter' ? t('Enter makes a new line. {key} sends to the background.', { key: keyLabel('Alt+Mod+Enter') }) : undefined}>
            <Seg
              value={sending}
              label={t('Send a message with')}
              options={[
                { value: 'enter' as SendKey, label: t('Enter') },
                { value: 'mod-enter' as SendKey, label: t('{mod} Enter', { mod: keyLabel('Mod') }) },
              ]}
              onChange={(v) => (setSendKey(v), setSending(v))}
            />
          </Row>
          <Row title={t('Interface sounds')} hint={t('Steering plays soft clicks and tones.')}>
            <Switch on={sounds} onChange={(on) => (setSoundOn(on), setSounds(on))} label={t('Interface sounds')} />
          </Row>
          <Row title={t('Keyboard shortcuts')} hint={t('Every action has a key.')}>
            <button type="button" className="btn" aria-expanded={keys} onClick={() => setKeys(!keys)}>
              {keys ? t('Hide') : t('View all')}
            </button>
          </Row>
          {keys &&
            GROUPS.map((g) => (
              <div key={g.where} className="set-row set-keys">
                <span className="set-keys-where">{g.where}</span>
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
        </Card>
      </Section>
      <Section title={t('Language and updates')}>
        <Card>
          <Row title={t('Language')}>
            <Menu
              value={choice}
              label={t('Language')}
              options={[
                { value: 'system' as LanguageChoice, label: t('Same as macOS ({language})', { language: system }) },
                ...LOCALES.map((l) => ({ value: l.tag as LanguageChoice, label: l.name })),
              ]}
              onChange={(c) => {
                setChoice(c)
                void setLanguageChoice(c, (x) => bridge.setLanguage(x)).catch(() => {})
              }}
            />
          </Row>
          <Row title={t('Install updates automatically')} hint={auto && !auto.signed ? t('Updates need a signed release; see docs/RELEASING.md.') : undefined}>
            <Switch
              on={!!auto?.on && auto.signed}
              disabled={!auto?.signed}
              label={t('Install updates automatically')}
              onChange={(on) => {
                setAuto((a) => a && { ...a, on })
                setError(null)
                bridge.updateSetAuto(on).catch((e) => {
                  setAuto((a) => a && { ...a, on: !on })
                  setError(t('Couldn’t switch it: {error}', { error: errorText(e) }))
                })
              }}
            />
          </Row>
        </Card>
      </Section>
      <Section title={t('Privacy')}>
        <Card>
          <Row title={t('ttyl sends no usage data')} hint={t('No analytics and no crash reports, so there is nothing to turn off.')} />
        </Card>
      </Section>
    </Page>
  )
}
