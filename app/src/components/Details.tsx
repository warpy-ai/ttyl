// The side panel's Details tab (#610): what the mate is, and what it worked
// on: status, agent, folder, branch, phase; the issues and pull requests it
// touched (a pull request row says CI and who reviewed); its artifacts; and
// its background tasks. Everything from a mate is plain text.

import { useEffect, useState } from 'react'
import { Activity, Check, CheckCircle2, ChevronRight, CircleDot, Copy, Folder, GitBranch, GitPullRequest } from 'lucide-react'
import { AgentIcon } from './AgentIcon.tsx'
import type { Bridge } from '../lib/bridge.ts'
import { agentOf, modelLabel } from '../lib/agents.ts'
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
  for (const e of pr.timeline) {
    const state = e.state?.toUpperCase()
    if (e.kind === 'review' && e.author && state && state !== 'COMMENTED') last.set(e.author, state)
  }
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

/** One fact: a small coloured icon, then medium-weight text. No label, no divider. */
function Row({ label, icon, tone, children }: { label: string; icon: React.ReactNode; tone: string; children: React.ReactNode }) {
  return (
    <div className="det-row" title={label}>
      <span className={`det-ico ${tone}`} aria-hidden>{icon}</span>
      <span className="det-val" aria-label={label}>{children}</span>
    </div>
  )
}

function Initials({ who }: { who: string }) {
  return <span className="det-avatar" aria-hidden>{who.slice(0, 1).toUpperCase()}</span>
}

/** The card a pull request row opens on hover or focus: its title, CI and who reviewed. */
function PullCard({ r, pr, ci, tone, who, onOpen }: { r: WorkedRef; pr: PullDetail; ci: string | null; tone: CheckTone; who: { who: string; state: string }[]; onOpen(): void }) {
  return (
    <div className="det-card" role="group" aria-label={`${t('Pull request')} #${r.n}`}>
      <span className="det-card-label">{t('Pull request')} #{r.n}</span>
      <button className="det-card-title" onClick={onOpen}>
        <span>{pr.title}</span>
        <ChevronRight size={14} aria-hidden />
      </button>
      {ci && <span className={`det-ci ${tone}`}>{ci}</span>}
      <span className="det-card-label">{t('Reviewers')}</span>
      {who.length ? (
        who.map((w) => (
          <span key={w.who} className="det-reviewer">
            <Initials who={w.who} />
            <span className="det-reviewer-name">{w.who}</span>
            <span className={`det-verdict ${w.state === 'APPROVED' ? 'ok' : w.state === 'CHANGES_REQUESTED' ? 'bad' : ''}`}>{VERDICT[w.state] ?? w.state.toLowerCase()}</span>
          </span>
        ))
      ) : (
        <span className="dim">{t('None yet.')}</span>
      )}
    </div>
  )
}

/** An issue: its state and title, one row under Ticket. */
function IssueRow({ bridge, r, onOpen }: { bridge: Bridge; r: WorkedRef; onOpen(r: WorkedRef): void }) {
  const state = r.state
  return (
    <button className="det-ref" onClick={() => onOpen(r)} title={`${r.repo}#${r.n}`}>
      <span className={`det-ico ${state === 'closed' ? 'purple' : 'green'}`} aria-hidden><CircleDot size={15} /></span>
      <span className="det-ref-text">
        <b>
          {t('Issue')} #{r.n}
          {r.title && <span className="det-title">: {r.title}</span>}
        </b>
        {state && <span className="dim">{state}</span>}
      </span>
    </button>
  )
}

