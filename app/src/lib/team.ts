// The coding team's runs as the huddle shows them: one chain of handoffs
// (pm to eng to review) and its merge card, kept current from stream events.

import type { HandoffView, MergeView, RunView } from './types.ts'
import { t, tn } from './i18n/index.ts'

/** Folds a handoff into the runs, newest run first. */
export function applyHandoff(runs: RunView[], h: HandoffView): RunView[] {
  const i = runs.findIndex((r) => r.id === h.run)
  if (i < 0) {
    return [{ id: h.run, started_at: h.created_at, updated_at: h.created_at, steps: [h], merges: [] }, ...runs]
  }
  const r = runs[i]!
  if (r.steps.some((s) => s.id === h.id)) return runs
  const next = { ...r, updated_at: Math.max(r.updated_at, h.created_at), steps: [...r.steps, h] }
  return [next, ...runs.filter((_, j) => j !== i)]
}

/** Folds a merge card into its run (merge cards outside a run are skipped). */
export function applyMerge(runs: RunView[], m: MergeView): RunView[] {
  if (!m.run) return runs
  const i = runs.findIndex((r) => r.id === m.run)
  if (i < 0) return runs
  const r = runs[i]!
  const merges = r.merges.some((x) => x.id === m.id) ? r.merges.map((x) => (x.id === m.id ? m : x)) : [...r.merges, m]
  const next = { ...r, merges, updated_at: Math.max(r.updated_at, m.resolved_at ?? m.created_at) }
  return [next, ...runs.filter((_, j) => j !== i)]
}

/** The run's headline: the first task handed over ("LIN-42: CSV export"). */
export function runTitle(r: RunView): string {
  return r.steps[0]?.task.split('\n')[0] ?? t('Team run')
}

/** Who the run went through, in order: `pm → eng → review`. */
export function runChain(r: RunView): string {
  const who: string[] = []
  for (const h of r.steps) {
    for (const l of [h.from_label, h.to_label]) {
      const role = roleOf(l)
      if (who[who.length - 1] !== role) who.push(role)
    }
  }
  return who.join(' → ')
}

export type RunPhase = 'working' | 'needs-you' | 'shipped' | 'parked'

/** Where the run stands, for the footer and the dock badge. */
export function runPhase(r: RunView): RunPhase {
  if (r.merges.some((m) => m.state === 'open' || m.state === 'merging')) return 'needs-you'
  const last = r.merges[r.merges.length - 1]
  if (last?.state === 'merged') return 'shipped'
  if (last?.state === 'declined') return 'parked'
  return 'working'
}

export function phaseText(r: RunView): string {
  const n = r.steps.length
  const steps = tn(n, '{n} handoff', '{n} handoffs')
  switch (runPhase(r)) {
    case 'needs-you':
      return `${steps} · ${t('waiting for your merge')}`
    case 'shipped':
      return `${steps} · ${t('shipped')}`
    case 'parked':
      return `${steps} · ${t('sent back')}`
    default:
      return `${steps} · ${t('in progress')}`
  }
}

/** The role name in a label like `#2 eng`, else the label. */
export function roleOf(label: string): string {
  return label.replace(/^#\d+\s*/, '') || label
}
