// The side panel's Details tab (#610): what the mate is, and what it worked
// on: status, agent, folder, branch, phase; the issues and pull requests it
// touched (a pull request row says CI and who reviewed); its artifacts; and
// its background tasks. Everything from a mate is plain text.

import { useEffect, useState } from 'react'
import type { Bridge } from '../lib/bridge.ts'
import { modelLabel } from '../lib/agents.ts'
import { backgroundTasks, workedOn, type BackgroundTask, type WorkedRef } from '../lib/details.ts'
import { checksLine, checkTone, pullPath, type CheckTone } from '../lib/pulls.ts'
import type { ArtifactView, MateView, PullDetail, SubagentDetail, TurnView } from '../lib/types.ts'
import { t } from '../lib/i18n/index.ts'

const STATUS_LINE: Record<MateView['status'], string> = {
  running: t('Working'),
  stalled: t('Stalled'),
  ask: t('Needs you'),
  error: t('Problem'),
  waiting: t('Idle'),
  unreachable: t('Offline'),
}

const TASK_WORD: Record<BackgroundTask['kind'], string> = { monitor: t('Monitor'), command: t('Command'), subagent: t('Subagent') }

/** Who reviewed a pull request, from its timeline: the latest verdict of each. */
export function reviewers(pr: PullDetail): { who: string; state: string }[] {
  const last = new Map<string, string>()
  for (const e of pr.timeline) if (e.kind === 'review' && e.author && e.state && e.state !== 'COMMENTED') last.set(e.author, e.state)
  return [...last].map(([who, state]) => ({ who, state }))
}

const VERDICT: Record<string, string> = { APPROVED: t('approved'), CHANGES_REQUESTED: t('changes requested'), DISMISSED: t('dismissed') }

/** A pull request's CI and reviewers, read once when its row shows. */
function usePullBrief(bridge: Bridge, r: WorkedRef): PullDetail | null {
  const [pr, setPr] = useState<PullDetail | null>(null)
  useEffect(() => {
    setPr(null)
    if (r.kind !== 'pull') return
    let live = true
    bridge.api<PullDetail>('GET', pullPath(r.repo, r.n)).then(
      (d) => live && setPr(d),
      () => {},
    )
    return () => {
      live = false
    }
  }, [bridge, r.repo, r.n, r.kind])
  return pr
}

function Row({ k, children }: { k: string; children: React.ReactNode }) {
  return (
    <div className="det-row">
      <span className="dim">{k}</span>
      <span className="det-val">{children}</span>
    </div>
  )
}

function RefRow({ bridge, r, onOpen }: { bridge: Bridge; r: WorkedRef; onOpen(r: WorkedRef): void }) {
  const pr = usePullBrief(bridge, r)
  const state = pr?.state ?? r.state
  const ci = pr?.checks.length ? checksLine(pr.checks) : null
  const tone: CheckTone = pr ? (pr.checks.some((c) => checkTone(c) === 'bad') ? 'bad' : pr.checks.some((c) => checkTone(c) === 'running') ? 'running' : 'ok') : 'neutral'
  const who = pr ? reviewers(pr) : []
  return (
    <button className="det-ref" onClick={() => onOpen(r)} title={`${r.repo}#${r.n}`}>
      <b>
        {r.kind === 'pull' ? t('PR') : t('Issue')} #{r.n}
        {(pr?.title ?? r.title) && <span className="det-title">: {pr?.title ?? r.title}</span>}
      </b>
      <span className="dim">
        {[state, ci && <span key="ci" className={`det-ci ${tone}`}>{ci}</span>, ...who.map((w) => `${w.who} ${VERDICT[w.state] ?? w.state.toLowerCase()}`)]
          .filter(Boolean)
          .flatMap((x, i) => (i ? [' · ', x] : [x]))}
      </span>
    </button>
  )
}

export function DetailsTab({
  bridge,
  mate,
  folders,
  turns,
  agents,
  helpers,
  artifacts,
  onOpenRef,
  onOpenArtifact,
  onOpenTask,
}: {
  bridge: Bridge
  mate: MateView
  /** The folders its workspace gives it. */
  folders: string[]
  turns: TurnView[]
  agents: SubagentDetail[]
  helpers: MateView[]
  artifacts: Map<string, ArtifactView>
  onOpenRef(r: WorkedRef): void
  onOpenArtifact(a: ArtifactView): void
  /** A subagent task opens its tab; the rest have no tab. */
  onOpenTask(id: string): void
}) {
  const refs = workedOn(turns, mate.prs)
  const tasks = backgroundTasks(turns, agents)
  const arts = [...artifacts.values()].sort((a, b) => b.updated_at - a.updated_at)
  const phase = mate.status === 'running' ? (mate.busy?.tool ?? mate.status_note) : mate.status_note
  return (
    <div className="side-details">
      <section>
        <h4>{t('Details')}</h4>
        <Row k={t('Status')}>{STATUS_LINE[mate.status]}</Row>
        <Row k={t('Agent')}>{modelLabel(mate.model)}</Row>
        {folders.length > 0 && <Row k={t('Folder')}><span className="mono">{folders.join(', ')}</span></Row>}
        {mate.branch && <Row k={t('Branch')}><span className="mono">{mate.branch}</span></Row>}
        {phase && <Row k={t('Phase')}>{phase}</Row>}
        {helpers.length > 0 && <Row k={t('Helpers')}>{helpers.length}</Row>}
      </section>
      <section>
        <h4>{t('Issues and pull requests')}</h4>
        {refs.length ? refs.map((r) => <RefRow key={`${r.repo}#${r.n}`} bridge={bridge} r={r} onOpen={onOpenRef} />) : <p className="dim">{t('None yet.')}</p>}
      </section>
      <section>
        <h4>{t('Artifacts')}</h4>
        {arts.length ? (
          arts.slice(0, 8).map((a) => (
            <button key={a.id} className="det-ref" onClick={() => onOpenArtifact(a)}>
              <b>{a.title}</b>
            </button>
          ))
        ) : (
          <p className="dim">{t('None yet.')}</p>
        )}
      </section>
      <section>
        <h4>{t('Background tasks')}</h4>
        {tasks.length ? (
          tasks.map((k) => (
            <button key={k.id} className="det-ref" disabled={k.kind !== 'subagent'} onClick={() => onOpenTask(k.id)}>
              <b>{k.label}</b>
              <span className="dim">{TASK_WORD[k.kind]} · {k.state === 'running' ? t('running') : k.state === 'failed' ? t('failed') : t('done')}</span>
            </button>
          ))
        ) : (
          <p className="dim">{t('None running.')}</p>
        )}
      </section>
    </div>
  )
}
