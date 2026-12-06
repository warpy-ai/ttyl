// Settings → Profiles: the folders mates run in, each with a persona,
// memory, skills, connectors and how it runs (docs/SPEC.md).

import { useEffect, useState } from 'react'
import type { Bridge } from '../lib/bridge.ts'
import type { ProfileMode, ProfileView } from '../lib/types.ts'
import { t, tn, tx } from '../lib/i18n/index.ts'

function useList<T extends { id?: string; name?: string }>(bridge: Bridge, path: string, deps: unknown[] = []) {
  const [items, setItems] = useState<T[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const reload = () =>
    bridge
      .api<T[]>('GET', path)
      .then((x) => {
        setItems(x)
        setError(null)
      })
      .catch((e) => setError(String((e as Error).message ?? e)))
  useEffect(() => {
    void reload()
  }, [bridge, path, ...deps])
  return { items, setItems, error, reload }
}


const MODES: { mode: ProfileMode; label: string; title: string }[] = [
  { mode: 'subscription', label: t('Plan'), title: t('Runs Claude Code on your Pro or Max plan') },
  { mode: 'api_key', label: t('API key'), title: t('Runs the Agent SDK on a Console API key: instant, billed per token') },
]

export function Profiles({ bridge, version }: { bridge: Bridge; version: number }) {
  const list = useList<ProfileView>(bridge, '/v1/profiles', [version])
  const [name, setName] = useState('')
  const [from, setFrom] = useState('default')
  const [error, setError] = useState<string | null>(null)
  const [confirm, setConfirm] = useState<string | null>(null)

  const act = async (fn: () => Promise<unknown>) => {
    setError(null)
    try {
      await fn()
      await list.reload()
    } catch (e) {
      setError(String((e as Error).message ?? e))
    }
  }

  return (
    <div className="manage-body">
      <p className="dim intro">
        {t(
          'A profile is a folder with a persona, memory, skills and connectors. Mates in the same profile share its memory.',
        )}
      </p>
      {list.error && <div className="manage-error">{list.error}</div>}
      <ul className="profiles">
        {(list.items ?? []).map((p) => {
          const busy = p.open + p.routines > 0
          return (
            <li key={p.name}>
              <div className="main">
                <div className="line1">
                  <span className="who">{p.name}</span>
                  <span className="dim">
                    {t('{n} open', { n: p.open })} · {tn(p.routines, '{n} routine', '{n} routines')}
                  </span>
                </div>
                <div className="mono dim path">{p.path}</div>
                {p.mode === 'api_key' && !p.key_set && (
                  <div className="key-hint">
                    {tx('Add {key} to {file} and make it private ({chmod}). ttyl never reads or stores it.', {
                      key: <span className="mono">ANTHROPIC_API_KEY=…</span>,
                      file: <span className="mono">{p.key_file}</span>,
                      chmod: <span className="mono">chmod 600</span>,
                    })}
                  </div>
                )}
              </div>
              <div className="row-actions">
                <div className="seg" role="radiogroup" aria-label={t('How {name} runs', { name: p.name })}>
                  {MODES.map((m) => (
                    <button
                      key={m.mode}
                      role="radio"
                      aria-checked={p.mode === m.mode}
                      className={p.mode === m.mode ? 'on' : ''}
                      title={m.title}
                      onClick={() =>
                        p.mode !== m.mode && act(() => bridge.api('PATCH', `/v1/profiles/${p.name}`, { mode: m.mode }))
                      }
                    >
                      {m.label}
                    </button>
                  ))}
                </div>
                {p.name !== 'default' &&
                  (confirm === p.name ? (
                    <button className="btn danger" onClick={() => act(() => bridge.api('DELETE', `/v1/profiles/${p.name}`))}>
                      {t('Move to trash')}
                    </button>
                  ) : (
                    <button
                      className="btn"
                      disabled={busy}
                      title={busy ? t('Close its mates and move its routines first') : t('Moves the folder to profiles/.trash')}
                      onClick={() => setConfirm(p.name)}
                    >
                      {t('Remove…')}
                    </button>
                  ))}
              </div>
            </li>
          )
        })}
      </ul>
      {error && <div className="manage-error">{error}</div>}
      <form
        className="new-profile"
        onSubmit={(e) => {
          e.preventDefault()
          void act(() => bridge.api('POST', '/v1/profiles', { name, from })).then(() => setName(''))
        }}
      >
        <input
          value={name}
          onChange={(e) => setName(e.target.value.toLowerCase())}
          placeholder={t('new profile name')}
          aria-label={t('New profile name')}
          maxLength={32}
          required
        />
        <select value={from} onChange={(e) => setFrom(e.target.value)} aria-label={t('Copy from')}>
          {(list.items ?? []).map((p) => (
            <option key={p.name} value={p.name}>
              {t('copy from {name}', { name: p.name })}
            </option>
          ))}
        </select>
        <button className="btn primary" type="submit">
          {t('Create')}
        </button>
      </form>
      <small className="dim">
        {t(
          'Copies the persona, skills, connectors, settings and mode. Memory and keys stay behind. A mode change applies to mates started after it.',
        )}
      </small>
    </div>
  )
}
