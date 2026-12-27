// Crew's full view (C2, #666): the crew map fills the window, every edge with
// its rule, and the selected run's way through it on the right. "Open the
// run" goes to its detail (C6): each claim from triage to merge with its
// times, agent, guard and CI checks, the bounces, claim epochs and scores.
// Reached through Mod+K only (brief #644, open decision 1); Esc steps back.

import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react'
import type { Bridge } from '../lib/bridge.ts'
import {
  CAPTAIN,
  END,
  fullGraphAt,
  mapProblems,
  pickableRuns,
  runJourney,
  runScores,
  firstMatch,
  guardChecks,
  stepBranch,
  stepLane,
  laneTotals,
  stageRuns,
  crewFlows,
  crewMates,
  graphMode,
  runStrip,
  runTag,
  type GraphMode,
  CELL_MS,
  useCrewBoard,
  useCrewEvents,
  type CrewBoard,
  type CrewEdge,
  type CrewFlow,
  type CrewLease,
  type StripRow,
  type CrewScore,
  type RubricResult,
  type RunRubricScore,
  type SessionTouch,
  type RunJourney,
  type RunNote,
  type RunStep,
  waitWords,
} from '../lib/crew.ts'
import { label, type DaemonState } from '../lib/store.ts'
import { modelLabel, railModel } from '../lib/agents.ts'
import { t, tn, tx } from '../lib/i18n/index.ts'
import { hint } from '../lib/keys.ts'
import { PANE_DEFAULT, RUNS_MIN, SIDE_MIN, clampRuns, clampSide, usePanes, type CrewPanes } from '../lib/crewPanes.ts'
import { statusLabel } from '../lib/status.ts'
import type { MateView } from '../lib/types.ts'
import { CrewOff, Feed, FlowLegend, Graph, GraphLegend, Lanes, MatesGraph, Stream, Unreachable, codeSpans, edgeWord, mateAvatar, nodeName, useBox, when } from './Crew.tsx'
import { Glyph, tintVar } from '../lib/glyphs.tsx'
import { settingsDetail } from './ModelPick.tsx'

/** The full view's tabs: the side tab's, less Chat, which has its own panel. */
const TABS = ['graph', 'lanes', 'stream', 'feed'] as const
export type CrewFullTab = (typeof TABS)[number]
type Tab = CrewFullTab

function tabName(v: Tab): string {
  switch (v) {
    case 'graph':
      return t('Graph')
    case 'lanes':
      return t('Lanes')
    case 'stream':
      return t('Stream')
    case 'feed':
      return t('Feed')
  }
}

/** `1h 25m`, `12m`, `40s`. */
export function span(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000))
  if (s < 60) return t('{n}s', { n: s })
  const m = Math.round(s / 60)
  if (m < 60) return t('{n}m', { n: m })
  return t('{h}h {m}m', { h: Math.floor(m / 60), m: m % 60 })
}

/** How a step ended, in a line. */
function endLine(s: RunStep): { text: string; tone: RunNote['tone'] } | null {
  switch (s.end) {
    case 'back':
      return { text: t('Back to {stage} as rework', { stage: s.next ?? '' }), tone: 'rework' }
    case 'handed':
      return s.next ? { text: s.next === END ? t('Handed on: done') : t('Handed to {stage}', { stage: s.next }), tone: 'info' } : null
    case 'lost':
      return { text: t('Lease lost at {time}', { time: when(s.to ?? 0) }), tone: 'fail' }
    case 'done':
    case 'running':
      return null
  }
}

/** A check's mark (C2, C6): a tick passed, a cross failed, a turn back went round again. News has none. */
const MARK: Record<Exclude<RunNote['tone'], 'info'>, string> = {
  ok: 'M5 12.5l4.5 4.5L19 7',
  fail: 'M6 6l12 12M18 6L6 18',
  rework: 'M4 12a8 8 0 1 0 2.5-5.8M4 4v4h4',
}

function Mark({ tone }: { tone: RunNote['tone'] }) {
  if (tone === 'info') return null
  return (
    <span className={`crew-check ${tone}`} aria-hidden>
      <svg width="12" height="12" viewBox="0 0 24 24">
        <path d={MARK[tone]} />
      </svg>
    </span>
  )
}

/** A step's checks and news, a row each: the mark, what was checked, and what came of it. The detail says when a guard refused. */
function Notes({ notes, full }: { notes: RunNote[]; full: boolean }) {
  if (notes.length === 0) return null
  return (
    <ul className="crew-run-notes">
      {notes.map((n, i) => (
        <li key={i} className={n.tone}>
          <Mark tone={n.tone} />
          {n.what && <code>{n.what}</code>}
          {full && n.refused ? <span>{tx('{time}, handoff refused: {why}', { time: when(n.at), why: codeSpans(n.text) })}</span> : <span className="dim">{codeSpans(n.text)}</span>}
        </li>
      ))}
    </ul>
  )
}

/** `1 min`, `25 min`, `1h 7m`: how long work sat in a queue. */
function waitSpan(ms: number): string {
  const m = Math.round(ms / 60_000)
  return m < 60 ? t('{n} min', { n: m }) : span(ms)
}

/** The note ttyld's `claim_lost` left on a step: it is read with the step's red end line. */
const lostNote = (step: RunStep, n: RunNote) => step.end === 'lost' && n.tone === 'fail' && !n.what && n.at === step.to

/** What the map's rules said at a handoff (C2/C6): the rule that matched, and the ones before it that didn't. */
function Match({ m, next, full }: { m: { when: string; skipped: CrewEdge[] }; next: string; full: boolean }) {
  const [skip] = m.skipped
  if (full)
    return (
      <p>
        {t('First match:')} <em>{m.when}</em> → {next}.
        {skip && (
          <>
            {' '}
            <em>{skip.when}</em> {t("didn't match, so no {stage}.", { stage: skip.stage })}
          </>
        )}
      </p>
    )
  return (
    <p>
      {t('First match:')} <em>{m.when}</em>.{' '}
      {skip ? t('Went straight to {next}; {stage} didn\'t match.', { next, stage: skip.stage }) : t('Went to {next}.', { next })}
    </p>
  )
}

/**
 * One step of the journey (C2, C6): stage, who and on which lane, its times;
 * how it was claimed, the rule that sent it on or why it came back; the
 * agent, the first time its mate shows up in the detail; its checks; how it
 * ended, with the guards its handoff passed.
 */
