// Settings → Profiles: the folders mates run in, each with a persona,
// memory, skills, connectors and how it runs (docs/SPEC.md). A profile's
// name opens its folder and its removal; an API-key profile's key lives in
// its folder's `.env`, which ttyl never reads.

import { Fragment, useEffect, useState } from 'react'
import type { Bridge } from '../lib/bridge.ts'
import type { ProfileMode, ProfileView } from '../lib/types.ts'
import { t, tn, tx } from '../lib/i18n/index.ts'
import { Card, Menu, Page, Row, Section, Seg } from '../components/SettingsKit.tsx'
import { loadDefaults, saveDefaults, useDefaults } from '../lib/defaults.ts'

const errorText = (e: unknown) => String((e as Error).message ?? e)

const MODES: { value: ProfileMode; label: string; title: string }[] = [
  { value: 'subscription', label: t('Plan'), title: t('Runs Claude Code on your Pro or Max plan') },
  { value: 'api_key', label: t('API key'), title: t('Runs the Agent SDK on a Console API key: instant, billed per token') },
]

export function Profiles({ bridge, version }: { bridge: Bridge; version: number }) {
  const [items, setItems] = useState<ProfileView[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [opened, setOpened] = useState<string | null>(null)
  const [confirm, setConfirm] = useState<string | null>(null)
  const [adding, setAdding] = useState(false)
  const [name, setName] = useState('')
  const [from, setFrom] = useState('default')
  const reload = () =>
    bridge.api<ProfileView[]>('GET', '/v1/profiles').then(
      (x) => (setItems(x), setError(null)),
      (e) => setError(errorText(e)),
    )
  useEffect(() => {
    void reload()
  }, [bridge, version])
  const defaults = useDefaults()
  useEffect(() => void loadDefaults(bridge), [bridge])
  const startIn = (profile: string) => defaults && saveDefaults(bridge, { ...defaults, profile }).catch((e) => setError(errorText(e)))

  const act = async (fn: () => Promise<unknown>) => {
    setError(null)
    try {
      await fn()
      await reload()
      return true
    } catch (e) {
      setError(errorText(e))
      return false
    }
  }
  const list = items ?? []
  const keyed = list.filter((p) => p.mode === 'api_key')

  return (
    <Page
      title={t('Profiles')}
      actions={
        <button type="button" className="btn" onClick={() => setAdding(true)}>
          {t('New profile')}
        </button>
      }
    >
      <p className="set-intro">{t('A profile is the account, persona and settings a mate starts with.')}</p>
      {error && <p className="set-error">{error}</p>}
      <Section title={t('Profiles')}>
        <Card>
          {list.map((p) => {
            const busy = p.open + p.routines > 0
            const open = opened === p.name
            return (
              <Fragment key={p.name}>
                <div className="set-row set-pf" onClick={(e) => !(e.target as HTMLElement).closest('button') && setOpened(open ? null : p.name)}>
                  <span className="set-l">
                    <button type="button" className="set-pf-name" aria-expanded={open} onClick={() => setOpened(open ? null : p.name)}>
                      {p.name}
                    </button>
                    <span className="dim">{MODES.find((m) => m.value === p.mode)?.title}</span>
                  </span>
                  <span className="dim">{p.open ? tn(p.open, '{n} mate', '{n} mates') : t('No mates')}</span>
                  <Seg
                    value={p.mode}
                    label={t('How {name} runs', { name: p.name })}
                    options={MODES}
                    onChange={(mode) => void act(() => bridge.api('PATCH', `/v1/profiles/${p.name}`, { mode }))}
                  />
                </div>
                {open && (
                  <div className="set-row set-pf-more">
                    <span className="set-l">
                      <span className="mono dim">{p.path}</span>
                    </span>
                    {p.name !== 'default' &&
                      (confirm === p.name ? (
                        <button type="button" className="btn danger" onClick={() => void act(() => bridge.api('DELETE', `/v1/profiles/${p.name}`))}>
                          {t('Move to trash')}
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="btn danger-text"
                          disabled={busy}
                          title={busy ? t('Close its mates and move its routines first') : t('Moves the folder to profiles/.trash')}
                          onClick={() => setConfirm(p.name)}
                        >
                          {t('Remove…')}
                        </button>
                      ))}
                  </div>
                )}
              </Fragment>
            )
          })}
          {adding && (
            <form
              className="set-row set-pf-new"
              onSubmit={(e) => {
                e.preventDefault()
                void act(() => bridge.api('POST', '/v1/profiles', { name, from })).then((ok) => ok && (setName(''), setAdding(false)))
              }}
            >
              <input
                value={name}
                onChange={(e) => setName(e.target.value.toLowerCase())}
                placeholder={t('new profile name')}
                aria-label={t('New profile name')}
                maxLength={32}
                autoFocus
                required
              />
              <Menu value={from} label={t('Copy from')} options={list.map((p) => ({ value: p.name, label: t('copy from {name}', { name: p.name }) }))} onChange={setFrom} />
              <button type="button" className="btn" onClick={() => setAdding(false)}>
                {t('Cancel')}
              </button>
              <button type="submit" className="btn pri">
                {t('Create')}
              </button>
              <span className="dim set-pf-hint">
                {t('Copies the persona, skills, connectors, settings and mode. Memory and keys stay behind. A mode change applies to mates started after it.')}
              </span>
            </form>
          )}
        </Card>
      </Section>
      {list.length > 0 && (
        <Section title={t('Default')}>
          <Card>
            <Row title={t('New mates start in')}>
              <Menu
                value={list.some((p) => p.name === defaults?.profile) ? defaults!.profile! : 'default'}
                label={t('New mates start in')}
                options={list.map((p) => ({ value: p.name, label: p.name }))}
                onChange={startIn}
              />
            </Row>
          </Card>
        </Section>
      )}
      {keyed.length > 0 && (
        <Section title={t('API key')}>
          <Card>
            {keyed.map((p) => (
              <Row
                key={p.name}
                title={keyed.length > 1 ? p.name : t('API key')}
                hint={
                  p.key_set
                    ? tx('Saved in {file}.', { file: <span className="mono">{p.key_file}</span> })
                    : tx('Add {key} to {file} and make it private ({chmod}). ttyl never reads or stores it.', {
                        key: <span className="mono">ANTHROPIC_API_KEY=…</span>,
                        file: <span className="mono">{p.key_file}</span>,
                        chmod: <span className="mono">chmod 600</span>,
                      })
                }
              >
                {!p.key_set && <span className="set-pf-missing">{t('Missing')}</span>}
              </Row>
            ))}
          </Card>
        </Section>
      )}
    </Page>
  )
}
