// The coding team's activity: Rare UI's GitHub activity graph, fed with
// ttyl's own record of handoffs and merged pull requests per day (nothing
// is fetched from GitHub), and the repositories the team merged into.

import { useEffect, useState } from 'react'
import { GitHubActivity, type Contribution, type ContributionLevel } from './rare/github-activity.tsx'
import type { Bridge } from '../lib/bridge.ts'
import type { ActivityView } from '../lib/types.ts'
import { t } from '../lib/i18n/index.ts'

export const WEEKS = 26

const pad = (n: number) => String(n).padStart(2, '0')
const ymd = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`

function level(count: number): ContributionLevel {
  return count === 0 ? 0 : count === 1 ? 1 : count <= 3 ? 2 : count <= 6 ? 3 : 4
}

/** Every day from the Sunday `weeks` weeks back to today, zeros included. */
export function toContributions(activity: ActivityView, today = new Date(), weeks = WEEKS): Contribution[] {
  const counts = new Map(activity.days.map((d) => [d.date, d.count]))
  const start = new Date(today.getFullYear(), today.getMonth(), today.getDate() - (weeks - 1) * 7 - today.getDay())
  const out: Contribution[] = []
  for (const d = start; d <= today; d.setDate(d.getDate() + 1)) {
    const date = ymd(d)
    const count = counts.get(date) ?? 0
    out.push({ date, count, level: level(count) })
  }
  return out
}

export function TeamActivity({ bridge, version, workspace }: { bridge: Bridge; version: number; workspace?: number }) {
  const [activity, setActivity] = useState<ActivityView | null>(null)
  useEffect(() => {
    bridge
      .api<ActivityView>('GET', `/v1/factory/activity?days=${WEEKS * 7}${workspace ? `&workspace=${workspace}` : ''}`)
      .then(setActivity)
      .catch(() => setActivity(null))
  }, [bridge, version, workspace])
  if (!activity) return null
  return (
    <GitHubActivity
      className="team-activity"
      contributions={toContributions(activity)}
      repos={activity.repos.map((r) => ({ name: r.repo.split('/').pop() || r.repo, count: r.merged }))}
      months={6}
      showMonths
      label={t('Merged into:')}
    />
  )
}
