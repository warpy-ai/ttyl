// The Captain's side panel (#767, #1089): the same one a mate's box opens
// (components/SidePanelShell.tsx), over the whole project instead of one
// mate. Its browser, terminals and files are the project's; Details, Artifacts
// and Journal gather every mate's; Crew shows the team at work.

import { useEffect, useMemo, useState, type ReactNode } from 'react'
import type { Bridge } from '../lib/bridge.ts'
import { parseArtifactTab } from '../lib/artifacts.ts'
import { CREW_TAB, type CrewView } from '../lib/crew.ts'
import { DETAILS_TAB, workedOn, type WorkedRef } from '../lib/details.ts'
import { t, tn } from '../lib/i18n/index.ts'
import type { PanelArtifacts, PanelControl } from '../lib/panelHooks.ts'
import { onIssueMarked, parsePullTab } from '../lib/pulls.ts'
import type { Refs } from '../lib/refs.ts'
import { useMatesSessions } from '../lib/sessions.ts'
import type { DaemonState } from '../lib/store.ts'
import { label } from '../lib/store.ts'
import type { SurfaceBackends } from '../lib/surfaces.ts'
import type { ArtifactView, MateView } from '../lib/types.ts'
import { ArtifactTab } from './ArtifactTab.tsx'
import { CrewTab } from './Crew.tsx'
import { Group, PullRow } from './Details.tsx'
import { JOURNAL_TAB, JournalTab } from './Journal.tsx'
import { PullTab } from './PullTab.tsx'
import { SidePanelShell } from './SidePanelShell.tsx'
import { ArtifactsList } from './Subagents.tsx'
import { Tile } from './Tile.tsx'
import { ARTIFACTS_TAB, commonTab, panelView } from './panelTabs.tsx'

/** A mate's status as a word. */
const statusWord = (m: MateView) => (m.status === 'running' ? t('Working') : m.status === 'waiting' || m.status === 'error' || m.status === 'unreachable' ? t('Needs you') : t('Idle'))

interface DetailsProps {
  bridge: Bridge
  mates: MateView[]
  /** How many runs the Captain follows. */
  runs: number
  name?: string
  onOpenMate?(id: string): void
  onOpenRef(r: WorkedRef): void
}

/** The workspace at a glance: who is here, what they are doing, and the pull requests they linked. */
export function WorkspaceDetails({ bridge, mates, runs, name, onOpenMate, onOpenRef }: DetailsProps) {
  const working = mates.filter((m) => m.status === 'running').length
  const pulls = workedOn([], mates.flatMap((m) => m.prs ?? [])).reverse()
  return (
    <div className="side-details router-details">
      <p className="router-details-sum dim">
        {name ? `${name} · ` : ''}
        {tn(mates.length, '{n} mate', '{n} mates')} · {working} {t('working')} · {tn(runs, 'Watching {n} run', 'Watching {n} runs')}
      </p>
      <ul className="router-details-mates">
        {mates.map((m) => (
          <li key={m.id}>
            <button type="button" className="router-details-mate" title={t('Open {name}', { name: label(m) })} onClick={() => onOpenMate?.(m.id)}>
              <Tile mate={m} emoji={false} />
              <span className="router-details-name">{m.name || label(m)}</span>
              <span className={`router-details-state ${m.status}`}>{statusWord(m)}</span>
            </button>
          </li>
        ))}
        {mates.length === 0 && <li className="dim">{t('No mates in this workspace yet.')}</li>}
      </ul>
      <Group name={t('Pull requests')} items={pulls} row={(r) => <PullRow key={`${r.repo}#${r.n}`} bridge={bridge} r={r} onOpen={onOpenRef} />} />
    </div>
  )
}

/** Every mate's journal in one list; each line says whose it is. */
function CaptainJournal({ bridge, mates }: { bridge: Bridge; mates: MateView[] }) {
  const sessions = useMatesSessions(bridge, mates.map((m) => m.id))
  const names = new Map(mates.map((m) => [m.id, label(m)]))
  return <JournalTab sessions={sessions} projectOf={() => null} mateOf={(s) => names.get(s.mate_id ?? '') ?? null} />
}

interface Props {
  panel: PanelControl
  bridge: Bridge
  state: DaemonState
  workspace: number
  name?: string
  runs: number
  /** The project's own mates, in number order. */
  mates: MateView[]
  /** What they have made, at its newest. */
  artifacts: Map<string, ArtifactView>
  arts: PanelArtifacts
  surfaces: SurfaceBackends
  refs: Refs
  crewOn?: boolean
  /** Says something to the Captain, as the chat's line does. */
  say(text: string): Promise<boolean>
  onOpenMate?(id: string): void
  onOpenRef(r: WorkedRef): void
  overflow(close: () => void): ReactNode
}

export function CaptainPanel({ panel, bridge, state, workspace, name, runs, mates, artifacts, arts, surfaces, refs, crewOn, say, onOpenMate, onOpenRef, overflow }: Props) {
  // A #N tab that turns out to be an issue swaps its glyph.
  const [, bump] = useState(0)
  useEffect(() => onIssueMarked(() => bump((x) => x + 1)), [])
  // The Crew tab's view, kept while other tabs show.
  const [crewView, setCrewView] = useState<CrewView>('graph')
  const titles = useMemo(
    () => ({
      [DETAILS_TAB]: t('The mates, what they are doing, and their pull requests'),
      [ARTIFACTS_TAB]: t('Everything the mates here have made'),
      [CREW_TAB]: t('How the team is working: its events as they happen'),
      [JOURNAL_TAB]: t('One line per session the mates here wrapped up'),
    }),
    [],
  )
  const send = async (text: string) => {
    if (!(await say(text))) throw new Error(t("Can't reach ttyld."))
  }
  const body = (id: string): ReactNode => {
    if (id === DETAILS_TAB) return <WorkspaceDetails bridge={bridge} mates={mates} runs={runs} name={name} onOpenMate={onOpenMate} onOpenRef={onOpenRef} />
    if (id === CREW_TAB) return <CrewTab bridge={bridge} state={state} workspace={workspace} on={crewOn} view={crewView} onView={setCrewView} />
    if (id === JOURNAL_TAB) return <CaptainJournal bridge={bridge} mates={mates} />
    if (id === ARTIFACTS_TAB)
      return (
        <ArtifactsList
          bridge={bridge}
          artifacts={[...artifacts.values()]}
          empty={t('Nothing yet. What the mates here publish shows here.')}
          foot={t('Everything the mates here have made.')}
          onOpen={(a) => arts.open({ id: a.id, version: a.latest })}
        />
      )
    const art = parseArtifactTab(id)
    if (art) return <ArtifactTab key={id} bridge={bridge} id={art} view={artifacts.get(art)} tab={arts.tabOf(art)} onTab={(next) => arts.setTab(art, next)} comments={arts.comments.get(art)} draft={arts.drafts[art]} />
    const pull = parsePullTab(id)
    if (pull) return <PullTab key={id} bridge={bridge} repo={pull.repo} n={pull.n} to={{ name: t('Captain'), send }} refs={refs} />
    return null
  }
  return (
    <SidePanelShell
      panel={panel}
      tabs={panel.state.tabs.flatMap((id) => commonTab(id, artifacts, titles) ?? [])}
      surfaces={surfaces}
      views={[panelView(DETAILS_TAB), panelView(ARTIFACTS_TAB), panelView(CREW_TAB), panelView(JOURNAL_TAB)]}
      body={body}
      overflow={overflow}
    />
  )
}