/** A pull request is an artifact of the work: a pill that copies its link, and a card on hover. */
function PullPill({ bridge, r, onOpen }: { bridge: Bridge; r: WorkedRef; onOpen(r: WorkedRef): void }) {
  const pr = usePullBrief(bridge, r)
  const state = pr?.state ?? r.state
  const ci = pr?.checks.length ? checksLine(pr.checks) : null
  const tone: CheckTone = pr ? (pr.checks.some((c) => checkTone(c) === 'bad') ? 'bad' : pr.checks.some((c) => checkTone(c) === 'running') ? 'running' : 'ok') : 'neutral'
  const who = pr ? reviewers(pr) : []
  const title = pr?.title ?? r.title
  return (
    <div className="det-refwrap">
      <Pill
        bridge={bridge}
        icon={<span className={`det-ico ${state === 'merged' ? 'purple' : state === 'closed' ? 'red' : 'green'}`} aria-hidden><GitPullRequest size={15} /></span>}
        label={`#${r.n}${title ? `: ${title}` : ''}`}
        hint={`${r.repo}#${r.n}`}
        copy={r.url}
        onOpen={() => onOpen(r)}
      />
      {pr && <PullCard r={r} pr={pr} ci={ci} tone={tone} who={who} onOpen={() => onOpen(r)} />}
    </div>
  )
}

/** A soft rounded row: open on click, copy on the button at the right. */
function Pill({ bridge, icon, label, hint, copy, onOpen }: { bridge: Bridge; icon?: React.ReactNode; label: string; hint: string; copy: string; onOpen(): void }) {
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return
    const id = setTimeout(() => setCopied(false), 1400)
    return () => clearTimeout(id)
  }, [copied])
  return (
    <div className="det-pill">
      <button className="det-pill-main" onClick={onOpen} title={hint}>
        {icon}
        <span>{label}</span>
      </button>
      <button className="det-copy" aria-label={`${t('Copy')} ${hint}`} title={t('Copy')} onClick={() => bridge.copyText(copy).then(() => setCopied(true), () => {})}>
        {copied ? <Check size={13} /> : <Copy size={13} />}
      </button>
    </div>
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
  const issues = refs.filter((r) => r.kind === 'issue')
  const pulls = refs.filter((r) => r.kind === 'pull')
  const tasks = backgroundTasks(turns, agents)
  const arts = [...artifacts.values()].sort((a, b) => b.updated_at - a.updated_at)
  const phase = mate.status === 'running' ? (mate.busy?.tool ?? mate.status_note) : mate.status_note
  return (
    <div className="side-details">
      <section>
        <h4>{t('Details')}</h4>
        <Row label={t('Status')} tone="blue" icon={<CheckCircle2 size={15} />}>{STATUS_LINE[mate.status]}</Row>
        <Row label={t('Agent')} tone="plain" icon={<AgentIcon agent={agentOf(mate.model).id} size={15} />}>{modelLabel(mate.model)}</Row>
        {folders.length > 0 && <Row label={t('Folder')} tone="amber" icon={<Folder size={15} />}><span className="mono">{folders.join(', ')}</span></Row>}
        {mate.branch && <Row label={t('Branch')} tone="green" icon={<GitBranch size={15} />}><span className="mono">{mate.branch}</span></Row>}
        {phase && <Row label={t('Phase')} tone="purple" icon={<Activity size={15} />}>{phase}</Row>}
        {helpers.length > 0 && <Row label={t('Helpers')} tone="plain" icon={<span className="det-count">{helpers.length}</span>}>{t('Helpers')}</Row>}
      </section>
      <section>
        <h4>{t('Ticket')}</h4>
        {issues.length ? issues.map((r) => <IssueRow key={`${r.repo}#${r.n}`} bridge={bridge} r={r} onOpen={onOpenRef} />) : <p className="dim">{t('None yet.')}</p>}
      </section>
      <section>
        <h4>{t('Artifacts')}</h4>
        {pulls.length || arts.length ? (
          <>
            {pulls.map((r) => <PullPill key={`${r.repo}#${r.n}`} bridge={bridge} r={r} onOpen={onOpenRef} />)}
            {arts.slice(0, 8).map((a) => <Pill key={a.id} bridge={bridge} label={a.title} hint={a.name} copy={a.name} onOpen={() => onOpenArtifact(a)} />)}
          </>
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
