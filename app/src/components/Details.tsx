// The side panel's Details tab (#610, redrawn for #800 after the Quiet
// frames): one line of facts (state, model, branch), then what the mate
// worked on as compact cards, each group newest first and capped with
// "Show all N": pull requests (a row says CI and who reviewed on hover), its
// artifacts, issues and background tasks. A group with nothing in it doesn't
// show. Everything from a mate is plain text.

import { useEffect, useState, type ReactNode } from 'react'
import { Activity, Check, ChevronRight, CircleDot, Copy, GitBranch, GitPullRequest } from 'lucide-react'
import { AgentIcon } from './AgentIcon.tsx'
import { ArtifactGlyph } from './ArtifactTab.tsx'
import type { Bridge } from '../lib/bridge.ts'
import { agentOf, modelLabel } from '../lib/agents.ts'
import { label } from '../lib/store.ts'
import { GROUP_CAP, backgroundTasks, capped, when, workedOn, type BackgroundTask, type WorkedRef } from '../lib/details.ts'
import { checksLine, checkTone, pullPath, type CheckTone } from '../lib/pulls.ts'
import type { ArtifactView, MateView, PrLink, PullDetail, SubagentDetail, TurnView } from '../lib/types.ts'
import { t } from '../lib/i18n/index.ts'

const STATUS_LINE: Record<MateView['status'], string> = {
  running: t('Working'),
  stalled: t('Stalled'),
  ask: t('Needs you'),
  error: t('Problem'),
  waiting: t('Idle'),
  unreachable: t('Offline'),
}

/** The facts line's dot: the same signal colours as the box header. */
const STATUS_TONE: Record<MateView['status'], string> = { running: 'blue', stalled: 'amber', ask: 'amber', error: 'red', waiting: '', unreachable: '' }

const TASK_WORD: Record<BackgroundTask['kind'], string> = { monitor: t('Monitor'), command: t('Command'), subagent: t('Subagent') }

const STATE_WORD: Record<PrLink['state'], string> = { open: t('open'), draft: t('draft'), merged: t('merged'), closed: t('closed') }
const STATE_TONE: Record<PrLink['state'], string> = { open: 'green', draft: '', merged: 'purple', closed: 'red' }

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

/** A group of compact rows on the well, as the Quiet frames reuse it in a
 * panel: its name and count, the newest few, then "Show all N". */
export function Group<T>({ name, items, row }: { name: string; items: T[]; row(x: T): ReactNode }) {
  const [all, setAll] = useState(false)
  if (!items.length) return null
  return (
    <section className="det-group reply-well" aria-label={name}>
      <h4 className="det-group-head">
        <span>{name}</span>
        <span className="det-group-count">{items.length}</span>
      </h4>
      <div className="det-rows">{capped(items, all).map(row)}</div>
      {items.length > GROUP_CAP && (
        <button className="det-more" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? t('Show fewer') : t('Show all {n}', { n: items.length })}
        </button>
      )}
    </section>
  )
}

/** One row: a kind glyph tinted by state, the title, and its state or time at the right. */
function Item({ icon, tone = '', num, title, meta, hint, disabled, onOpen }: { icon: ReactNode; tone?: string; num?: string; title: string; meta?: string; hint: string; disabled?: boolean; onOpen(): void }) {
  return (
    <button className="det-item" onClick={onOpen} title={hint} disabled={disabled}>
      <span className={`det-ico ${tone}`} aria-hidden>{icon}</span>
      <span className="det-item-title">
        {num && <span className="det-num">{num}</span>}
        {num && title ? ' ' : null}
        {title}
      </span>
      {meta && <span className="det-meta">{meta}</span>}
    </button>
  )
}

/** A pull request: opens its tab, copies its link, and shows CI and reviewers on hover. */
export function PullRow({ bridge, r, onOpen }: { bridge: Bridge; r: WorkedRef; onOpen(r: WorkedRef): void }) {
  const pr = usePullBrief(bridge, r)
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return
    const id = setTimeout(() => setCopied(false), 1400)
    return () => clearTimeout(id)
  }, [copied])
  const state = pr?.state ?? r.state
  const ci = pr?.checks.length ? checksLine(pr.checks) : null
  const tone: CheckTone = pr ? (pr.checks.some((c) => checkTone(c) === 'bad') ? 'bad' : pr.checks.some((c) => checkTone(c) === 'running') ? 'running' : 'ok') : 'neutral'
  const at = pr?.updated_at ? Date.parse(pr.updated_at) : NaN
  const meta = [state ? STATE_WORD[state] : null, Number.isFinite(at) ? when(at) : null].filter(Boolean).join(' · ')
  const hint = `${r.repo}#${r.n}`
  return (
    <div className="det-refwrap">
      <Item icon={<GitPullRequest size={14} />} tone={state ? STATE_TONE[state] : ''} num={`#${r.n}`} title={pr?.title ?? r.title ?? ''} meta={meta} hint={hint} onOpen={() => onOpen(r)} />
      <button className="det-copy" aria-label={`${t('Copy')} ${hint}`} title={t('Copy')} onClick={() => bridge.copyText(r.url).then(() => setCopied(true), () => {})}>
        {copied ? <Check size={13} /> : <Copy size={13} />}
      </button>
      {pr && <PullCard r={r} pr={pr} ci={ci} tone={tone} who={reviewers(pr)} onOpen={() => onOpen(r)} />}
    </div>
  )
}

