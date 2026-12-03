// Routines and profiles: one glass panel opened from the menu bar
// ("Routines…", "Profiles…"). Routines are prompts on a schedule for a
// named mate; profiles are the folders mates run in (docs/SPEC.md).

import { useEffect, useMemo, useState } from 'react'
import type { Bridge, ManageTab } from '../lib/bridge.ts'
import {
  clock,
  DAYS,
  describe,
  fromCron,
  GH_EVENTS,
  isGithub,
  outcome,
  toCron,
  until,
  type Preset,
} from '../lib/schedule.ts'
import type { ProfileMode, ProfileView, RoutineView } from '../lib/types.ts'
import { AppsTab } from './Apps.tsx'
import { About } from './About.tsx'
import { VoiceSettings } from './VoiceSettings.tsx'
import { RouterSettings } from './RouterSettings.tsx'
import { LookAndFeel } from './LookAndFeel.tsx'
import { WorkspaceSettings } from './WorkspaceSettings.tsx'
import { SkillsTab } from './Skills.tsx'
import { PhoneTab } from './Phone.tsx'
import { matches } from '../lib/keys.ts'
import { ArtifactsTab } from './Artifacts.tsx'
import ProximitySidebar from '../components/rare/proximity-sidebar.tsx'
import { t, tn, tx } from '../lib/i18n/index.ts'

export type { ManageTab }

const TABS: { tab: ManageTab; label: string }[] = [
  { tab: 'workspaces', label: t('Workspaces') },
  { tab: 'apps', label: t('Apps') },
  { tab: 'skills', label: t('Skills') },
  { tab: 'routines', label: t('Routines') },
  { tab: 'artifacts', label: t('Artifacts') },
  { tab: 'profiles', label: t('Profiles') },
  { tab: 'look', label: t('Look & feel') },
  { tab: 'voice', label: t('Voice & alerts') },
  { tab: 'router', label: t('Router') },
  { tab: 'phone', label: t('Phone') },
  { tab: 'about', label: t('About') },
]