function Step({ step, role, mate, lane, branch, edges, round, agent, family, full, merged, waited, first, fenced }: { step: RunStep; role: string; mate: string | null; lane: number | null; branch: string | null; edges: CrewEdge[] | undefined; round: { n: number; max: number } | null; agent: (id: string) => string; family: (id: string) => string | null; full: boolean; merged: boolean; waited: number | null; first: boolean; fenced: boolean }) {
  const end = endLine(step)
  const state = step.end === 'running' ? 'running' : step.end === 'back' ? 'back' : step.end === 'lost' ? 'lost' : 'done'
  const match = step.end === 'handed' ? firstMatch(edges, step.next) : null
  // A handoff that went along a guarded edge passed every check its guard names.
  const checks = step.end === 'handed' ? guardChecks(edges?.find((e) => e.stage === step.next)?.guard) : []
  const claim: ReactNode[] = []
  // The short view names the claim once there is a slot or a branch, or it is not the first; the detail, where the epoch fenced someone or a slot was taken.
  if (step.epoch != null && (full ? fenced : step.slot || branch || step.epoch > 1)) claim.push(t('Claim epoch {n}', { n: step.epoch }))
  if (step.slot) claim.push(t('slot {slot}', { slot: step.slot }))
  if (branch && !full)
    claim.push(
      <>
        {t('branch')} <code>{branch}</code>
      </>,
    )
  const claimed = claim.map((c, i) => (
    <Fragment key={i}>
      {i > 0 && ' · '}
      {c}
    </Fragment>
  ))
  // The detail reads the claim as a sentence: how it got to the front of the queue, then the claim.
  const how = step.rework ? t('Rework went first.') : claim.length > 0 && waited != null && waited >= 60_000 ? t('Waited {time} as new work.', { time: waitSpan(waited) }) : null
  const lost = step.notes.find((n) => lostNote(step, n))?.text
  const who = [mate ?? role, lane != null && t('lane {n}', { n: lane })].filter(Boolean).join(' · ')
  const fam = step.mate ? family(step.mate) : null
  const next = step.next === END ? t('→ Done') : full ? (step.notes.some((n) => n.refused) ? t('{time}, handed to {stage}', { time: when(step.to ?? step.from), stage: step.next ?? '' }) : t('handed to {stage}', { stage: step.next ?? '' })) : t('handoff to {stage}', { stage: step.next ?? '' })
  return (
    <li className={`crew-step ${state}`}>
      <i className="crew-step-dot" aria-hidden />
      <div className="crew-step-head">
        <b>{step.stage}</b>
        {who && <span className="dim">{who}</span>}
        <span className="mono dim">
          {when(step.from)} → {step.to == null ? t('now') : when(step.to)}
        </span>
      </div>
      {!full && step.rework && <p className="dim">{t('Rework: it went first in the queue.')}</p>}
      {full && (how || claim.length > 0) && (
        <p className="crew-step-claim">
          {how}
          {how && claim.length > 0 && ' '}
          {claim.length > 0 && <>{claimed}.</>}
        </p>
      )}
      {!full && claim.length > 0 && <p className="crew-step-claim">{claimed}</p>}
      {match && step.next && <Match m={match} next={step.next} full={full} />}
      {step.reason && <p>{step.reason}</p>}
      {full && first && step.mate && (
        <p className="crew-step-agent">
          {fam && <i className={`crew-vendor ${fam}`} aria-hidden />}
          {agent(step.mate)}
        </p>
      )}
      <Notes full={full} notes={(full ? step.notes : step.notes.filter((n) => n.tone !== 'info')).filter((n) => !lostNote(step, n) && !(merged && /^(merged|merge_request):/.test(n.text)))} />
      {step.end === 'lost' && (
        <p className="crew-step-end fail">
          <span>{end?.text}</span>
          {lost && <span className="dim">{lost}</span>}
        </p>
      )}
      {(full ? step.end === 'handed' && step.next && !(match && checks.length === 0) : checks.length > 0) && (
        <p className="crew-step-checks">
          {checks.map((c) => (
            <Fragment key={c}>
              <Mark tone="ok" />
              <code>{c}</code>
            </Fragment>
          ))}
          <span className="dim">{next}</span>
        </p>
      )}
      {end && step.end !== 'lost' && !(step.end === 'handed' && (full || checks.length > 0)) && !(match && end.tone === 'info') && (
        <p className={`crew-step-end ${end.tone}`}>
          {end.text}
          {step.end === 'back' && round && ` · ${t('round {n} of {max}', round)}`}
        </p>
      )}
    </li>
  )
}

/** The line under a run's name: how long, how many handoffs and bounces, who has it now. */
function runLine(j: RunJourney, who: (id: string) => string): string {
  const now = j.steps.find((s) => s.end === 'running')
  const parts = [t('{time} in', { time: span(j.last - j.start) }), tn(j.handoffs, '{n} handoff', '{n} handoffs')]
  if (j.bounces) parts.push(tn(j.bounces, '{n} bounce', '{n} bounces'))
  if (now?.mate) parts.push(t('{who} is on it now', { who: who(now.mate) }))
  else if (j.waiting) parts.push(t('waiting at {stage}', { stage: j.waiting }))
  return parts.join(' · ')
}

/** The stages a run goes through after `stage`, following each one's first forward edge, and what ends it (`Done when ci_green passes`). */
export function nextChain(edges: Map<string, CrewEdge[]>, stage: string): { stages: string[]; last: string; cond: string | null } | null {
  const stages: string[] = []
  let at = stage
  let cond: string | null = null
  for (;;) {
    const e = edges.get(at)?.find((o) => !o.bounces && o.stage !== at && !stages.includes(o.stage) && o.stage !== stage)
    cond = e ? (e.guard ? t('{guard} passes', { guard: e.guard }) : (e.when ?? null)) : null
    if (!e || e.stage === 'end') break
    stages.push(e.stage)
    at = e.stage
  }
  return stages.length ? { stages, last: at, cond } : null
}

/** What the journey views read about a step beyond the log: roles, the map's rules, mates' agents, lanes and branches. */
interface StepCtx {
  roles: Map<string, string>
  edges: Map<string, CrewEdge[]>
  who: (id: string) => string
  avatar: (id: string) => ReactNode
  agent: (id: string) => string
  family: (id: string) => string | null
  lane: (s: RunStep, run: string) => number | null
  branch: (s: RunStep) => string | null
}

