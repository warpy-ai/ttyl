// Routine schedules in words. ttyld stores five-field cron in local time
// (crates/ttyld/src/cron.rs); the app offers a few presets and shows any
// schedule as a short sentence. Pure, so it is tested.

export type Preset =
  | { kind: 'daily'; hour: number; minute: number }
  | { kind: 'weekdays'; hour: number; minute: number }
  | { kind: 'weekly'; day: number; hour: number; minute: number }
  | { kind: 'hourly'; minute: number }
  | { kind: 'custom'; cron: string }
  | { kind: 'github'; repo: string; events: string[] }

/** GitHub events a routine can start on (crates/ttyld/src/core/gh_routines.rs). */
export const GH_EVENTS: { key: string; label: string; phrase: string }[] = [
  { key: 'pr_opened', label: 'Pull request opened', phrase: 'a pull request opens' },
  { key: 'pr_merged', label: 'Pull request merged', phrase: 'a pull request merges' },
  { key: 'issue_opened', label: 'Issue opened', phrase: 'an issue opens' },
  { key: 'comment', label: 'New comment', phrase: 'someone comments' },
  { key: 'ci_failed', label: 'CI run failed', phrase: 'a workflow run fails' },
  { key: 'release', label: 'Release published', phrase: 'a release is published' },
]

/** "github owner/repo pr_merged,ci_failed" into its parts, or null. */
export function parseGithub(schedule: string): { repo: string; events: string[] } | null {
  const m = /^github\s+(\S+)\s+(\S+)$/i.exec(schedule.trim())
  if (!m) return null
  return { repo: m[1]!, events: m[2]!.split(',').filter(Boolean) }
}

export const isGithub = (schedule: string) => parseGithub(schedule) !== null

export const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const DAY_NAMES = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat']

export function toCron(p: Preset): string {
  switch (p.kind) {
    case 'daily':
      return `${p.minute} ${p.hour} * * *`
    case 'weekdays':
      return `${p.minute} ${p.hour} * * 1-5`
    case 'weekly':
      return `${p.minute} ${p.hour} * * ${p.day}`
    case 'hourly':
      return `${p.minute} * * * *`
    case 'custom':
      return p.cron.trim()
    case 'github':
      return `github ${p.repo.trim()} ${p.events.join(',')}`
  }
}

const num = (s: string, lo: number, hi: number): number | null => {
  if (!/^\d{1,2}$/.test(s)) return null
  const n = Number(s)
  return n >= lo && n <= hi ? n : null
}

function weekday(s: string): number | null {
  const i = DAY_NAMES.indexOf(s.toLowerCase())
  if (i >= 0) return i
  const n = num(s, 0, 7)
  return n === null ? null : n % 7
}

/** Reads a cron string back into the preset that wrote it, if any. */
export function fromCron(cron: string): Preset {
  const gh = parseGithub(cron)
  if (gh) return { kind: 'github', ...gh }
  const c = cron.trim().toLowerCase()
  if (c === '@hourly') return { kind: 'hourly', minute: 0 }
  if (c === '@daily' || c === '@midnight') return { kind: 'daily', hour: 0, minute: 0 }
  if (c === '@weekly') return { kind: 'weekly', day: 0, hour: 0, minute: 0 }
  const f = c.split(/\s+/)
  if (f.length === 5) {
    const [mi, h, dom, mon, dow] = f as [string, string, string, string, string]
    const minute = num(mi, 0, 59)
    if (minute !== null && h === '*' && dom === '*' && mon === '*' && dow === '*') return { kind: 'hourly', minute }
    const hour = num(h, 0, 23)
    if (minute !== null && hour !== null && dom === '*' && mon === '*') {
      if (dow === '*') return { kind: 'daily', hour, minute }
      if (dow === '1-5' || dow === 'mon-fri') return { kind: 'weekdays', hour, minute }
      const d = weekday(dow)
      if (d !== null) return { kind: 'weekly', day: d, hour, minute }
    }
  }
  return { kind: 'custom', cron: cron.trim() }
}

export function clock(hour: number, minute: number): string {
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`
}

/** "Weekdays at 08:00", "Every hour at :15", or the cron itself. */
export function describe(cron: string): string {
  const p = fromCron(cron)
  switch (p.kind) {
    case 'daily':
      return `Every day at ${clock(p.hour, p.minute)}`
    case 'weekdays':
      return `Weekdays at ${clock(p.hour, p.minute)}`
    case 'weekly':
      return `${DAYS[p.day]}s at ${clock(p.hour, p.minute)}`
    case 'hourly':
      return p.minute === 0 ? 'Every hour' : `Every hour at :${String(p.minute).padStart(2, '0')}`
    case 'github': {
      const phrases = p.events.map((e) => GH_EVENTS.find((g) => g.key === e)?.phrase ?? e)
      const list =
        phrases.length <= 1
          ? (phrases[0] ?? 'something happens')
          : `${phrases.slice(0, -1).join(', ')} or ${phrases.at(-1)}`
      return `When ${list} in ${p.repo}`
    }
    case 'custom': {
      const c = cron.trim().toLowerCase()
      if (c === '@monthly') return 'The 1st of every month at 00:00'
      if (c === '@yearly' || c === '@annually') return 'Every 1 January at 00:00'
      const m = /^(\d{1,2}) (\d{1,2}) (\d{1,2}) \* \*$/.exec(c)
      if (m && Number(m[1]) < 60 && Number(m[2]) < 24 && Number(m[3]) >= 1 && Number(m[3]) <= 31)
        return `Monthly on the ${ordinal(Number(m[3]))} at ${clock(Number(m[2]), Number(m[1]))}`
      return `Cron: ${cron.trim()}`
    }
  }
}

function ordinal(n: number): string {
  const s = n % 100 >= 11 && n % 100 <= 13 ? 'th' : (['th', 'st', 'nd', 'rd'][n % 10] ?? 'th')
  return `${n}${s}`
}

/** "in 5 min", "in 9 h", "tomorrow 08:00", "Mon 08:00". */
export function until(at: number | null, now: number): string {
  if (at === null) return 'paused'
  const ms = at - now
  if (ms < 60_000) return 'in under a minute'
  if (ms < 3_600_000) return `in ${Math.round(ms / 60_000)} min`
  const d = new Date(at)
  const t = clock(d.getHours(), d.getMinutes())
  const today = new Date(now)
  const days = Math.round(
    (new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() -
      new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime()) /
      86_400_000,
  )
  if (days === 0) return `today ${t}`
  if (days === 1) return `tomorrow ${t}`
  if (days < 7) return `${DAYS[d.getDay()]!.slice(0, 3)} ${t}`
  return `${d.getDate()} ${d.toLocaleString('en', { month: 'short' })} ${t}`
}

/** Routine-run outcomes as the UI shows them. */
export function outcome(result: string | null): { tone: 'ok' | 'warn' | 'none'; text: string } {
  if (!result) return { tone: 'none', text: 'never run' }
  if (result === 'sent') return { tone: 'ok', text: 'sent' }
  return { tone: 'warn', text: result.replace(/^(skipped|failed): /, '') }
}