function useList<T extends { id?: string; name?: string }>(bridge: Bridge, path: string, deps: unknown[] = []) {
  const [items, setItems] = useState<T[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const reload = () =>
    bridge
      .api<T[]>('GET', path)
      .then((x) => {
        setItems(x)
        setError(null)
      })
      .catch((e) => setError(String((e as Error).message ?? e)))
  useEffect(() => {
    void reload()
  }, [bridge, path, ...deps])
  return { items, setItems, error, reload }
}

export function Manage({
  bridge,
  tab,
  setTab,
  workspace = 1,
  setWorkspace = () => {},
}: {
  bridge: Bridge
  tab: ManageTab
  setTab(t: ManageTab): void
  /** The workspace the Workspaces tab shows. */
  workspace?: number
  setWorkspace?(n: number): void
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (matches(e, 'manage-close') && !(e.target as HTMLElement).closest('input, textarea, select')) bridge.hideManage()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [bridge])
  const [profilesVersion, setProfilesVersion] = useState(0)
  const profiles = useList<ProfileView>(bridge, '/v1/profiles', [profilesVersion])

  return (
    <div className="manage glass" role="dialog" aria-label={t('Settings')}>
      <header>
        <span className="manage-title">{TABS.find((t) => t.tab === tab)?.label}</span>
        <button className="icon" aria-label={t('Close')} title={t('Close (Esc)')} onClick={() => bridge.hideManage()}>
          ×
        </button>
      </header>
      <div className="manage-main">
        {/* Rare UI's proximity sidebar: dashes grow as the pointer nears them. */}
        <ProximitySidebar
          className="manage-nav"
          labels
          sections={TABS.map(({ tab: t, label }) => ({ id: t, label, kind: 'section' as const }))}
          activeId={tab}
          onSelect={(id) => setTab(id as ManageTab)}
        />
        {tab === 'workspaces' ? (
          <WorkspaceSettings bridge={bridge} workspace={workspace} setWorkspace={setWorkspace} />
        ) : tab === 'skills' ? (
          <SkillsTab bridge={bridge} />
        ) : tab === 'routines' ? (
          <Routines bridge={bridge} profiles={profiles.items ?? []} onChange={() => setProfilesVersion((v) => v + 1)} />
        ) : tab === 'artifacts' ? (
          <ArtifactsTab bridge={bridge} />
        ) : tab === 'profiles' ? (
          <Profiles bridge={bridge} list={profiles} />
        ) : tab === 'apps' ? (
          <AppsTab bridge={bridge} />
        ) : tab === 'look' ? (
          <LookAndFeel bridge={bridge} />
        ) : tab === 'voice' ? (
          <VoiceSettings bridge={bridge} />
        ) : tab === 'router' ? (
          <RouterSettings bridge={bridge} />
        ) : tab === 'phone' ? (
          <PhoneTab bridge={bridge} />
        ) : (
          <About bridge={bridge} />
        )}
      </div>
    </div>
  )
}

// ---- routines -----------------------------------------------------------

function Routines({ bridge, profiles, onChange }: { bridge: Bridge; profiles: ProfileView[]; onChange(): void }) {
  const { items, setItems, error } = useList<RoutineView>(bridge, '/v1/routines')
  const [editing, setEditing] = useState<RoutineView | 'new' | null>(null)
  const [now, setNow] = useState(Date.now())
  const [rowError, setRowError] = useState<string | null>(null)

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(t)
  }, [])
  useEffect(
    () =>
      bridge.onEvent((ev) => {
        if (ev.type === 'routine') {
          setItems((xs) => {
            const list = xs ?? []
            return list.some((r) => r.id === ev.routine.id)
              ? list.map((r) => (r.id === ev.routine.id ? ev.routine : r))
              : [...list, ev.routine]
          })
        } else if (ev.type === 'routine_deleted') {
          setItems((xs) => (xs ?? []).filter((r) => r.id !== ev.id))
        }
      }),
    [bridge],
  )

  const act = async (fn: () => Promise<unknown>) => {
    setRowError(null)
    try {
      await fn()
      onChange()
    } catch (e) {
      setRowError(String((e as Error).message ?? e))
    }
  }

  if (editing) {
    return (
      <RoutineForm
        bridge={bridge}
        profiles={profiles}
        routine={editing === 'new' ? null : editing}
        onDone={() => {
          setEditing(null)
          onChange()
        }}
      />
    )
  }

  return (
    <div className="manage-body">
      {error && <div className="manage-error">{error}</div>}
      {rowError && <div className="manage-error">{rowError}</div>}
      {items && items.length === 0 && (
        <div className="empty">
          <p>{t('No routines yet.')}</p>
          <p className="dim">
            {t(
              'A routine sends a prompt to a named mate on a schedule, like a morning brief on weekdays at 08:00. It runs while the app is closed, as long as your Mac is awake.',
            )}
          </p>
        </div>
      )}
      <ul className="routines">
        {(items ?? []).map((r) => {
          const o = outcome(r.last_result)
          return (
            <li key={r.id} className={r.enabled ? '' : 'paused'}>
              <button className="main" onClick={() => setEditing(r)} title={t('Edit')}>
                <div className="line1">
                  <span className="who">@{r.mate}</span>
                  <span className="when">{describe(r.schedule)}</span>
                  {r.profile !== 'default' && <span className="chip">{r.profile}</span>}
                </div>
                <div className="prompt">{r.prompt}</div>
                <div className="line3 dim">
                  {!r.enabled
                    ? t('paused')
                    : isGithub(r.schedule)
                      ? t('on GitHub events')
                      : t('next {when}', { when: until(r.next_run_at, now) })}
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
                    onChange={(e) =>
                      act(() => bridge.api('PATCH', `/v1/routines/${r.id}`, { enabled: e.target.checked }))
                    }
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
      <footer>
        <button className="btn primary" onClick={() => setEditing('new')}>
          {t('New routine')}
        </button>
      </footer>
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

function RoutineForm({
  bridge,
  profiles,
  routine,
  onDone,
}: {
  bridge: Bridge
  profiles: ProfileView[]
  routine: RoutineView | null
  onDone(): void
}) {
  const initial = useMemo<Preset>(
    () => (routine ? fromCron(routine.schedule) : { kind: 'weekdays', hour: 8, minute: 0 }),
    [routine],
  )
  const [kind, setKind] = useState<Preset['kind']>(initial.kind)
  const [time, setTime] = useState(
    'hour' in initial ? clock(initial.hour, initial.minute) : 'minute' in initial ? clock(8, initial.minute) : '08:00',
  )
  const [day, setDay] = useState(initial.kind === 'weekly' ? initial.day : 1)
  const [cron, setCron] = useState(routine && initial.kind === 'custom' ? routine.schedule : '0 8 * * 1-5')
  const [repo, setRepo] = useState(initial.kind === 'github' ? initial.repo : '')
  const [events, setEvents] = useState<string[]>(initial.kind === 'github' ? initial.events : ['pr_merged'])
  const [mate, setMate] = useState(routine?.mate ?? '')
  const [profile, setProfile] = useState(routine?.profile ?? 'default')
  const [prompt, setPrompt] = useState(routine?.prompt ?? '')
  const [error, setError] = useState<string | null>(null)
  const [confirmDelete, setConfirmDelete] = useState(false)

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
    const body = { mate: mate.trim(), profile, schedule, prompt: prompt.trim() }
    try {
      if (routine) await bridge.api('PATCH', `/v1/routines/${routine.id}`, body)
      else await bridge.api('POST', '/v1/routines', body)
      onDone()
    } catch (e) {
      setError(String((e as Error).message ?? e))
    }
  }

  return (
    <form
      className="manage-body routine-form"
      onSubmit={(e) => {
        e.preventDefault()
        void save()
      }}
    >
      <label>
        <span>{t('Mate')}</span>
        <div className="at">
          <span className="dim">@</span>
          <input
            value={mate}
            onChange={(e) => setMate(e.target.value.toLowerCase())}
            placeholder="morning-brief"
            maxLength={16}
            autoFocus={!routine}
            required
          />
        </div>
        <small className="dim">{t("Runs in the mate with this name, and starts it if it isn't open.")}</small>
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
          {kind === 'custom' && (
            <input className="mono" value={cron} onChange={(e) => setCron(e.target.value)} aria-label="Cron" required />
          )}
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
                      e.target.checked
                        ? GH_EVENTS.map((x) => x.key).filter((k) => k === g.key || list.includes(k))
                        : list.filter((k) => k !== g.key),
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
              ? t(
                  '{schedule}. Checked every 2 minutes (5 without GitHub sign-in); the mate gets what happened after the prompt.',
                  { schedule: describe(schedule) },
                )
              : describe(schedule)}
        </small>
      </label>
      <label>
        <span>{t('Prompt')}</span>
        <textarea
          rows={4}
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          placeholder={t("Summarise my inbox and today's calendar. Lead with anything that needs me.")}
          required
        />
      </label>
      <label>
        <span>{t('Profile')}</span>
        <select value={profile} onChange={(e) => setProfile(e.target.value)}>
          {(profiles.length ? profiles.map((p) => p.name) : ['default']).map((p) => (
            <option key={p}>{p}</option>
          ))}
        </select>
      </label>
      {error && <div className="manage-error">{error}</div>}
      <footer>
        {routine &&
          (confirmDelete ? (
            <button
              type="button"
              className="btn danger"
              onClick={() => bridge.api('DELETE', `/v1/routines/${routine.id}`).then(onDone, (e) => setError(String(e.message ?? e)))}
            >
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

// ---- profiles -----------------------------------------------------------

const MODES: { mode: ProfileMode; label: string; title: string }[] = [
  { mode: 'subscription', label: t('Plan'), title: t('Runs Claude Code on your Pro or Max plan') },
  { mode: 'api_key', label: t('API key'), title: t('Runs the Agent SDK on a Console API key: instant, billed per token') },
]

function Profiles({ bridge, list }: { bridge: Bridge; list: ReturnType<typeof useList<ProfileView>> }) {
  const [name, setName] = useState('')
  const [from, setFrom] = useState('default')
  const [error, setError] = useState<string | null>(null)
  const [confirm, setConfirm] = useState<string | null>(null)

  const act = async (fn: () => Promise<unknown>) => {
    setError(null)
    try {
      await fn()
      await list.reload()
    } catch (e) {
      setError(String((e as Error).message ?? e))
    }
  }

  return (
    <div className="manage-body">
      <p className="dim intro">
        {t(
          'A profile is a folder with a persona, memory, skills and connectors. Mates in the same profile share its memory.',
        )}
      </p>
      {list.error && <div className="manage-error">{list.error}</div>}
      <ul className="profiles">
        {(list.items ?? []).map((p) => {
          const busy = p.open + p.routines > 0
          return (
            <li key={p.name}>
              <div className="main">
                <div className="line1">
                  <span className="who">{p.name}</span>
                  <span className="dim">
                    {t('{n} open', { n: p.open })} · {tn(p.routines, '{n} routine', '{n} routines')}
                  </span>
                </div>
                <div className="mono dim path">{p.path}</div>
                {p.mode === 'api_key' && !p.key_set && (
                  <div className="key-hint">
                    {tx('Add {key} to {file} and make it private ({chmod}). ttyl never reads or stores it.', {
                      key: <span className="mono">ANTHROPIC_API_KEY=…</span>,
                      file: <span className="mono">{p.key_file}</span>,
                      chmod: <span className="mono">chmod 600</span>,
                    })}
                  </div>
                )}
              </div>
              <div className="row-actions">
                <div className="seg" role="radiogroup" aria-label={t('How {name} runs', { name: p.name })}>
                  {MODES.map((m) => (
                    <button
                      key={m.mode}
                      role="radio"
                      aria-checked={p.mode === m.mode}
                      className={p.mode === m.mode ? 'on' : ''}
                      title={m.title}
                      onClick={() =>
                        p.mode !== m.mode && act(() => bridge.api('PATCH', `/v1/profiles/${p.name}`, { mode: m.mode }))
                      }
                    >
                      {m.label}
                    </button>
                  ))}
                </div>
                {p.name !== 'default' &&
                  (confirm === p.name ? (
                    <button className="btn danger" onClick={() => act(() => bridge.api('DELETE', `/v1/profiles/${p.name}`))}>
                      {t('Move to trash')}
                    </button>
                  ) : (
                    <button
                      className="btn"
                      disabled={busy}
                      title={busy ? t('Close its mates and move its routines first') : t('Moves the folder to profiles/.trash')}
                      onClick={() => setConfirm(p.name)}
                    >
                      {t('Remove…')}
                    </button>
                  ))}
              </div>
            </li>
          )
        })}
      </ul>
      {error && <div className="manage-error">{error}</div>}
      <form
        className="new-profile"
        onSubmit={(e) => {
          e.preventDefault()
          void act(() => bridge.api('POST', '/v1/profiles', { name, from })).then(() => setName(''))
        }}
      >
        <input
          value={name}
          onChange={(e) => setName(e.target.value.toLowerCase())}
          placeholder={t('new profile name')}
          aria-label={t('New profile name')}
          maxLength={32}
          required
        />
        <select value={from} onChange={(e) => setFrom(e.target.value)} aria-label={t('Copy from')}>
          {(list.items ?? []).map((p) => (
            <option key={p.name} value={p.name}>
              {t('copy from {name}', { name: p.name })}
            </option>
          ))}
        </select>
        <button className="btn primary" type="submit">
          {t('Create')}
        </button>
      </form>
      <small className="dim">
        {t(
          'Copies the persona, skills, connectors, settings and mode. Memory and keys stay behind. A mode change applies to mates started after it.',
        )}
      </small>
    </div>
  )
}