function Steps({ j, x, full }: { j: RunJourney; x: StepCtx; full: boolean }) {
  return (
    <>
      {j.steps.map((s, i) => {
        // "round 1 of 2": how many times it came back to that stage, against the rule's limit.
        const max = s.end === 'back' ? x.edges.get(s.stage)?.find((e) => e.stage === s.next && e.bounces)?.bounces : null
        const n = j.steps.slice(0, i + 1).filter((o) => o.end === 'back' && o.stage === s.stage && o.next === s.next).length
        // How long it sat in the queue: from the handoff that sent it here (the run's first event, for the first step). After a lost lease the log can't tell.
        const prev = j.steps[i - 1]
        const waited = prev?.end === 'lost' ? null : s.from - (prev ? (prev.to ?? s.from) : j.start)
        // The detail names a mate's agent once, on the first step the mate took.
        const first = j.steps.findIndex((o) => o.mate === s.mate) === i
        // Its claim epoch matters where it fenced an earlier holder out (rework, a lost lease) or came with a slot.
        const fenced = !!s.slot || s.rework || prev?.end === 'lost'
        return <Step key={i} step={s} role={x.roles.get(s.stage) ?? ''} mate={s.mate ? x.who(s.mate) : null} lane={x.lane(s, j.run)} branch={x.branch(s)} edges={x.edges.get(s.stage)} round={max ? { n, max } : null} agent={x.agent} family={x.family} full={full} merged={full && j.merge != null} waited={waited} first={first} fenced={fenced} />
      })}
    </>
  )
}

/** C2's right side: the selected run's steps, short, with the way to its detail and its mate. */
function SelectedRun({ j, x, tag, open, openMate }: { j: RunJourney; x: StepCtx; tag: string; open(): void; openMate(id: string): void }) {
  const stepNow = j.steps.find((s) => s.end === 'running')
  const now = stepNow?.mate ?? null
  const ahead = stepNow ? nextChain(x.edges, stepNow.stage) : null
  return (
    <>
      <div className="crew-run-title">
        <span className="mono">{tag}</span> {j.task && <b>{j.task}</b>}
      </div>
      <p className="dim">{runLine(j, x.who)}</p>
      <ol className="crew-journey">
        <Steps j={j} x={x} full={false} />
        {j.waiting && !now && (
          <li className="crew-step next">
            <i className="crew-step-dot" aria-hidden />
            <div className="crew-step-head">
              <b>{j.waiting}</b>
              <span className="mono dim">{t('next')}</span>
            </div>
          </li>
        )}
        {ahead && (
          <li className="crew-step next">
            <i className="crew-step-dot" aria-hidden />
            <div className="crew-step-head">
              <b>{ahead.stages.join(', ')}</b>
              <span className="mono dim">{t('next')}</span>
            </div>
            <p className="dim">{ahead.cond ? t('Then Done when {cond} after {stage}.', { cond: ahead.cond, stage: ahead.last }) : t('Then Done after {stage}.', { stage: ahead.last })}</p>
          </li>
        )}
      </ol>
      <div className="crew-card-actions crew-full-actions">
        <button type="button" className="btn" onClick={open}>
          {t('Open the run')}
        </button>
        {now && (
          <button type="button" className="btn" onClick={() => openMate(now)}>
            {x.avatar(now)}
            {t('Open {name}', { name: x.who(now) })}
          </button>
        )}
      </div>
    </>
  )
}

/** ttyld's scores are 1 to 5; the bar fills by fifths. */
function Scores({ scores, who }: { scores: CrewScore[] | null; who: (id: string) => string }) {
  if (scores === null) return <p className="dim">{t('Loading…')}</p>
  if (scores.length === 0) return <p className="dim">{t('No scores for this run yet. evals scores a run once it is done.')}</p>
  const mean = scores.reduce((a, s) => a + s.score, 0) / scores.length
  return (
    <>
      <div className="crew-score-big">
        <span className="mono">{mean.toFixed(1)}</span>
        <span className="dim">{t('of 5, mean of {n}', { n: scores.length })}</span>
      </div>
      <ul className="crew-scores">
        {scores.map((s) => (
          <li key={`${s.subject}:${s.scorer}`}>
            <span>
              <b>{s.scorer || 'evals'}</b> <span className="dim mono">{s.subject}</span>
              {s.mate_id && <span className="dim"> · {who(s.mate_id)}</span>}
              <span className="dim crew-score-why">{s.reason}</span>
            </span>
            <span className="crew-score-bar" aria-hidden>
              <i style={{ width: `${(Math.max(0, Math.min(5, s.score)) / 5) * 100}%` }} />
            </span>
            <span className={`mono crew-score-n${s.score <= 2 ? ' low' : ''}`}>{s.score}/5</span>
          </li>
        ))}
      </ul>
    </>
  )
}

/** `0.84`, two decimals. */
const two = (n: number) => n.toFixed(2)

/** The criteria of one rubric: label and the judge's note, a bar with a tick at the passing score, and the number. */
function Criteria({ r }: { r: RubricResult }) {
  return (
    <ul className="crew-crit">
      {r.criteria.map((c) => (
        <li key={c.id}>
          <span>
            <span className="crew-crit-label">{c.label}</span>
            {c.hint && <span className="dim crew-score-why">{c.hint}</span>}
          </span>
          <span className="crew-crit-bar" aria-hidden>
            <i style={{ width: `${Math.max(0, Math.min(1, c.score)) * 100}%` }} />
            <u style={{ left: `${Math.max(0, Math.min(1, r.passing)) * 100}%` }} />
          </span>
          <span className={`mono crew-crit-n${c.score < r.passing ? ' low' : ''}`}>{two(c.score)}</span>
        </li>
      ))}
    </ul>
  )
}

/** "every finished run", "1 in 4 finished runs". */
function samplingLine(s: string): string {
  return s === 'every' ? t('every finished run') : t('{how} finished runs', { how: s })
}

/** C6's Scores: the run's 0-1 rubric score (#591/#592) with its criteria, else the evals' 1-5 grades. Each stage's rubric is a group of its own. */
function RunScores({ rubric, scores, who }: { rubric: RunRubricScore | null | undefined; scores: CrewScore[] | null; who: (id: string) => string }) {
  if (rubric === undefined) return <p className="dim">{t('Loading…')}</p>
  if (!rubric) return <Scores scores={scores} who={who} />
  const run = rubric.run_score
  if (!run) return <p className="dim">{t('No run rubric applies to this run.')}</p>
  return (
    <>
      <div className="crew-score-big">
        <span className="mono">{two(run.score)}</span>
        <span className={`crew-badge ${run.pass ? 'ok' : 'fail'}`}>{run.pass ? t('Pass') : t('Fail')}</span>
        <span className="dim">{tx('rubric {name} · passing {n}', { name: <code>{run.rubric}</code>, n: two(run.passing) })}</span>
      </div>
      <Criteria r={run} />
      {!!run.ungraded?.length && <p className="dim crew-score-note">{t('Not graded, the run shows too little to tell: {what}', { what: run.ungraded.join(', ') })}</p>}
      <p className="dim crew-score-note">{t('The tick on each bar is the passing score. A low criterion shows here and in the Captain chat, even when the run passes.')}</p>
    </>
  )
}

