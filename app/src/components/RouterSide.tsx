// The router's side panel (#767): the workspace's Details, its Artifacts and
// its Crew, beside the chat, the way a mate's box opens one for its own work.

import { useState } from 'react'
import type { Bridge } from '../lib/bridge.ts'
import type { MateView } from '../lib/types.ts'
import type { DaemonState } from '../lib/store.ts'
import { label } from '../lib/store.ts'
import { t, tn } from '../lib/i18n/index.ts'
import { CrewTab } from './Crew.tsx'
import { ArtifactsTab } from '../views/Artifacts.tsx'
import { Tile } from './Tile.tsx'

export const SIDE_TABS = ['details', 'artifacts', 'crew'] as const
export type SideTab = (typeof SIDE_TABS)[number]
const tabName = (k: SideTab) => (k === 'details' ? t('Details') : k === 'artifacts' ? t('Artifacts') : t('Crew'))

/** A mate's status as a word. */
const statusWord = (m: MateView) => (m.status === 'running' ? t('Working') : m.status === 'error' || m.status === 'unreachable' ? t('Needs you') : t('Idle'))

/** The workspace at a glance: who is here and what they are doing, and the runs the router follows. */
export function WorkspaceDetails({ mates, runs, name }: { mates: MateView[]; runs: number; name?: string }) {
  const working = mates.filter((m) => m.status === 'running').length
  return (
    <div className="router-details">
      <p className="router-details-sum dim">
        {name ? `${name} · ` : ''}
        {tn(mates.length, '{n} mate', '{n} mates')} · {working} {t('working')} · {tn(runs, 'Watching {n} run', 'Watching {n} runs')}
      </p>
      <ul className="router-details-mates">
        {mates.map((m) => (
          <li key={m.id} className="router-details-mate">
            <Tile mate={m} emoji={false} />
            <span className="router-details-name">{m.name || label(m)}</span>
            <span className={`router-details-state ${m.status}`}>{statusWord(m)}</span>
          </li>
        ))}
        {mates.length === 0 && <li className="dim">{t('No mates in this workspace yet.')}</li>}
      </ul>
    </div>
  )
}

export function RouterSide({ bridge, state, workspace, name, runs, tab, onTab }: { bridge: Bridge; state: DaemonState; workspace: number; name?: string; runs: number; tab?: SideTab; onTab?(t: SideTab): void }) {
  const [own, setOwn] = useState<SideTab>('details')
  const on = tab ?? own
  const set = onTab ?? setOwn
  const mates = state.mates.filter((m) => (m.workspace ?? 1) === workspace).sort((a, b) => a.number - b.number)
  return (
    <aside className="router-side" aria-label={t('Side panel')}>
      <div className="sub-tabs" role="tablist">
        {SIDE_TABS.map((k) => (
          <span key={k} className={`sub-tab${k === on ? ' on' : ''}`}>
            <button type="button" role="tab" aria-selected={k === on} className="sub-tab-pick" onClick={() => set(k)}>
              {tabName(k)}
            </button>
          </span>
        ))}
      </div>
      <div className="router-side-body">
        {on === 'details' ? <WorkspaceDetails mates={mates} runs={runs} name={name} /> : on === 'artifacts' ? <ArtifactsTab bridge={bridge} workspace={workspace} /> : <CrewTab bridge={bridge} state={state} workspace={workspace} />}
      </div>
    </aside>
  )
}
