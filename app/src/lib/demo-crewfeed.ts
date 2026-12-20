// The demo's `GET /v1/crew/feed` under `?crew` (C5): what the crew's events
// mean to one mate, as ttyld scores them. Two urgent items, a digest of
// three in five slots, and the rest held for one of three reasons.

import type { CrewFeed, FeedItem } from './types.ts'

/** One mate's feed; `id` turns a demo mate's name into its id. */
export function demoCrewFeed(path: string, id: (name: string) => string, now = Date.now()): CrewFeed {
  const q = new URLSearchParams(path.split('?')[1] ?? '')
  const mate = q.get('mate') ?? ''
  const run = q.get('run')
  const held = Number(q.get('held') ?? 0)
  const min = 60_000
  let seq = 900
  const item = (ago: number, kind: string, by: string | null, itemRun: string | null, detail: string, score: number, code: string, args: string[], reason: string, extra: Partial<FeedItem> = {}): FeedItem => ({
    seq: seq++,
    at: now - ago * min,
    kind,
    mate_id: by ? id(by) : null,
    ...(by ? { mate_name: by } : {}),
    run: itemRun,
    detail,
    score,
    reason,
    reason_code: code,
    reason_args: args,
    delivered: false,
    ...extra,
  })
  const urgent = [
    item(2, 'status', 'perf', null, 'is editing `limit.ts` on LIN-74 too', 0.94, 'file_clash', ['r_73', 'app/src/share/limit.ts'], 'a file clash with your lane on r_73 (app/src/share/limit.ts)'),
    item(4, 'reply', 'inbox', 'r_73', '"the limit needs a test"', 0.91, 'mention_run', [], 'mentions you, on your run'),
  ]
  const digest = [
    item(6, 'needs_ready', null, 'r_73', 'Replay endpoint in ttyld is queued in implement', 0.78, 'needs_ready', [], 'a task your run needs is ready'),
    item(9, 'ci', null, null, 'CI on main is red: `share.test.ts`', 0.71, 'files_touched', [], 'touches files your lanes edit'),
    item(12, 'reply', 'research', 'r_82', 'notes on cold start cache the share sheet', 0.64, 'keyword', [], 'keyword match on your task'),
  ]
  const heldItems = [
    item(3, 'merge', 'release', null, 'merged #71', 0.31, 'low', [], 'scored under 0.6', { held: 'low' }),
    item(5, 'claim', 'research', 'r_82', 'took stage triage, epoch 1', 0, 'filtered', [], 'not your run, stage or files', { held: 'filtered' }),
    item(7, 'ci', null, 'r_74', '#614 passing', 0.4, 'folded', [], 'folded', { held: 'folded', folded: 9 }),
  ]
  const mine = (i: FeedItem) => !run || i.run === run
  return {
    workspace: Number(q.get('workspace') ?? 1),
    mate_id: mate,
    ...(run ? { run } : {}),
    urgent_from: 0.9,
    digest_from: 0.6,
    urgent: urgent.filter(mine),
    digest: { of: 5, used: digest.filter(mine).length, items: digest.filter(mine) },
    held: {
      total: 41,
      by_reason: [
        { code: 'filtered', count: 29, label: 'dropped by the free filter: not your run, stage or files' },
        { code: 'low', count: 9, label: 'scored under 0.6, such as release merged #71 (0.31)', args: ['0.6', 'release merged #71', '0.31'] },
        { code: 'folded', count: 3, label: 'folded: 10 CI updates on #614 became 1 line', args: ['10', 'ci', '#614', '0'] },
      ],
      items: held > 0 ? heldItems.slice(0, held) : [],
    },
  }
}