/** C6: one run from its first claim to merge, its scores beside it. */
function RunDetail({ bridge, workspace, repos, tag, j, x }: { bridge: Bridge; workspace: number; repos: number; tag: string; j: RunJourney; x: StepCtx }) {
  const [scores, setScores] = useState<CrewScore[] | null>(null)
  // undefined: asking; null: not scored (404, or ttyld without #592).
  const [rubric, setRubric] = useState<RunRubricScore | null | undefined>(undefined)
  const prs = j.prs.join(',')
  useEffect(() => {
    let live = true
    setScores(null)
    setRubric(undefined)
    bridge
      .api<{ scores: CrewScore[] }>('GET', `/v1/crew/scores?workspace=${workspace}&limit=200`)
      .then((r) => live && setScores(runScores(r.scores, j.run, j.prs, repos)))
      .catch(() => live && setScores([]))
    bridge
      .api<RunRubricScore>('GET', `/v1/crew/runs/${encodeURIComponent(j.run)}/score?workspace=${workspace}`)
      .then((r) => live && setRubric(Array.isArray(r?.stages) ? r : null))
      .catch(() => live && setRubric(null))
    return () => void (live = false)
  }, [bridge, workspace, repos, j.run, prs])
  const mates = new Set(j.steps.flatMap((s) => (s.mate ? [s.mate] : [])))
  const agents = new Set([...mates].map(x.agent))
  const running = j.steps.some((s) => s.end === 'running')
  const branches = [...new Set(j.steps.flatMap((s) => x.branch(s) ?? []))]
  // The branch is named in a PR's number only where the workspace has one repository.
  const pr = (p: string) => (repos <= 1 ? `#${p.split('#')[1]}` : p)
  return (
    <div className="crew-full-body crew-run-detail">
      <section className="crew-full-main">
        <div className="crew-run-head">
          <h2 className="crew-run-title">
            <span className="mono">{tag}</span> {j.task && <b>{j.task}</b>}
            <span className={`crew-badge ${j.merged ? 'ok' : running ? 'run' : 'wait'}`}>{j.merged ? t('Merged') : running ? t('Running') : t('Waiting')}</span>
          </h2>
          <p className="crew-chips">
            <span>{span(j.last - j.start)}</span>
            <span>{tn(j.handoffs, '{n} handoff', '{n} handoffs')}</span>
            {j.bounces > 0 && <span className="rework">{tn(j.bounces, '{n} bounce', '{n} bounces')}</span>}
            <span>{tn(j.epochs, '{n} claim epoch', '{n} claim epochs')}</span>
            {j.refused > 0 && <span>{tn(j.refused, '{n} guard refused', '{n} guards refused')}</span>}
          </p>
        </div>
        <h4 className="crew-full-cap">{t('Journey')}</h4>
        <ol className="crew-journey full">
          <Steps j={j} x={x} full />
          {j.waiting && !running && (
            <li className="crew-step next">
              <i className="crew-step-dot" aria-hidden />
              <div className="crew-step-head">
                <b>{j.waiting}</b>
                <span className="mono dim">{t('next')}</span>
              </div>
              <p className="dim">{t('Waiting in its queue.')}</p>
            </li>
          )}
          {j.merge && (
            <li className="crew-step done">
              <i className="crew-step-dot" aria-hidden />
              <div className="crew-step-head">
                <b>{t('merge card')}</b>
                <span className="dim">{t('owner')}</span>
                <span className="mono dim">{j.merge.asked != null ? `${when(j.merge.asked)} → ${when(j.merge.at)}` : when(j.merge.at)}</span>
              </div>
              <p>{tx('You merged {pr}.', { pr: <code>{pr(j.merge.ref)}</code> })}</p>
            </li>
          )}
        </ol>
      </section>
      <aside className="crew-full-side">
        <section className="crew-run-group">
          <h4 className="crew-full-cap">
            {t('Scores')}
            {rubric && <span className="dim crew-full-capr">{t('scored {time} · {how}', { time: when(rubric.scored_at), how: samplingLine(rubric.sampling) })}</span>}
          </h4>
          <RunScores rubric={rubric} scores={scores} who={x.who} />
        </section>
        {rubric?.stages.map((st) => (
          <section key={st.stage} className="crew-run-group crew-stage-rubric">
            <h4 className="crew-full-cap">
              {t('Stage rubric · {stage}', { stage: st.stage })}
              <span className="dim crew-full-capr">{t('passing {n}', { n: two(st.passing) })}</span>
            </h4>
            <Criteria r={st} />
          </section>
        ))}
        <section className="crew-run-group crew-run-foot">
          <h4 className="crew-full-cap">{t('Run')}</h4>
          <p>
            {j.prs.map((p) => (
              <span key={p}>
                {t('PR')} <code>{pr(p)}</code>
              </span>
            ))}
            {branches.map((b) => (
              <span key={b}>
                {t('branch')} <code>{b}</code>
              </span>
            ))}
            <span>{t('{m} mates, {a} agents', { m: mates.size, a: agents.size })}</span>
          </p>
        </section>
      </aside>
    </div>
  )
}

/** `2nd pass`: how many times the run has been at its stage. */
const ORD = (n: number) => (n === 2 ? t('2nd pass') : n === 3 ? t('3rd pass') : t('pass {n}', { n }))

/**
 * A draggable divider between two panes (#1024). `axis` is the way it moves: `x`
 * for the vertical line before the Inspected pane, `y` for the horizontal one
 * above Runs. `value` is the size of the pane after it; a drag or the arrow keys
 * (Shift for bigger steps, Home/End for the limits) hand a new size to `onSize`,
 * a double-click resets it.
 */
function Splitter({ axis, value, min, max, label, onSize, reset, span }: { axis: 'x' | 'y'; value: number; min: number; max: number; label: string; onSize(v: number): void; reset(): void; span: React.CSSProperties }) {
  const down = (e: React.PointerEvent<HTMLDivElement>) => {
    const box = e.currentTarget.parentElement?.getBoundingClientRect()
    if (!box || e.button !== 0) return
    e.preventDefault()
    const el = e.currentTarget
    el.setPointerCapture?.(e.pointerId)
    const move = (m: PointerEvent) => onSize(axis === 'x' ? box.right - m.clientX : box.bottom - m.clientY)
    const up = () => {
      el.removeEventListener('pointermove', move)
      el.removeEventListener('pointerup', up)
      el.removeEventListener('pointercancel', up)
    }
    el.addEventListener('pointermove', move)
    el.addEventListener('pointerup', up)
    el.addEventListener('pointercancel', up)
  }
  const key = (e: React.KeyboardEvent) => {
    const step = e.shiftKey ? 64 : 16
    // Left/Up move the line toward the graph: the pane after it grows.
    const grow = axis === 'x' ? 'ArrowLeft' : 'ArrowUp'
    const shrink = axis === 'x' ? 'ArrowRight' : 'ArrowDown'
    const next = e.key === grow ? value + step : e.key === shrink ? value - step : e.key === 'Home' ? min : e.key === 'End' ? max : null
    if (next === null) return
    e.preventDefault()
    onSize(Math.max(min, Math.min(max, next)))
  }
  return (
    <div
      className={`crew-pane-sep ${axis}`}
      role="separator"
      aria-orientation={axis === 'x' ? 'vertical' : 'horizontal'}
      aria-label={label}
      aria-valuenow={Math.round(value)}
      aria-valuemin={min}
      aria-valuemax={max}
      tabIndex={0}
      title={t('Drag to resize. Double-click to reset.')}
      style={span}
      onPointerDown={down}
      onDoubleClick={reset}
      onKeyDown={key}
    />
  )
}

