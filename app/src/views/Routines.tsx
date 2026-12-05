// Routines (docs/ROUTINES.md): prompts a named mate gets on a schedule or
// on GitHub events, each in one workspace. Their home is the workspace's
// settings (`WorkspaceRoutines`); a mate's menu has "Schedule…", which
// opens the same form for it; Settings → Routines is the overview of every
// workspace's (`RoutinesOverview`).

import { useEffect, useMemo, useRef, useState } from 'react'
import type { Bridge } from '../lib/bridge.ts'
import { clock, DAYS, describe, fromCron, GH_EVENTS, isGithub, outcome, toCron, until, type Preset } from '../lib/schedule.ts'
import { byWorkspace, mateNames, openMate, routineWorkspace, useRoutines } from '../lib/routines.ts'
import type { MateView, ProfileView, RoutineView, WorkspaceView } from '../lib/types.ts'
import { t } from '../lib/i18n/index.ts'

/** The longest prompt ttyld keeps (docs/ROUTINES.md). */
const PROMPT_MAX = 4000

/** Every open mate, kept current. */
function useMates(bridge: Bridge): MateView[] {
  const [mates, setMates] = useState<MateView[]>([])
  useEffect(() => {
    const load = () => void bridge.api<MateView[]>('GET', '/v1/mates').then(setMates, () => {})
    load()
    return bridge.onEvent((ev) => {
      if (ev.type === 'mate' || ev.type === 'mate_closed') load()
    })
  }, [bridge])
  return mates
}

/** The time on screen, a tick every 30 s, for "next in 5 min". */
function useNow(): number {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(id)
  }, [])
  return now
}

/** Routine rows: a click edits, the switch pauses, "Run now" runs. */
function RoutineRows({ bridge, items, onEdit, onChange }: { bridge: Bridge; items: RoutineView[]; onEdit(r: RoutineView): void; onChange?(): void }) {
  const now = useNow()
  const [error, setError] = useState<string | null>(null)
  const act = async (fn: () => Promise<unknown>) => {
    setError(null)
    try {
      await fn()
      onChange?.()
    } catch (e) {
      setError(String((e as Error).message ?? e))
    }
  }
  return (
    <>
      {error && <div className="manage-error">{error}</div>}
      <ul className="routines">
        {items.map((r) => {
          const o = outcome(r.last_result)
          return (
            <li key={r.id} className={r.enabled ? '' : 'paused'}>
              <button className="main" onClick={() => onEdit(r)} title={t('Edit')}>
                <div className="line1">
                  <span className="who">@{r.mate}</span>
                  <span className="when">{describe(r.schedule)}</span>
                  {r.profile !== 'default' && <span className="chip">{r.profile}</span>}
                </div>
                <div className="prompt">{r.prompt}</div>
                <div className="line3 dim">
                  {!r.enabled ? t('paused') : isGithub(r.schedule) ? t('on GitHub events') : t('next {when}', { when: until(r.next_run_at, now) })}
                  {' · '}
                  <span className={`outcome ${o.tone}`} title={r.last_result ?? undefined}>
                    {o.tone === 'warn' ? t('skipped: {why}', { why: o.text }) : o.text}
                  </span>
                </div>
              </button>
              <div className="row-actions">
                <label className="switch" title={r.enabled ? t('Pause') : t('Resume')}>
                  <input
                    type="checkbox"
                    checked={r.enabled}
                    aria-label={r.enabled ? t('Pause @{mate}', { mate: r.mate }) : t('Resume @{mate}', { mate: r.mate })}
                    onChange={(e) => act(() => bridge.api('PATCH', `/v1/routines/${r.id}`, { enabled: e.target.checked }))}
                  />
                  <span />
                </label>
                <button className="btn" onClick={() => act(() => bridge.api('POST', `/v1/routines/${r.id}/run`))}>
                  {t('Run now')}
                </button>
              </div>
            </li>
          )
        })}
      </ul>
    </>
  )
}

