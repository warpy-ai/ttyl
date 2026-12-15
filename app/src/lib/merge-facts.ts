// What the merge card says of its pull request beyond the mate's summary
// (#733): GitHub's title, the size of the diff, the reviews and checks, and
// the evals grade. ttyld fills them in a moment after the card shows
// (crates/ttyld/src/core/merge_facts.rs); until then each is absent.

import { scoreText } from './crew.ts'
import { t, tn } from './i18n/index.ts'
import type { MergeView } from './types.ts'

/** The question's title and the summary under it. GitHub's title once ttyld
 *  has it, else the summary's first line stands in. */
export function mergeTitle(m: MergeView): { title: string; rest: string } {
  const summary = m.summary.trim()
  const [first = '', ...more] = summary.split('\n')
  const head = first.trim()
  const title = m.title?.trim()
  if (!title) return { title: head, rest: more.join('\n').trim() }
  // A summary that opens with the title doesn't say it twice.
  return { title, rest: head === title ? more.join('\n').trim() : summary }
}

/** "approved by review, CI green": the reviews' verdict and the checks, or
 *  null when neither is known. */
export function mergeStatus(m: MergeView): string | null {
  const review = m.review_state === 'approved' ? t('approved by review') : m.review_state === 'changes_requested' ? t('review asked for changes') : null
  const ci = m.ci_state === 'green' ? t('CI green') : m.ci_state === 'red' ? t('CI red') : m.ci_state === 'pending' ? t('CI pending') : null
  const parts = [review, ci].filter((p): p is string => !!p)
  return parts.length ? parts.join(', ') : null
}

/** "+212 −40 in 6 files · scored 0.88 on eng-pr": the diff's size and the
 *  grade, each when known; null when neither is. */
export function mergeStats(m: MergeView): string | null {
  const diff = [m.additions != null ? `+${m.additions}` : null, m.deletions != null ? `−${m.deletions}` : null, m.files != null ? tn(m.files, 'in {n} file', 'in {n} files') : null]
    .filter((p): p is string => !!p)
    .join(' ')
  const score =
    m.score == null ? null : m.scorer ? t('scored {score} on {scorer}', { score: scoreText(m.score), scorer: m.scorer }) : t('scored {score}', { score: scoreText(m.score) })
  const parts = [diff, score].filter((p): p is string => !!p)
  return parts.length ? parts.join(' · ') : null
}