/** The × in a pane's head that closes it; the Crew head's chip opens it again. */
function PaneClose({ pane, close }: { pane: string; close(): void }) {
  return (
    <button type="button" className="icon-btn crew-pane-close" title={t('Close {pane}', { pane })} aria-label={t('Close {pane}', { pane })} onClick={close}>
      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden>
        <path d="M6 6l12 12M18 6L6 18" />
      </svg>
    </button>
  )
}

/** The Crew head's chips that bring back a closed Inspected or Runs pane. */
function PaneOpeners({ panes, setPanes, runs }: { panes: CrewPanes; setPanes(p: Partial<CrewPanes>): void; runs: boolean }) {
  if (panes.sideOpen && (panes.runsOpen || !runs)) return null
  return (
    <span className="crew-pane-openers">
      {!panes.sideOpen && (
        <button type="button" className="btn crew-pane-open" onClick={() => setPanes({ sideOpen: true })}>
          {t('Show Inspected')}
        </button>
      )}
      {!panes.runsOpen && runs && (
        <button type="button" className="btn crew-pane-open" onClick={() => setPanes({ runsOpen: true })}>
          {t('Show Runs')}
        </button>
      )}
    </span>
  )
}

/**
 * The flow body: the Crew graph, the Inspected pane beside it and the Runs
 * strip under both, with a divider between each pair and either pane closable
 * (#1024). While a run is selected, Inspected runs the full height beside the
 * graph and the strip, as before.
 */
function FlowBody({ run, panes, setPanes, strip, stripView, main, side }: { run: boolean; panes: CrewPanes; setPanes(p: Partial<CrewPanes>): void; strip: StripRow[]; stripView(rows: StripRow[], close: () => void): ReactNode; main: ReactNode; side: ReactNode }) {
  const [own, , height] = useBox<HTMLDivElement>(0)
  const box = () => own.current?.getBoundingClientRect()
  const runs = clampRuns(panes.runs, height)
  const showRuns = panes.runsOpen && strip.length > 0
  const cols: React.CSSProperties = run ? { gridColumn: 1 } : { gridColumn: '1 / -1' }
  return (
    <div
      className={`crew-full-body flow${run ? ' run' : ''}${panes.sideOpen ? '' : ' side-closed'}${showRuns ? '' : ' runs-closed'}`}
      style={{ '--side': `${panes.side}px`, '--runs': `${runs}px` } as React.CSSProperties}
      ref={own}
    >
      {main}
      {panes.sideOpen && (
        <Splitter
          axis="x"
          value={panes.side}
          min={SIDE_MIN}
          max={clampSide(9999, box()?.width)}
          label={t('Resize Inspected')}
          onSize={(v) => setPanes({ side: clampSide(v, box()?.width) })}
          reset={() => setPanes({ side: PANE_DEFAULT.side })}
          span={run ? { gridColumn: 2, gridRow: '1 / -1' } : { gridColumn: 2, gridRow: 1 }}
        />
      )}
      {panes.sideOpen && side}
      {showRuns && (
        <Splitter
          axis="y"
          value={runs}
          min={RUNS_MIN}
          max={clampRuns(9999, height)}
          label={t('Resize Runs')}
          onSize={(v) => setPanes({ runs: clampRuns(v, box()?.height) })}
          reset={() => setPanes({ runs: PANE_DEFAULT.runs })}
          span={{ ...cols, gridRow: 2 }}
        />
      )}
      {showRuns && stripView(strip, () => setPanes({ runsOpen: false }))}
    </div>
  )
}

/** H7's Runs: each open run's place in the map and two-minute cells, each in the colour of the mate who held the run then; grey between stages. */
function RunsStrip({ rows, who, view, asking, pick, close }: { close?(): void; rows: StripRow[]; who: (id: string) => string; view: (id: string) => MateView | undefined; asking: string[]; pick(run: string): void }) {
  if (rows.length === 0) return null
  const tint = (id: string | null) => {
    const v = id ? view(id) : undefined
    return v ? ({ '--t': tintVar(v.slot) } as React.CSSProperties) : undefined
  }
  const held = [...new Set(rows.flatMap((r) => r.cells.flatMap((c) => (c.state === 'work' && c.mate ? [c.mate] : []))))]
  return (
    <section className="crew-strip" aria-label={t('Runs')}>
      <h4 className="crew-strip-head">
        <b>{t('Runs')}</b>
        <span className="dim">{tn(rows.length, '{n} open · each cell is two minutes on a stage', '{n} open · each cell is two minutes on a stage')}</span>
        {held.length > 0 && (
          <span className="crew-strip-mates">
            {held.map((id) => {
              const v = view(id)
              return (
                <span key={id}>
                  {v && (
                    <span className="mate-tile" style={tint(id)} aria-hidden>
                      <Glyph slot={v.slot} />
                    </span>
                  )}
                  {who(id)}
                </span>
              )
            })}
          </span>
        )}
        {close && <PaneClose pane={t('Runs')} close={close} />}
      </h4>
      <ol>
        {rows.map((r) => {
          const note = r.mate && asking.includes(r.mate) ? t('asks you') : r.pass > 1 ? ORD(r.pass) : null
          return (
            <li key={r.run}>
              <button type="button" className="mono crew-strip-run" data-row="pick" data-run={r.run} onClick={() => pick(r.run)}>
                {r.tag}
              </button>
              <span className="crew-strip-where">
                {r.place > 0 && <span className="ink">{t('{n} of {of}', { n: r.place, of: r.of })} </span>}
                <span className="dim">
                  · {r.stage}
                  {note && ` · ${note}`}
                </span>
              </span>
              <span className="crew-strip-cells" aria-hidden>
                {r.cells.map((c, i) => (
                  <i key={i} className={`${c.state}${c.shade ? ' alt' : ''}`} style={c.state === 'work' ? tint(c.mate) : undefined} title={c.stage ? `${c.stage}${c.mate ? ` · ${who(c.mate)}` : ''}` : undefined} />
                ))}
              </span>
              <span className="dim crew-strip-age">{r.waiting ? t('waiting') : t('{time} in', { time: span(Math.ceil((Date.now() - r.start) / CELL_MS) * CELL_MS) })}</span>
            </li>
          )
        })}
      </ol>
    </section>
  )
}