export function DetailsTab({
  bridge,
  mate,
  folders,
  turns,
  agents,
  artifacts,
  onOpenRef,
  onOpenArtifact,
  onOpenTask,
}: {
  bridge: Bridge
  mate: MateView
  /** The folders its workspace gives it: the facts line's tooltip. */
  folders: string[]
  turns: TurnView[]
  agents: SubagentDetail[]
  artifacts: Map<string, ArtifactView>
  onOpenRef(r: WorkedRef): void
  onOpenArtifact(a: ArtifactView): void
  /** A subagent task opens its tab; the rest have no tab. */
  onOpenTask(id: string): void
}) {
  // Newest first: the mate's latest links come last out of workedOn.
  const refs = workedOn(turns, mate.prs).reverse()
  const issues = refs.filter((r) => r.kind === 'issue')
  const pulls = refs.filter((r) => r.kind === 'pull')
  const tasks = backgroundTasks(turns, agents).reverse()
  const arts = [...artifacts.values()].sort((a, b) => b.updated_at - a.updated_at)
  const phase = mate.status === 'running' ? (mate.busy?.tool ?? mate.status_note) : mate.status_note
  const hint = [phase, folders.join(', ')].filter(Boolean).join(' · ')
  const nothing = !pulls.length && !arts.length && !issues.length && !tasks.length
  return (
    <div className="side-details">
      <p className="det-facts" title={hint || undefined}>
        <span className={`det-fact det-state ${STATUS_TONE[mate.status]}`}>
          <span className="det-dot" aria-hidden />
          {STATUS_LINE[mate.status]}
        </span>
        <span className="det-fact">
          <AgentIcon agent={agentOf(mate.model).id} size={13} />
          {modelLabel(mate.model)}
        </span>
        {mate.branch && (
          <span className="det-fact det-branch" title={t('Branch')}>
            <GitBranch size={13} aria-hidden />
            <span className="mono">{mate.branch}</span>
          </span>
        )}
      </p>
      <Group name={t('Pull requests')} items={pulls} row={(r) => <PullRow key={`${r.repo}#${r.n}`} bridge={bridge} r={r} onOpen={onOpenRef} />} />
      <Group
        name={t('Artifacts')}
        items={arts}
        row={(a) => <Item key={a.id} icon={<ArtifactGlyph kind={a.kind} size={14} />} title={a.title} meta={when(a.updated_at)} hint={a.name} onOpen={() => onOpenArtifact(a)} />}
      />
      <Group
        name={t('Issues')}
        items={issues}
        row={(r) => (
          <Item
            key={`${r.repo}#${r.n}`}
            icon={<CircleDot size={14} />}
            tone={r.state === 'closed' ? 'purple' : 'green'}
            num={`#${r.n}`}
            title={r.title ?? ''}
            meta={r.state ? STATE_WORD[r.state] : undefined}
            hint={`${r.repo}#${r.n}`}
            onOpen={() => onOpenRef(r)}
          />
        )}
      />
      <Group
        name={t('Background tasks')}
        items={tasks}
        row={(k) => (
          <Item
            key={k.id}
            icon={<Activity size={14} />}
            tone={k.state === 'running' ? 'blue' : k.state === 'failed' ? 'red' : ''}
            title={k.label}
            meta={`${TASK_WORD[k.kind]} · ${k.state === 'running' ? t('running') : k.state === 'failed' ? t('failed') : t('done')}`}
            hint={k.label}
            disabled={k.kind !== 'subagent'}
            onOpen={() => onOpenTask(k.id)}
          />
        )}
      />
      {nothing && <p className="dim det-empty">{t('Nothing yet. What {name} publishes shows here.', { name: label(mate) })}</p>}
    </div>
  )
}