/** Settings → Routines: every workspace's routines, grouped by workspace. */
export function RoutinesOverview({ bridge, onChange }: { bridge: Bridge; onChange(): void }) {
  const loaded = useRoutines(bridge)
  const items = loaded ?? []
  const mates = useMates(bridge)
  const [workspaces, setWorkspaces] = useState<WorkspaceView[]>([])
  const [editing, setEditing] = useState<RoutineView | 'new' | null>(null)
  useEffect(() => {
    bridge.api<WorkspaceView[]>('GET', '/v1/workspaces').then(setWorkspaces, () => {})
  }, [bridge])
  const groups = byWorkspace(items, mates)

  if (editing) {
    const ws = editing === 'new' ? (groups[0]?.[0] ?? 1) : routineWorkspace(editing, mates)
    return (
      <RoutineForm
        className="manage-body"
        bridge={bridge}
        mates={mates}
        workspace={ws}
        workspaces={workspaces}
        routine={editing === 'new' ? null : editing}
        onDone={() => {
          setEditing(null)
          onChange()
        }}
      />
    )
  }
  const nameOf = (n: number) => workspaces.find((w) => w.n === n)?.name ?? t('Workspace {n}', { n })
  return (
    <div className="manage-body">
      {loaded && items.length === 0 && (
        <div className="empty">
          <p>{t('No routines yet.')}</p>
          <p className="dim">
            {t(
              'A routine sends a prompt to a named mate on a schedule, like a morning brief on weekdays at 08:00. It runs while the app is closed, as long as your Mac is awake.',
            )}
          </p>
        </div>
      )}
      {groups.map(([n, rs]) => (
        <section key={n} className="routine-group" aria-label={nameOf(n)}>
          <h3>
            <span className="mono">{n}</span> {nameOf(n)}
            <button className="link" onClick={() => void bridge.showManage('workspaces', n)}>
              {t('Workspace settings')}
            </button>
          </h3>
          <RoutineRows bridge={bridge} items={rs} onEdit={setEditing} onChange={onChange} />
        </section>
      ))}
      <footer>
        <button className="btn primary" onClick={() => setEditing('new')}>
          {t('New routine')}
        </button>
      </footer>
    </div>
  )
}

/**
 * Workspace settings → Routines: this workspace's routines, and the form
 * that adds one here. `schedule` opens the form for that mate (the mate
 * menu's "Schedule…"); a new `at` opens it again.
 */
export function WorkspaceRoutines({ bridge, workspace, mates, schedule }: { bridge: Bridge; workspace: number; mates: MateView[]; schedule?: { mate: string; at: number } | null }) {
  const all = useRoutines(bridge)
  const items = byWorkspace(all ?? [], mates).find(([n]) => n === workspace)?.[1] ?? []
  const [editing, setEditing] = useState<RoutineView | { mate: string } | null>(null)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => setEditing(null), [workspace])
  useEffect(() => {
    if (!schedule) return
    setEditing({ mate: schedule.mate })
    // After the form renders: the section sits low in a long panel.
    requestAnimationFrame(() => ref.current?.scrollIntoView({ block: 'start', behavior: 'smooth' }))
  }, [schedule?.at])
  return (
    <div className="field ws-routines" ref={ref}>
      <span>{t('Routines')}</span>
      {editing ? (
        <RoutineForm
          className="inline"
          bridge={bridge}
          mates={mates}
          workspace={workspace}
          routine={'id' in editing ? (editing as RoutineView) : null}
          mate={'id' in editing ? undefined : editing.mate}
          onDone={() => setEditing(null)}
        />
      ) : (
        <>
          {items.length > 0 && <RoutineRows bridge={bridge} items={items} onEdit={setEditing} />}
          <div className="cleanup-line">
            <span className="dim">{items.length ? '' : t('No routines here yet.')}</span>
            <button type="button" className="btn" onClick={() => setEditing({ mate: '' })}>
              {t('New routine')}
            </button>
          </div>
        </>
      )}
      <small className="dim">{t("A routine sends a prompt to a mate in this workspace on a schedule, and starts the mate if it isn't open.")}</small>
    </div>
  )
}

const PRESETS: { kind: Preset['kind']; label: string }[] = [
  { kind: 'weekdays', label: t('Weekdays') },
  { kind: 'daily', label: t('Every day') },
  { kind: 'weekly', label: t('Once a week') },
  { kind: 'hourly', label: t('Every hour') },
  { kind: 'github', label: t('On GitHub events') },
  { kind: 'custom', label: t('Custom (cron)') },
]

/**
 * A new routine, or `routine` to edit. It belongs to `workspace`; with
 * `workspaces` the form lets you pick another. The mate field suggests the
 * workspace's mates, and for one that is open the profile is that mate's,
 * so the picker hides.
 */