/** One line of a mate's recent work, as the inspector lists it: `LIN-73 ← Captain`, `LIN-73 → review`. */
function flowLine(f: CrewFlow, mine: Set<string>, tag: (run: string) => string): string {
  const run = f.run ? tag(f.run) : ''
  return mine.has(f.to) && !mine.has(f.from) ? `${run} ← ${nodeName(f.from)}` : `${run} → ${nodeName(f.to)}`
}

/** H7's mate inspector: who it is and runs on, where it works and for how long, its turn, bounces and lease, then the lines its work took lately. */
function MateInspector({ id, view, board, flows, who, avatar, open }: { id: string; view: MateView | undefined; board: CrewBoard; flows: CrewFlow[]; who: (id: string) => string; avatar: (id: string) => ReactNode; open(): void }) {
  const now = Date.now()
  const stages = board.stages.filter((s) => s.mates.some((m) => m.mate_id === id)).map((s) => s.stage)
  const mine = new Set(stages)
  const leases: CrewLease[] = (board.leases ?? []).filter((l) => l.mate_id === id)
  const since = Math.min(...leases.map((l) => l.claimed_at ?? now))
  const until = Math.max(0, ...leases.filter((l) => !l.wait).map((l) => l.lease_until ?? 0))
  const runs = new Set([...leases.map((l) => l.run), ...flows.filter((f) => f.mate === id && f.run).map((f) => f.run!)])
  const bounced = flows.filter((f) => f.kind === 'bounce' && f.run && runs.has(f.run))
  const tagOfRun = (r: string) => runTag(board, r)
  // What it holds first, each a line from the Captain as the graph draws it, then the lines its work took lately.
  const recent = [
    ...leases.map((l) => ({ text: `${tagOfRun(l.run)} ← ${nodeName(CAPTAIN)}`, kind: 'route' as const })),
    ...flows
      .filter((f) => mine.has(f.from) || mine.has(f.to) || f.mate === id)
      .slice(-6)
      .reverse()
      .map((f) => ({ text: flowLine(f, mine, tagOfRun), kind: f.kind })),
  ].slice(0, 6)
  const tag = (r: string) => runTag(board, r)
  const model = view ? railModel(view) : null
  const settings = view ? settingsDetail(view.effort ?? null, view.permission_mode ?? 'ask', view.mode_applied) : ''
  const rows: [string, ReactNode][] = [
    [t('Stage'), stages.length ? `${stages.join(', ')}${leases.length ? ` · ${span(now - since)}` : ''}` : t('none on the map')],
    ...(view ? [[t('Turn'), `${statusLabel(view.status)} · ${span(now - view.status_since)}`] as [string, ReactNode]] : []),
    [t('Bounces'), bounced.length ? <span className="crew-bounced">{`${bounced.length} · ${[...new Set(bounced.map((f) => tag(f.run!)))].join(', ')}`}</span> : '0'],
    ...leases.filter((l) => l.wait).map((l) => [tagOfRun(l.run), waitWords(l.wait!.on)] as [string, ReactNode]),
    ...(until > 0 ? [[t('Lease'), t('until {time}', { time: when(until, now) })] as [string, ReactNode]] : []),
  ]
  return (
    <div className="crew-inspector">
      <h4 className="crew-full-cap">{t('Mate inspector')}</h4>
      <div className="crew-inspector-head" style={view ? ({ '--t': tintVar(view.slot) } as React.CSSProperties) : undefined}>
        <i aria-hidden />
        <b>{who(id)}</b>
        {view && <span className="mono dim">#{view.number}</span>}
      </div>
      {(model || settings) && <p className="dim crew-inspector-sub">{[model?.name, settings].filter(Boolean).join(' · ')}</p>}
      <dl>
        {rows.map(([k, v]) => (
          <Fragment key={k}>
            <dt className="dim">{k}</dt>
            <dd>{v}</dd>
          </Fragment>
        ))}
      </dl>
      <h4 className="crew-full-cap">{t('Active runs')}</h4>
      {recent.length === 0 ? (
        <p className="dim">{t('Nothing moved lately.')}</p>
      ) : (
        <ul className="crew-inspector-runs">
          {recent.map((f, i) => (
            <li key={i}>
              <span>{f.text}</span>
              <span className={`mono crew-flow-kind ${f.kind}`}>{edgeWord(f.kind)}</span>
            </li>
          ))}
        </ul>
      )}
      <div className="crew-card-actions crew-full-actions">
        <button type="button" className="btn" onClick={open}>
          {avatar(id)}
          {t('Open {name}', { name: who(id) })}
        </button>
      </div>
    </div>
  )
}

/** The head's counts: mates on the map, runs live, lanes running (the same numbers the Lanes view shows). */
function counts(board: CrewBoard | null, lanes: { total: number; running: number }): string {
  if (!board?.crew) return ''
  const mates = new Set(board.stages.flatMap((s) => s.mates.map((m) => m.mate_id)))
  const runs = new Set(board.stages.flatMap((s) => stageRuns(s, board.queue, board.leases).map((d) => d.run)))
  return [tn(mates.size, '{n} mate', '{n} mates'), tn(runs.size, '{n} run live', '{n} runs live'), t('{n} of {of} lanes running', { n: lanes.running, of: lanes.total })].join(' · ')
}

/** H7's head: `5 mates · 1 Captain / 6 runs`. */
function flowCounts(board: CrewBoard | null): string {
  if (!board?.crew) return ''
  const runs = new Set(board.stages.flatMap((s) => stageRuns(s, board.queue, board.leases).map((d) => d.run)))
  return `${tn(crewMates(board, []).length, '{n} mate', '{n} mates')} · ${t('1 Captain')} / ${tn(runs.size, '{n} run', '{n} runs')}`
}

export function CrewFull({
  bridge,
  state,
  workspace,
  run,
  name,
  style,
  repos = 1,
  covered = false,
  tab: shown,
  bare = false,
  graph = graphMode(),
  pick,
  onPick,
}: {
  bridge: Bridge
  state: DaemonState
  workspace: number
  run: string | null
  name: string
  style?: React.CSSProperties
  /** The workspace's GitHub repositories: with more than one, a bare `pr:N` score names none of them. */
  repos?: number
  /** A sheet is over the view: Esc is the sheet's. */
  covered?: boolean
  /** The Project home holds the tabs: this view shows `tab` and draws no header. */
  tab?: Tab
  /** Inside the Project home: no header, no autofocus, and Esc is the home's. */
  bare?: boolean
  /** The Graph tab's drawing: the mates graph (H7) or the stages of the map. */
  graph?: GraphMode
  /** The Project home holds the run picked on the mates graph, for its tab row (C2): the run, and `onPick` with its tag. */
  pick?: string | null
  onPick?(run: string | null, tag: string | null): void
}) {
  const [own, setTab] = useState<Tab>('graph')
  const tab = shown ?? own
  const [ownPick, setOwnPick] = useState<string | null>(null)
  const picked = onPick ? (pick ?? null) : ownPick
  // A mate picked on a stage's card: the side shows its inspector until a run is picked.
  const [mate, setMate] = useState<string | null>(null)
  const [gen, setGen] = useState(0)
  const { events, crew, error, retry: retryEvents } = useCrewEvents(bridge, workspace, true)
  const { board, error: boardError, at, retry: retryBoard, refresh } = useCrewBoard(bridge, workspace, true)
  const root = useRef<HTMLDivElement>(null)
  // The graph lays out for the width its column has (lib/crew.ts fullGraphAt).
  const main = useRef<HTMLElement>(null)
  const [mainWidth, setMainWidth] = useState(860)
  // The flow body's panes: sizes and open state, kept per workspace (#1024).
  const [panes, setPanes] = usePanes(workspace)
  useEffect(() => {
    const el = main.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(([e]) => setMainWidth(e.contentRect.width))
    ro.observe(el)
    return () => ro.disconnect()
  })
  const all = new Map([...state.mates, ...state.helpers].map((m) => [m.id, m]))
  const who = (id: string) => {
    const m = all.get(id)
    return m ? label(m) : id
  }
  const handle = (id: string) => all.get(id)?.name || who(id)
  const avatar = (id: string) => mateAvatar(all.get(id))
  const agent = (id: string) => railModel(all.get(id) ?? {})?.name ?? modelLabel(all.get(id)?.model)
  const roster = [...state.mates]
    .filter((m) => (m.workspace ?? 1) === workspace)
    .sort((a, b) => a.number - b.number)
    .map((m) => m.id)
  const idle = new Map([...state.mates, ...state.helpers].filter((m) => m.status === 'waiting' || m.status === 'error' || m.status === 'unreachable').map((m) => [m.id, m.status_since]))
  const order = board?.stages.map((s) => s.stage) ?? []
  const roles = new Map(board?.stages.map((s) => [s.stage, s.role]) ?? [])
  const [touches, setTouches] = useState<SessionTouch[]>([])
  // The branches sessions worked on, for each step's "branch …" (one read; a ttyld without touches leaves it out).
  useEffect(() => {
    let live = true
    bridge
      .api<{ touches: SessionTouch[] }>('GET', `/v1/crew/touches?workspace=${workspace}&kind=branch&limit=200`)
      .then((r) => live && setTouches(r.touches ?? []))
      .catch(() => {})
    return () => void (live = false)
  }, [bridge, workspace])
  const x: StepCtx = {
    roles,
    edges: new Map(board?.stages.map((st) => [st.stage, st.to ?? []]) ?? []),
    who: handle,
    avatar,
    agent,
    family: (id) => railModel(all.get(id) ?? {})?.family ?? null,
    lane: (st, r) => stepLane(events, st, r, Date.now()),
    branch: (st) => stepBranch(touches, st),
  }
  const runs = pickableRuns(board, events)
  // Until one is picked, the first run the log can tell the way of.
  const selected = picked && runs.includes(picked) ? picked : (runs.find((r) => events.some((e) => e.run === r)) ?? runs[0] ?? null)
  const journey = selected ? runJourney(events, selected, order) : null
  const detail = run ? runJourney(events, run, order) : null
  const problems = mapProblems(board)
  const flows = board?.crew ? crewFlows(events, board) : []
  const asking = (state.approvals ?? []).map((a) => a.mate_id)
  const setPicked = (r: string | null) => (onPick ? onPick(r, r ? runTag(board, r) : null) : setOwnPick(r))
  // Picking a run or a mate opens Inspected again if it was closed: it is where the pick shows.
  const showSide = () => panes.sideOpen || setPanes({ sideOpen: true })
  const pickRun = (r: string) => (setMate(null), setPicked(r), showSide())
  // H7 opens on the mate holding the most runs, its inspector on the side; a run picked shows its path instead (C2).
  const busiest = board?.crew ? (crewMates(board, asking).reduce<{ id: string; n: number } | null>((b, m) => (m.runs.length > (b?.n ?? 0) ? { id: m.id, n: m.runs.length } : b), null)?.id ?? null) : null
  const flowMate = mate ?? (picked ? null : busiest)
  const pickMate = (id: string) => (setMate(id), picked && setPicked(null), showSide())
  const retry = () => (retryEvents(), retryBoard())
  const close = () => void bridge.hideCrew().then(() => bridge.focusBar())
  const back = () => void bridge.showCrew(null)
  const openRun = (r: string) => void bridge.showCrew(r)
  const openMate = (id: string) => void bridge.openBox(id, { focus: true })
  const pickTab = (v: Tab) => (setTab(v), run && back())

  // Esc: from a run back to the map, from the map back to the boxes. A field that took the key keeps it.
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      // A sheet over the view (Project, Settings…) takes Esc first.
      if (e.key !== 'Escape' || e.defaultPrevented || covered || bare) return
      const el = e.target as HTMLElement | null
      if (el?.closest?.('input, textarea, select, [contenteditable="true"]')) return
      e.preventDefault()
      if (run) back()
      else close()
    }
    window.addEventListener('keydown', on)
    return () => window.removeEventListener('keydown', on)
  }, [run, covered, bare])
  useEffect(() => void (bare || root.current?.focus()), [])

  return (
    <div className={`crew-full${bare ? ' bare' : ''}`} style={style} ref={root} tabIndex={-1} role="region" aria-label={t('Crew, full view')}>
      {!bare && <header className="crew-full-head">
        <nav className="crew-crumbs" aria-label={t('Where you are')}>
          {run ? (
            <>
              <button type="button" className="link" onClick={back}>
                {t('Crew')}
              </button>
              <span className="dim" aria-hidden>
                ›
              </span>
              <b className="mono">{run}</b>
            </>
          ) : (
            <b>{t('Crew')}</b>
          )}
          <span className="dim">{name}</span>
        </nav>
        <div className="crew-seg" role="tablist" aria-label={t('Crew views')}>
          {TABS.map((v) => (
            <button key={v} role="tab" aria-selected={v === tab} className={v === tab ? 'on' : ''} onClick={() => pickTab(v)}>
              {tabName(v)}
            </button>
          ))}
        </div>
        <span className="dim crew-full-counts">{counts(board, laneTotals(events, roster, board, idle, Date.now()))}</span>
        <button type="button" className="icon-btn crew-full-split" title={t('Back to the boxes ({key})', { key: 'Esc' })} aria-label={t('Close')} onClick={close}>
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <rect x="3" y="4" width="18" height="16" rx="3" />
            <path d="M12 4v16" />
          </svg>
        </button>
        <kbd className="crew-full-key dim">{hint('project-view')}</kbd>
      </header>}
      {crew === false ? (
        <CrewOff key={gen} bridge={bridge} workspace={workspace} on={() => (setGen((g) => g + 1), retry())} />
      ) : (
        <>
          {(error || boardError) && <Unreachable at={at} retry={retry} />}
          {run ? (
            detail ? (
              <RunDetail bridge={bridge} workspace={workspace} repos={repos} tag={runTag(board, detail.run)} j={detail} x={x} />
            ) : (
              <p className="dim crew-empty">{events.length ? t('{run} has no events in the last {n} the view keeps.', { run, n: events.length }) : t('Loading…')}</p>
            )
          ) : tab === 'graph' && graph === 'mates' ? (
            <FlowBody
              run={!(flowMate || !selected)}
              panes={panes}
              setPanes={setPanes}
              strip={board?.crew ? runStrip(board, events, Date.now()) : []}
              stripView={(rows, close) => <RunsStrip rows={rows} who={handle} view={(id) => all.get(id)} asking={asking} pick={pickRun} close={close} />}
              main={
                <section className="crew-full-main" ref={main}>
                  {flowMate || !selected ? (
                    <div className="crew-flow-head">
                      <b>{t('Crew')}</b>
                      <span className="dim">{flowCounts(board)}</span>
                      <FlowLegend caps />
                      <PaneOpeners panes={panes} setPanes={setPanes} runs={!!board?.crew && runStrip(board, events, Date.now()).length > 0} />
                    </div>
                  ) : (
                    <>
                      <div className="crew-flow-head">
                        <h4 className="crew-full-cap">{t('Crew · live')}</h4>
                        <span className="dim">{t('Every line is a run moving between the Captain and a mate. Pulses go the way the work goes.')}</span>
                        <PaneOpeners panes={panes} setPanes={setPanes} runs={!!board?.crew && runStrip(board, events, Date.now()).length > 0} />
                      </div>
                      <FlowLegend
                        extra={
                          <span>
                            <i className="line path" aria-hidden />
                            {t("{run}'s path", { run: runTag(board, selected) })}
                          </span>
                        }
                      />
                    </>
                  )}
                  {board?.crew ? (
                    <MatesGraph bridge={bridge} board={board} flows={flows} asking={asking} who={handle} mateOf={(id) => all.get(id)} stale={boardError} width={mainWidth - 44} fitBox mate={flowMate} run={flowMate ? null : selected} hops={journey?.steps.flatMap((st) => (st.mate ? [st.mate] : [])) ?? []} onMate={pickMate} />
                  ) : (
                    !boardError && <p className="dim crew-empty">{t('Loading…')}</p>
                  )}
                </section>
              }
              side={
                <aside className="crew-full-side">
                  <div className="crew-pane-bar">
                    <span className="dim">{t('Inspected')}</span>
                    <PaneClose pane={t('Inspected')} close={() => setPanes({ sideOpen: false })} />
                  </div>
                  {flowMate && board?.crew ? (
                    <MateInspector id={flowMate} view={all.get(flowMate)} board={board} flows={flows} who={handle} avatar={avatar} open={() => openMate(flowMate)} />
                  ) : (
                    <>
                      <h4 className="crew-full-cap">{t('Selected run')}</h4>
                      {journey ? (
                        <SelectedRun j={journey} x={x} tag={runTag(board, journey.run)} open={() => openRun(journey.run)} openMate={openMate} />
                      ) : (
                        <p className="dim">{runs.length ? t('Click a run on the map.') : t('No runs yet')}</p>
                      )}
                    </>
                  )}
                </aside>
              }
            />
          ) : tab === 'graph' ? (
            <div className="crew-full-body">
              <section className="crew-full-main" ref={main}>
                <h4 className="crew-full-cap">
                  {t('Crew map · live')} <span className="dim">{t('Edges read top to bottom, first match wins. Dashed edges have a guard ttyld checks.')}</span>
                </h4>
                {board?.crew ? (
                  <Graph board={board} who={handle} mateOf={(id) => all.get(id)} problems={problems} stale={boardError} onHold={async (stage, held) => { await bridge.api('POST', `/v1/crew/stages/${encodeURIComponent(stage)}/hold?workspace=${workspace}`, { held }); await refresh() }} size={fullGraphAt(mainWidth)} run={mate ? null : selected} path={mate ? undefined : journey?.path} onRun={pickRun} flows={flows} asking={asking} onMate={setMate} />
                ) : (
                  !boardError && <p className="dim crew-empty">{t('Loading…')}</p>
                )}
                <GraphLegend
                  extra={
                    <>
                      <span className="path">
                        <i className="line path" aria-hidden />
                        {selected ? t("{run}'s path", { run: runTag(board, selected) }) : t("selected run's path")}
                      </span>
                      <span className="crew-full-hint">{t('Click a run for its path, a stage for its queue. Reduced motion turns the pulses off.')}</span>
                    </>
                  }
                />
                {board?.crew && <RunsStrip rows={runStrip(board, events, Date.now())} who={handle} view={(id) => all.get(id)} asking={asking} pick={pickRun} />}
              </section>
              <aside className="crew-full-side">
                {mate && board?.crew ? (
                  <MateInspector id={mate} view={all.get(mate)} board={board} flows={flows} who={handle} avatar={avatar} open={() => openMate(mate)} />
                ) : (
                  <>
                    <h4 className="crew-full-cap">{t('Selected run')}</h4>
                    {journey ? (
                      <SelectedRun j={journey} x={x} tag={runTag(board, journey.run)} open={() => openRun(journey.run)} openMate={openMate} />
                    ) : (
                      <p className="dim">{runs.length ? t('Click a run on the map.') : t('No runs yet')}</p>
                    )}
                  </>
                )}
              </aside>
            </div>
          ) : (
            <div className="crew-full-body one">
              {tab === 'lanes' && <Lanes events={events} mates={roster} idle={idle} who={handle} mateOf={(id) => all.get(id)} board={board} openMates={(ids) => ids.forEach(openMate)} />}
              {tab === 'stream' && <Stream events={events} who={handle} live={!error} roster={roster} mateOf={(id) => all.get(id)} tag={(r) => runTag(board, r)} />}
              {tab === 'feed' && <Feed key={workspace} bridge={bridge} workspace={workspace} events={events} roster={roster} who={who} handle={handle} avatar={avatar} tag={(r) => runTag(board, r)} />}
            </div>
          )}
        </>
      )}
    </div>
  )
}
