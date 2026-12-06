// General's "New mates and workspaces": the agent and permissions a new
// mate starts on, and the folder new workspaces clone GitHub repositories
// into (GET/PUT /v1/defaults).

import { useEffect, useState } from 'react'
import type { Bridge } from '../lib/bridge.ts'
import { loadAgents, offeredAgents, useAgents } from '../lib/agents.ts'
import { MODES } from '../lib/commands-builtin.ts'
import { loadDefaults, saveDefaults, useDefaults } from '../lib/defaults.ts'
import { shortPath } from '../lib/import.ts'
import type { Defaults } from '../lib/types.ts'
import { t } from '../lib/i18n/index.ts'

export function NewDefaults({ bridge }: { bridge: Bridge }) {
  const agents = useAgents()
  const d = useDefaults()
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    void loadAgents(bridge)
    void loadDefaults(bridge)
  }, [bridge])
  if (!d || !agents.length) return null

  const save = (patch: Partial<Defaults>) => {
    setError(null)
    saveDefaults(bridge, { ...d, ...patch }).catch((e) => setError(String((e as Error).message ?? e)))
  }
  return (
    <section className="new-defaults">
      <h3>{t('New mates and workspaces')}</h3>
      <div className="voice-row">
        <span className="dim">{t('Agent')}</span>
        <select value={d.agent} aria-label={t('Agent for new mates')} onChange={(e) => save({ agent: e.target.value })}>
          {offeredAgents(agents, d.agent).map((a) => (
            <option key={a.id} value={a.id}>
              {a.label}
            </option>
          ))}
        </select>
      </div>
      <div className="voice-row">
        <span className="dim">{t('Permissions')}</span>
        <div className="seg" role="radiogroup" aria-label={t('Permissions for new mates')}>
          {MODES.map((m) => (
            <button
              key={m.id}
              type="button"
              role="radio"
              aria-checked={m.id === d.permission_mode}
              className={m.id === d.permission_mode ? 'on' : ''}
              title={m.hint}
              onClick={() => save({ permission_mode: m.id })}
            >
              {m.label}
            </button>
          ))}
        </div>
      </div>
      <div className="voice-row">
        <span className="dim">{t('Clone into')}</span>
        <span className="mono">{shortPath(d.clone_folder ?? '~/ttyl/repos')}</span>
        <button
          type="button"
          className="btn small"
          onClick={async () => {
            const picked = await bridge.pickFolder(d.clone_folder ?? undefined).catch(() => null)
            if (picked) save({ clone_folder: picked })
          }}
        >
          {t('Choose…')}
        </button>
        {d.clone_folder != null && (
          <button type="button" className="btn small" onClick={() => save({ clone_folder: null })}>
            {t('Reset')}
          </button>
        )}
      </div>
      <small className="dim">
        {t('Each mate changes its own agent and permissions in the input bar. GitHub repositories for a new workspace are cloned into the folder, as <folder>/<owner>/<name>.')}
      </small>
      {error && <div className="manage-error">{error}</div>}
    </section>
  )
}