export function RoutineForm({
  bridge,
  mates,
  workspace: initialWorkspace,
  workspaces,
  routine,
  mate: initialMate,
  className = '',
  onDone,
}: {
  bridge: Bridge
  mates: MateView[]
  workspace: number
  workspaces?: WorkspaceView[]
  routine: RoutineView | null
  /** A new routine's mate, filled in. */
  mate?: string
  className?: string
  onDone(): void
}) {
  const initial = useMemo<Preset>(() => (routine ? fromCron(routine.schedule) : { kind: 'weekdays', hour: 8, minute: 0 }), [routine])
  const [kind, setKind] = useState<Preset['kind']>(initial.kind)
  const [time, setTime] = useState('hour' in initial ? clock(initial.hour, initial.minute) : 'minute' in initial ? clock(8, initial.minute) : '08:00')
  const [day, setDay] = useState(initial.kind === 'weekly' ? initial.day : 1)
  const [cron, setCron] = useState(routine && initial.kind === 'custom' ? routine.schedule : '0 8 * * 1-5')
  const [repo, setRepo] = useState(initial.kind === 'github' ? initial.repo : '')
  const [events, setEvents] = useState<string[]>(initial.kind === 'github' ? initial.events : ['pr_merged'])
  const [workspace, setWorkspace] = useState(initialWorkspace)
  const [mate, setMate] = useState(routine?.mate ?? initialMate ?? '')
  const [profile, setProfile] = useState(routine?.profile ?? 'default')
  const [profiles, setProfiles] = useState<string[]>([])
  const [prompt, setPrompt] = useState(routine?.prompt ?? '')
  const [error, setError] = useState<string | null>(null)
  const [confirmDelete, setConfirmDelete] = useState(false)
  useEffect(() => {
    bridge.api<ProfileView[]>('GET', '/v1/profiles').then((ps) => setProfiles(ps.map((p) => p.name)), () => {})
  }, [bridge])

  // An open mate with this name here: the routine runs in it, with its profile.
  const open = openMate(mates, mate, workspace)
  const suggestions = mateNames(mates, workspace)
  const listId = `routine-mates-${workspace}`

  const [hh, mm] = time.split(':').map(Number) as [number, number]
  const preset: Preset =
    kind === 'custom'
      ? { kind, cron }
      : kind === 'github'
        ? { kind, repo, events }
        : kind === 'hourly'
          ? { kind, minute: mm || 0 }
          : kind === 'weekly'
            ? { kind, day, hour: hh || 0, minute: mm || 0 }
            : { kind, hour: hh || 0, minute: mm || 0 }
  const schedule = toCron(preset)

  async function save() {
    setError(null)
    if (kind === 'github' && events.length === 0) {
      setError(t('Pick at least one GitHub event.'))
      return
    }
    const body: Record<string, unknown> = { mate: mate.trim(), profile: open?.profile ?? profile, schedule, prompt: prompt.trim() }
    try {
      if (routine) {
        // Moving a routine to another workspace (docs/ROUTINES.md, PatchRoutine.workspace).
        if (workspace !== routineWorkspace(routine, mates)) body.workspace = workspace
        await bridge.api('PATCH', `/v1/routines/${routine.id}`, body)
      } else await bridge.api('POST', '/v1/routines', { ...body, workspace })
      onDone()
    } catch (e) {
      setError(String((e as Error).message ?? e))
    }
  }

  const nameOf = (w: WorkspaceView) => (w.name ? `${w.n} · ${w.name}` : t('Workspace {n}', { n: w.n }))
  return (
    <form
      className={`routine-form ${className}`}
      onSubmit={(e) => {
        e.preventDefault()
        void save()
      }}
    >
      {workspaces && workspaces.length > 0 && (
        <label>
          <span>{t('Workspace')}</span>
          <select value={workspace} onChange={(e) => setWorkspace(Number(e.target.value))}>
            {[...workspaces, ...(workspaces.some((w) => w.n === workspace) ? [] : [{ n: workspace, name: null } as WorkspaceView])].map((w) => (
              <option key={w.n} value={w.n}>
                {nameOf(w)}
              </option>
            ))}
          </select>
        </label>
      )}
      <label>
        <span>{t('Mate')}</span>
        <div className="at">
          <span className="dim">@</span>
          <input
            value={mate}
            onChange={(e) => setMate(e.target.value.toLowerCase())}
            placeholder={suggestions[0] ?? 'morning-brief'}
            list={listId}
            maxLength={16}
            autoFocus={!routine && !initialMate}
            required
          />
          <datalist id={listId}>
            {suggestions.map((n) => (
              <option key={n} value={n} />
            ))}
          </datalist>
        </div>
        <small className="dim">
          {open ? t('Runs in @{mate}, open in this workspace.', { mate: open.name! }) : t("Runs in the mate with this name in this workspace, and starts it if it isn't open.")}
        </small>
      </label>
      <label>
        <span>{t('When')}</span>
        <div className="when-row">
          <select value={kind} onChange={(e) => setKind(e.target.value as Preset['kind'])}>
            {PRESETS.map((p) => (
              <option key={p.kind} value={p.kind}>
                {p.label}
              </option>
            ))}
          </select>
          {kind === 'weekly' && (
            <select value={day} onChange={(e) => setDay(Number(e.target.value))} aria-label={t('Day')}>
              {DAYS.map((d, i) => (
                <option key={d} value={i}>
                  {d}
                </option>
              ))}
            </select>
          )}
          {kind === 'hourly' && (
            <select value={mm} onChange={(e) => setTime(clock(8, Number(e.target.value)))} aria-label={t('Minute')}>
              {[0, 15, 30, 45].map((m) => (
                <option key={m} value={m}>
                  {t('at :{mm}', { mm: String(m).padStart(2, '0') })}
                </option>
              ))}
            </select>
          )}
          {kind === 'github' && (
            <input
              className="mono"
              value={repo}
              onChange={(e) => setRepo(e.target.value.trim())}
              placeholder="owner/repo"
              pattern="[A-Za-z0-9_.\-]+/[A-Za-z0-9_.\-]+"
              aria-label={t('Repository')}
              required
            />
          )}
          {kind !== 'hourly' && kind !== 'custom' && kind !== 'github' && (
            <input type="time" value={time} onChange={(e) => setTime(e.target.value)} aria-label={t('Time')} required />
          )}
          {kind === 'custom' && <input className="mono" value={cron} onChange={(e) => setCron(e.target.value)} aria-label="Cron" required />}
        </div>
        {kind === 'github' && (
          <div className="gh-events">
            {GH_EVENTS.map((g) => (
              <label key={g.key} className="check">
                <input
                  type="checkbox"
                  checked={events.includes(g.key)}
                  onChange={(e) =>
                    setEvents((list) =>
                      e.target.checked ? GH_EVENTS.map((x) => x.key).filter((k) => k === g.key || list.includes(k)) : list.filter((k) => k !== g.key),
                    )
                  }
                />
                <span>{g.label}</span>
              </label>
            ))}
          </div>
        )}
        <small className="dim">
          {kind === 'custom'
            ? t('minute hour day month weekday, in local time')
            : kind === 'github'
              ? t('{schedule}. Checked every 2 minutes (5 without GitHub sign-in); the mate gets what happened after the prompt.', { schedule: describe(schedule) })
              : describe(schedule)}
        </small>
      </label>
      <label>
        <span>{t('Prompt')}</span>
        <textarea
          rows={4}
          value={prompt}
          maxLength={PROMPT_MAX}
          // "Schedule…" fills in the mate, so the prompt is what's left.
          autoFocus={!routine && !!initialMate}
          onChange={(e) => setPrompt(e.target.value)}
          placeholder={t("Summarise my inbox and today's calendar. Lead with anything that needs me.")}
          required
        />
      </label>
      {/* An open mate keeps its own profile; the picker is for one the routine starts. */}
      {!open && (
        <label>
          <span>{t('Profile')}</span>
          <select value={profile} onChange={(e) => setProfile(e.target.value)}>
            {[...new Set([...(profiles.length ? profiles : ['default']), profile])].map((p) => (
              <option key={p}>{p}</option>
            ))}
          </select>
          <small className="dim">{t('Used when the routine has to start the mate.')}</small>
        </label>
      )}
      {error && <div className="manage-error">{error}</div>}
      <footer>
        {routine &&
          (confirmDelete ? (
            <button type="button" className="btn danger" onClick={() => bridge.api('DELETE', `/v1/routines/${routine.id}`).then(onDone, (e) => setError(String(e.message ?? e)))}>
              {t("Delete @{mate}'s routine", { mate: routine.mate })}
            </button>
          ) : (
            <button type="button" className="btn" onClick={() => setConfirmDelete(true)}>
              {t('Delete…')}
            </button>
          ))}
        <span style={{ flex: 1 }} />
        <button type="button" className="btn" onClick={onDone}>
          {t('Cancel')}
        </button>
        <button type="submit" className="btn primary">
          {routine ? t('Save') : t('Add routine')}
        </button>
      </footer>
    </form>
  )
}
