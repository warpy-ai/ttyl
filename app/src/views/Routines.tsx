// Routines (docs/ROUTINES.md): prompts a named mate gets on a schedule or
// on GitHub events, each in one workspace. Settings → Routines lists every
// workspace's (`RoutinesOverview`), and a row opens its form under it.
// "New routine…" in a mate's or a workspace's menu opens the same form as a
// card on that workspace's settings page, with what ttyl already knows set
// (`RoutineForm` with `from`).

import { Fragment, useEffect, useMemo, useState, type CSSProperties, type ReactNode } from 'react'
import type { Bridge } from '../lib/bridge.ts'
import { Glyph, tintVar } from '../lib/glyphs.tsx'
import { clock, DAYS, describe, fromCron, GH_EVENTS, isGithub, outcome, toCron, until, type Preset } from '../lib/schedule.ts'
import { useCrewBoard } from '../lib/crew.ts'
import { useCrewMap } from '../lib/crewMap.ts'
import { byWorkspace, openMate, targetKey, useRoutines } from '../lib/routines.ts'
import type { MateView, ProfileView, RoutineView, WorkspaceView } from '../lib/types.ts'
import { t, tn } from '../lib/i18n/index.ts'
import { Card, Field, Menu, Page, Section, Seg, Switch } from '../components/SettingsKit.tsx'
import { RouterMark } from '../components/TalkIcon.tsx'

/** The longest prompt ttyld keeps (docs/ROUTINES.md). */
const PROMPT_MAX = 4000

/** The time on screen, a tick every 30 s, for "next in 5 min". */
function useNow(): number {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(id)
  }, [])
  return now
}

const errorText = (e: unknown) => String((e as Error).message ?? e)
const nameOf = (workspaces: readonly WorkspaceView[], n: number) => workspaces.find((w) => w.n === n)?.name ?? t('Workspace {n}', { n })
/** The open mates a routine in `workspace` can run in, by number. */
const matesIn = (mates: readonly MateView[], workspace: number) =>
  mates.filter((m) => !m.parent && m.name && (m.workspace ?? 1) === workspace).sort((a, b) => a.number - b.number)
const lowerFirst = (s: string) => s.charAt(0).toLowerCase() + s.slice(1)

const lock = (
  <svg aria-hidden width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="set-lock">
    <rect x="5" y="11" width="14" height="9" rx="2" />
    <path d="M8 11V8a4 4 0 0 1 8 0v3" />
  </svg>
)
const chevron = (
  <svg aria-hidden width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <path d="M6 9l6 6 6-6" />
  </svg>
)

const stageSquare = (
  <svg aria-hidden width="12" height="12" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.5" className="set-rt-sq">
    <rect x="2" y="2" width="10" height="10" rx="2.5" />
  </svg>
)

/** A mate's tile; a mate that isn't open has no slot, so its tile is a plain clock. */
function MateTile({ slot, size }: { slot?: number; size: number }) {
  return (
    <span className="mate-tile" style={{ '--t': slot === undefined ? 'var(--text-dim)' : tintVar(slot), '--size': `${size}px` } as CSSProperties} aria-hidden>
      {slot === undefined ? (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <circle cx="12" cy="12" r="8" />
          <path d="M12 8v4l2.5 1.5" />
        </svg>
      ) : (
        <Glyph slot={slot} />
      )}
    </span>
  )
}

/** A routine row's leading tile: a stage gets its own square tile, the router gets RouterMark, a mate gets its MateTile. */
function TargetTile({ r, mates }: { r: RoutineView; mates: MateView[] }) {
  if (r.target === 'router') return <RouterMark size={24} />
  if (r.target === 'stage') {
    return (
      <span className="mate-tile set-rt-stage-tile" style={{ '--size': '24px' } as CSSProperties} aria-hidden>
        {stageSquare}
      </span>
    )
  }
  return <MateTile slot={openMate(mates, r.mate, r.workspace)?.slot} size={24} />
}

/** "Three kinds of target" explainer card (C12). */
function ThreeKindsCard() {
  return (
    <Card className="set-rt-kinds">
      <div className="set-rt-kinds-inner">
        <b>{t('Three kinds of target')}</b>
        <ul className="set-rt-kinds-list">
          <li>
            <span className="set-rt-kind-chip">
              {stageSquare}
              <span>{t('stage')}</span>
            </span>
            <span className="dim">{t("The run joins that stage's queue, and any free mate with the role takes it. Best for work any eng can do.")}</span>
          </li>
          <li>
            <span className="set-rt-kind-chip">
              <MateTile slot={3} size={14} />
              <span>{t('mate')}</span>
            </span>
            <span className="dim">{t("One named mate, as today. Use it when that mate's memory matters.")}</span>
          </li>
          <li>
            <span className="set-rt-kind-chip">
              <RouterMark size={14} />
              <span>{t('router')}</span>
            </span>
            <span className="dim">{t('The router reads the prompt and puts the run in the first stage that fits.')}</span>
          </li>
        </ul>
      </div>
    </Card>
  )
}

/** What a form under the overview is for: a routine, or a new one in a workspace (null: the header's, any workspace). */
type Opened = { kind: 'edit'; id: string } | { kind: 'new'; workspace: number | null }

/** Settings → Routines: every workspace's routines, a card each. */
export function RoutinesOverview({ bridge, mates, workspace, onChange }: { bridge: Bridge; mates: MateView[]; workspace: number; onChange(): void }) {
  const items = useRoutines(bridge) ?? []
  const now = useNow()
  const [workspaces, setWorkspaces] = useState<WorkspaceView[]>([])
  const [opened, setOpened] = useState<Opened | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    bridge.api<WorkspaceView[]>('GET', '/v1/workspaces').then(setWorkspaces, () => {})
  }, [bridge])

  // Workspace 1 always stays (ttyld), so it is listed even before it has settings.
  const ns = [...new Set([1, ...workspaces.map((w) => w.n)])]
  const groups = new Map(byWorkspace(items))
  const orphans = items.filter((r) => !ns.includes(r.workspace))
  const done = () => {
    setOpened(null)
    onChange()
  }
  const toggle = (r: RoutineView, enabled: boolean) => {
    setError(null)
    bridge.api('PATCH', `/v1/routines/${r.id}`, { enabled }).then(onChange, (e) => setError(errorText(e)))
  }
  const isOpen = (r: RoutineView) => opened?.kind === 'edit' && opened.id === r.id
  const form = (r: RoutineView | null, ws: number, from?: { mate?: string }) => (
    <RoutineForm bridge={bridge} mates={mates} workspaces={workspaces} workspace={ws} routine={r} from={from} onDone={done} />
  )
  const row = (r: RoutineView) => (
    <RoutineRow key={r.id} r={r} mates={mates} now={now} open={isOpen(r)} onOpen={() => setOpened(isOpen(r) ? null : { kind: 'edit', id: r.id })} onToggle={(on) => toggle(r, on)} />
  )
  const lost = orphans[0]

  return (
    <Page
      title={t('Routines')}
      actions={
        <button type="button" className="btn pri" onClick={() => setOpened({ kind: 'new', workspace: null })}>
          {t('New routine')}
        </button>
      }
    >
      <p className="set-intro">
        {t("Every routine belongs to one workspace and runs in one mate in that workspace. You can also start one from a mate's menu or a workspace's menu.")}
      </p>
      {error && <p className="set-error">{error}</p>}
      {opened?.kind === 'new' && opened.workspace === null && (
        <RoutineForm card bridge={bridge} mates={mates} workspaces={workspaces} workspace={workspace} routine={null} onDone={done} />
      )}
      {lost && (
        <div className="set-card set-rt-lost">
          <div className="set-row">
            <span className="set-l">
              <b>{tn(orphans.length, '{n} routine has no workspace', '{n} routines have no workspace')}</b>
              <span className="dim">
                {t('“{prompt}”, {when}, in a mate named {mate}.', { prompt: lost.prompt.split('\n')[0]!.replace(/[.\s]+$/, ''), when: lowerFirst(describe(lost.schedule)), mate: lost.mate })}{' '}
                {lost.enabled
                  ? t('Its workspace, {n}, is gone: pick the workspace it belongs to.', { n: lost.workspace })
                  : t('It is paused until you pick the workspace it belongs to.')}
              </span>
            </span>
            <button type="button" className="btn set-rt-pick" onClick={() => setOpened({ kind: 'edit', id: lost.id })}>
              {t('Pick a workspace')}
            </button>
          </div>
          {isOpen(lost) && form(lost, lost.workspace)}
        </div>
      )}
      <Section title={t('By workspace')}>
        {ns.map((n) => {
          const rs = groups.get(n) ?? []
          return (
            <Card key={n} className="set-rt-group">
              <div className="set-row set-rt-head">
                <span className="set-l">
                  <button type="button" className="set-rt-ws" title={t('Workspace settings')} onClick={() => void bridge.showManage('workspaces', n)}>
                    {nameOf(workspaces, n)}
                  </button>
                </span>
                <span className="dim">{rs.length ? tn(rs.length, '{n} routine', '{n} routines') : t('No routines')}</span>
                <button type="button" className="btn set-rt-add" onClick={() => setOpened({ kind: 'new', workspace: n })}>
                  {t('New routine')}
                </button>
              </div>
              {opened?.kind === 'new' && opened.workspace === n && form(null, n, {})}
              {rs.map((r) => (
                <Fragment key={r.id}>
                  {row(r)}
                  {isOpen(r) && form(r, n)}
                </Fragment>
              ))}
            </Card>
          )
        })}
      </Section>
      <ThreeKindsCard />
    </Page>
  )
}

/** Settings → Workspaces → Routines: the routines that run in `workspace`, a row each, with the same form under a row and a "New routine" for it. */
export function WorkspaceRoutines({ bridge, mates, workspaces, workspace }: { bridge: Bridge; mates: MateView[]; workspaces: WorkspaceView[]; workspace: number }) {
  const items = useRoutines(bridge) ?? []
  const now = useNow()
  const [opened, setOpened] = useState<Opened | null>(null)
  const [error, setError] = useState<string | null>(null)
  const mine = items.filter((r) => r.workspace === workspace)
  const isOpen = (r: RoutineView) => opened?.kind === 'edit' && opened.id === r.id
  const toggle = (r: RoutineView, enabled: boolean) => {
    setError(null)
    bridge.api('PATCH', `/v1/routines/${r.id}`, { enabled }).catch((e) => setError(errorText(e)))
  }
  const form = (r: RoutineView | null, card = false) => (
    <RoutineForm card={card} bridge={bridge} mates={mates} workspaces={workspaces} workspace={workspace} routine={r} from={r ? undefined : {}} onDone={() => setOpened(null)} />
  )
  return (
    <div className="set-ws-routine-list">
      <div className="set-row">
        <span className="dim">{mine.length ? tn(mine.length, '{n} routine runs in this workspace.', '{n} routines run in this workspace.') : t('No routines run in this workspace yet.')}</span>
        <button type="button" className="btn pri" onClick={() => setOpened({ kind: 'new', workspace })}>
          {t('New routine')}
        </button>
      </div>
      {error && <p className="set-error">{error}</p>}
      {opened?.kind === 'new' && form(null, true)}
      <Card>
        {mine.map((r) => (
          <Fragment key={r.id}>
            <RoutineRow r={r} mates={mates} now={now} open={isOpen(r)} onOpen={() => setOpened(isOpen(r) ? null : { kind: 'edit', id: r.id })} onToggle={(on) => toggle(r, on)} />
            {isOpen(r) && form(r)}
          </Fragment>
        ))}
      </Card>
      <ThreeKindsCard />
    </div>
  )
}

/** A routine's name: its title, else its prompt's first line. */
export const routineTitle = (r: Pick<RoutineView, 'title' | 'prompt'>): string => r.title || r.prompt.split('\n')[0]!

/** What a routine is aimed at, for labels: its mate, its stage or the router. */
const who = (r: RoutineView): string => (r.target === 'router' ? t('Router') : r.target === 'stage' ? (r.stage ?? '') : r.mate)

/** A routine: its mate, its prompt, when it runs next and how the last run went, and its switch. A click opens its form. */
function RoutineRow({
  r,
  mates,
  now,
  open,
  onOpen,
  onToggle,
}: {
  r: RoutineView
  mates: MateView[]
  now: number
  open: boolean
  onOpen(): void
  onToggle(on: boolean): void
}) {
  const o = outcome(r.last_result)
  const failed = !!r.last_result?.startsWith('failed')
  const last = o.tone === 'warn' && !failed ? t('skipped: {why}', { why: o.text }) : o.text
  const mateSlot = openMate(mates, r.mate, r.workspace)?.slot
  const targetLabel = r.target === 'router' ? t('router') : r.target === 'stage' ? (r.stage ?? '') : r.mate
  return (
    <div className={`set-row set-rt${open ? ' open' : ''}`} onClick={(e) => !(e.target as HTMLElement).closest('button') && onOpen()}>
      <TargetTile r={r} mates={mates} />
      <span className="set-l">
        <button type="button" className="set-rt-title" aria-expanded={open} onClick={onOpen}>
          {routineTitle(r)}
        </button>
        <span className="dim">{describe(r.schedule)}</span>
      </span>
      <span className="set-rt-target-chip" title={t('Where each run goes')} data-target={targetKey(r)}>
        <span className="dim" aria-hidden>→</span>
        {r.target === 'router' ? <RouterMark size={14} /> : r.target === 'stage' ? stageSquare : <MateTile slot={mateSlot} size={14} />}
        <span>{targetLabel}</span>
      </span>
      <span className="dim set-rt-when">
        <span>{!r.enabled ? t('Paused') : isGithub(r.schedule) ? t('Runs on GitHub events') : t('Next: {when}', { when: until(r.next_run_at, now) })}</span>
        <span className={o.tone === 'warn' && !failed ? 'outcome warn' : ''} title={r.last_result ?? undefined}>
          {t('Last: {what}', { what: last })}
        </span>
      </span>
      {failed && <span className="set-rt-failed">{t('Failed')}</span>}
      <Switch on={r.enabled} onChange={onToggle} label={r.enabled ? t('Pause @{mate}', { mate: who(r) }) : t('Resume @{mate}', { mate: who(r) })} />
    </div>
  )
}

const PRESETS: { value: Preset['kind']; label: string }[] = [
  { value: 'weekdays', label: t('Weekdays') },
  { value: 'daily', label: t('Every day') },
  { value: 'weekly', label: t('Once a week') },
  { value: 'hourly', label: t('Every hour') },
  { value: 'github', label: t('On GitHub events') },
  { value: 'custom', label: t('Custom (cron)') },
]

/**
 * A new routine, or `routine` to edit, in `workspace`. Started `from` a
 * mate's menu (`from.mate`) or a workspace's (`from` without one), the
 * workspace is set, and from a mate the mate too; otherwise both are picked
 * here. The mate field lists the workspace's open mates; for an open one the
 * profile is that mate's, so the picker hides. `card` is the titled card
 * "New routine…" opens; without it the form sits under a row.
 */
export function RoutineForm({
  bridge,
  mates,
  workspaces,
  workspace: initialWorkspace,
  routine,
  from,
  card = false,
  onDone,
}: {
  bridge: Bridge
  mates: MateView[]
  workspaces: WorkspaceView[]
  workspace: number
  routine: RoutineView | null
  from?: { mate?: string }
  card?: boolean
  onDone(): void
}) {
  const initial = useMemo<Preset>(() => (routine ? fromCron(routine.schedule) : { kind: 'weekdays', hour: 9, minute: 0 }), [routine])
  const [kind, setKind] = useState<Preset['kind']>(initial.kind)
  const [time, setTime] = useState('hour' in initial ? clock(initial.hour, initial.minute) : 'minute' in initial ? clock(9, initial.minute) : '09:00')
  const [day, setDay] = useState(initial.kind === 'weekly' ? initial.day : 1)
  const [cron, setCron] = useState(routine && initial.kind === 'custom' ? routine.schedule : '0 9 * * 1-5')
  const [repo, setRepo] = useState(initial.kind === 'github' ? initial.repo : '')
  const [events, setEvents] = useState<string[]>(initial.kind === 'github' ? initial.events : ['pr_merged'])
  const [workspace, setWorkspace] = useState(initialWorkspace)
  const [mate, setMate] = useState(routine?.mate ?? from?.mate ?? '')
  const [target, setTarget] = useState<'mate' | 'stage' | 'router'>(routine?.target ?? 'mate')
  const [stage, setStage] = useState(routine?.stage ?? '')
  const crewMap = useCrewMap(bridge, workspace, target === 'stage')
  const { board } = useCrewBoard(bridge, workspace, target === 'stage')
  const stages = useMemo(() => {
    const list = crewMap.file?.stages ?? []
    const byName = new Map(list.map((s) => [s.stage, { stage: s.stage, role: s.role }]))
    for (const bs of board?.stages ?? []) {
      if (!byName.has(bs.stage)) byName.set(bs.stage, { stage: bs.stage, role: bs.role })
    }
    if (stage && !byName.has(stage)) byName.set(stage, { stage, role: '' })
    return [...byName.values()]
  }, [crewMap.file, board, stage])
  const pickedStage = stages.find((s) => s.stage === stage)
  const stageCountsFor = (name: string, role: string) => {
    const bs = board?.stages.find((x) => x.stage === name)
    if (bs) {
      const total = bs.mates.length
      const free = bs.mates.filter((m) => !m.busy).length
      return { total, free }
    }
    const matching = own.filter((m) => (m.role || m.profile || m.name) === role)
    return { total: matching.length, free: matching.filter((m) => m.status !== 'running').length }
  }
  const [profile, setProfile] = useState(routine?.profile ?? 'default')
  const [profiles, setProfiles] = useState<string[]>([])
  const [prompt, setPrompt] = useState(routine?.prompt ?? '')
  const [title, setTitle] = useState(routine?.title ?? '')
  const [error, setError] = useState<string | null>(null)
  const [confirmDelete, setConfirmDelete] = useState(false)
  useEffect(() => {
    bridge.api<ProfileView[]>('GET', '/v1/profiles').then((ps) => setProfiles(ps.map((p) => p.name)), () => {})
  }, [bridge])

  // An open mate with this name here: the routine runs in it, with its profile.
  const open = openMate(mates, mate, workspace)
  const own = matesIn(mates, workspace)
  const wsName = nameOf(workspaces, workspace)
  const mateFixed = !routine && !!from?.mate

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
    if (target === 'stage' && !stage) {
      setError(t('Pick a stage.'))
      return
    }
    const body: Record<string, unknown> = { mate: target === 'mate' ? mate.trim() : '', profile: open?.profile ?? profile, schedule, prompt: prompt.trim(), target }
    if (target === 'stage') body.stage = stage
    if (title.trim() || routine?.title) body.title = title.trim()
    try {
      if (routine) {
        // Moving a routine to another workspace (docs/ROUTINES.md, PatchRoutine.workspace).
        if (workspace !== routine.workspace) body.workspace = workspace
        await bridge.api('PATCH', `/v1/routines/${routine.id}`, body)
      } else await bridge.api('POST', '/v1/routines', { ...body, workspace })
      onDone()
    } catch (e) {
      setError(errorText(e))
    }
  }
  const act = (fn: () => Promise<unknown>) => fn().then(onDone, (e) => setError(errorText(e)))

  const timeField = (
    <span className="set-rt-sub">
      <span className="dim">{t('Time')}</span>
      <input type="time" className="mono" value={time} onChange={(e) => setTime(e.target.value)} aria-label={t('Time')} required />
    </span>
  )
  const when: Record<Preset['kind'], ReactNode> = {
    weekdays: timeField,
    daily: timeField,
    weekly: (
      <span className="set-rt-sub">
        <span className="dim">{t('Day')}</span>
        <Menu value={String(day)} label={t('Day')} options={DAYS.map((d, i) => ({ value: String(i), label: d }))} onChange={(v) => setDay(Number(v))} />
        <span className="dim">{t('Time')}</span>
        <input type="time" className="mono" value={time} onChange={(e) => setTime(e.target.value)} aria-label={t('Time')} required />
      </span>
    ),
    hourly: (
      <span className="set-rt-sub">
        <span className="dim">{t('Minute')}</span>
        <Menu
          value={String(mm || 0)}
          label={t('Minute')}
          options={[0, 15, 30, 45].map((m) => ({ value: String(m), label: t('at :{mm}', { mm: String(m).padStart(2, '0') }) }))}
          onChange={(v) => setTime(clock(9, Number(v)))}
        />
      </span>
    ),
    custom: <input className="mono" value={cron} onChange={(e) => setCron(e.target.value)} aria-label="Cron" required />,
    github: (
      <>
        <input
          className="mono"
          value={repo}
          onChange={(e) => setRepo(e.target.value.trim())}
          placeholder="owner/repo"
          pattern="[A-Za-z0-9_.\-]+/[A-Za-z0-9_.\-]+"
          aria-label={t('Repository')}
          required
        />
        <span className="set-seg set-rt-events" role="group" aria-label={t('On GitHub events')}>
          {GH_EVENTS.map((g) => {
            const on = events.includes(g.key)
            return (
              <button
                key={g.key}
                type="button"
                aria-pressed={on}
                className={on ? 'on' : ''}
                onClick={() => setEvents((list) => (on ? list.filter((k) => k !== g.key) : GH_EVENTS.map((x) => x.key).filter((k) => k === g.key || list.includes(k))))}
              >
                {g.label}
              </button>
            )
          })}
        </span>
      </>
    ),
  }

  return (
    <form
      className={card ? 'set-card set-rt-new' : 'set-rt-form'}
      onSubmit={(e) => {
        e.preventDefault()
        void save()
      }}
    >
      {card && <b className="set-rt-new-title">{t('New routine')}</b>}
      <Field label={t('Workspace')} hint={from ? undefined : t('Required. The routine belongs to this workspace.')}>
        {from ? (
          <span className="set-fld" aria-label={t('Workspace')}>
            {wsName}
            {lock}
          </span>
        ) : (
          <Menu
            value={String(workspace)}
            label={t('Workspace')}
            options={[...new Set([...workspaces.map((w) => w.n), workspace])].map((n) => ({ value: String(n), label: nameOf(workspaces, n) }))}
            onChange={(v) => setWorkspace(Number(v))}
          />
        )}
      </Field>
      <Field label={t('Send to')}>
        <Seg<'mate' | 'stage' | 'router'>
          value={target}
          label={t('Send to')}
          options={[
            { value: 'mate', label: t('A mate') },
            { value: 'stage', label: t('A stage') },
            { value: 'router', label: t('The router') },
          ]}
          onChange={setTarget}
        />
        {target === 'stage' && (
          <ul role="listbox" className="set-rt-stages" aria-label={t('Stage')}>
            {stages.length === 0 ? (
              <li className="dim set-rt-stage-empty">{t('No stages in this workspace yet.')}</li>
            ) : (
              stages.map((s) => {
                const { total, free } = stageCountsFor(s.stage, s.role)
                const selected = stage === s.stage
                const countText =
                  total === 0
                    ? t('0 mates')
                    : total > 1
                      ? t('{mates} · {free} free', { mates: tn(total, '{n} mate', '{n} mates'), free })
                      : tn(total, '{n} mate', '{n} mates')
                return (
                  <li key={s.stage} role="option" aria-selected={selected} className={`set-rt-stage-opt${selected ? ' on' : ''}`} onClick={() => setStage(s.stage)}>
                    {stageSquare}
                    <b>{s.stage}</b>
                    {s.role && <span className="dim">{s.role}</span>}
                    <span className="set-rt-stage-count dim">{countText}</span>
                  </li>
                )
              })
            )}
          </ul>
        )}
      </Field>
      {target === 'mate' && (
      <Field
        label={t('Mate')}
        hint={
          own.length === 0
            ? !mateFixed && t('No mates in {workspace} yet. Name one, and ttyl starts it when the routine runs.', { workspace: wsName })
            : !from && t('Only mates in {workspace}: {names}.', { workspace: wsName, names: own.map((m) => m.name).join(', ') })
        }
      >
        <MateField value={mate} onChange={setMate} own={own} slot={open?.slot} workspace={wsName} locked={mateFixed} autoFocus={!routine && !mateFixed} />
      </Field>
      )}
      <Field
        label={t('When')}
        hint={
          kind === 'custom'
            ? t('minute hour day month weekday, in local time')
            : kind === 'github'
              ? t('{schedule}. Checked every 2 minutes (5 without GitHub sign-in); the mate gets what happened after the prompt.', { schedule: describe(schedule) })
              : undefined
        }
      >
        <Seg value={kind} label={t('When')} options={PRESETS} onChange={(k) => setKind(k)} />
        {when[kind]}
      </Field>
      <Field label={t('Title')} hint={t('Optional. The list shows the prompt’s first line without one.')}>
        <input
          className="set-fld"
          value={title}
          maxLength={80}
          aria-label={t('Title')}
          onChange={(e) => setTitle(e.target.value)}
          placeholder={prompt.split('\n')[0] || t('Morning brief')}
        />
      </Field>
      <Field label={t('Prompt')}>
        <textarea
          rows={3}
          value={prompt}
          maxLength={PROMPT_MAX}
          aria-label={t('Prompt')}
          // "New routine…" from a mate fills the rest in, so the prompt is what's left.
          autoFocus={mateFixed}
          onChange={(e) => setPrompt(e.target.value)}
          placeholder={t('What should it do each time?')}
          required
        />
      </Field>
      {/* An open mate keeps its own profile; the picker is for one the routine starts. */}
      {target === 'mate' && !open && mate.trim() && (
        <Field label={t('Profile')} hint={t('The mate starts in this profile when it is not open.')}>
          <Menu
            value={profile}
            label={t('Profile')}
            options={[...new Set([...(profiles.length ? profiles : ['default']), profile])].map((p) => ({ value: p, label: p }))}
            onChange={setProfile}
          />
        </Field>
      )}
      {target === 'stage' && stage ? (
        <p className="dim set-rt-summary">
          {pickedStage?.role
            ? t('Each run goes into the {stage} queue. The first free mate with the {role} role takes it, and the run follows the map from there.', {
                stage,
                role: pickedStage.role,
              })
            : t('Each run goes into the {stage} queue. The first free mate takes it, and the run follows the map from there.', { stage })}
        </p>
      ) : target === 'router' ? (
        <p className="dim set-rt-summary">{t('The router reads the prompt and puts the run in the first stage that fits.')}</p>
      ) : (
        from &&
        !routine && (
          <p className="dim">
            {from.mate
              ? t('Workspace and mate are already set, because you started from {mate} in {workspace}.', { mate: from.mate, workspace: wsName })
              : own.length
                ? tn(own.length, 'The workspace is set. The list only has the {n} mate in {workspace}.', 'The workspace is set. The list only has the {n} mates in {workspace}.', { workspace: wsName })
                : t('The workspace is set.')}
          </p>
        )
      )}
      {error && <p className="set-error">{error}</p>}
      <div className="set-actions">
        {routine && (
          <span className="set-rt-left">
            {confirmDelete ? (
              <button type="button" className="btn danger" onClick={() => act(() => bridge.api('DELETE', `/v1/routines/${routine.id}`))}>
                {t("Delete @{mate}'s routine", { mate: who(routine) })}
              </button>
            ) : (
              <button type="button" className="btn danger-text" onClick={() => setConfirmDelete(true)}>
                {t('Delete…')}
              </button>
            )}
            <button type="button" className="btn" onClick={() => act(() => bridge.api('POST', `/v1/routines/${routine.id}/run`))}>
              {t('Run now')}
            </button>
          </span>
        )}
        <button type="button" className="btn" onClick={onDone}>
          {t('Cancel')}
        </button>
        <button type="submit" className="btn pri">
          {routine ? t('Save') : t('Add routine')}
        </button>
      </div>
    </form>
  )
}

/**
 * The mate a routine runs in: a field with its tile, and under it the
 * workspace's open mates to pick from. A name no open mate has is kept too:
 * ttyld starts that mate when the routine runs.
 */
function MateField({
  value,
  onChange,
  own,
  slot,
  workspace,
  locked,
  autoFocus,
}: {
  value: string
  onChange(name: string): void
  own: MateView[]
  /** The tile of the open mate `value` names, if any. */
  slot?: number
  workspace: string
  locked: boolean
  autoFocus: boolean
}) {
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)
  const typed = value.trim()
  const shown = !typed || own.some((m) => m.name === typed) ? own : own.filter((m) => m.name!.startsWith(typed))
  const listed = open && !locked && shown.length > 0
  const pick = (name: string) => {
    onChange(name)
    setOpen(false)
  }
  return (
    <div className="set-mate" onBlur={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && setOpen(false)}>
      <span className="set-fld">
        {(typed || locked) && <MateTile slot={slot} size={18} />}
        <input
          value={value}
          aria-label={t('Mate')}
          placeholder={t('Pick a mate in {workspace}', { workspace })}
          readOnly={locked}
          required
          maxLength={16}
          autoFocus={autoFocus}
          spellCheck={false}
          role={locked ? undefined : 'combobox'}
          aria-expanded={locked ? undefined : listed}
          onFocus={() => !locked && setOpen(true)}
          onClick={() => !locked && setOpen(true)}
          onChange={(e) => {
            onChange(e.target.value.toLowerCase())
            setOpen(true)
            setActive(0)
          }}
          onKeyDown={(e) => {
            if (locked) return
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault()
              setOpen(true)
              const d = e.key === 'ArrowDown' ? 1 : -1
              setActive((a) => (a + d + shown.length) % Math.max(shown.length, 1))
            } else if (e.key === 'Enter' && listed && shown[active]) {
              e.preventDefault()
              pick(shown[active]!.name!)
            } else if (e.key === 'Escape' && listed) {
              e.preventDefault()
              e.stopPropagation()
              setOpen(false)
            }
          }}
        />
        {locked ? (
          lock
        ) : (
          <button type="button" tabIndex={-1} className="set-mate-open" aria-label={t('Pick a mate in {workspace}', { workspace })} onMouseDown={(e) => e.preventDefault()} onClick={() => setOpen((o) => !o)}>
            {chevron}
          </button>
        )}
      </span>
      {listed && (
        <ul role="listbox" className="set-mate-list" aria-label={t('Mates in {workspace}', { workspace })}>
          {shown.map((m, i) => (
            <li
              key={m.id}
              role="option"
              aria-selected={m.name === typed}
              className={i === active ? 'on' : ''}
              onMouseEnter={() => setActive(i)}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => pick(m.name!)}
            >
              <MateTile slot={m.slot} size={18} />
              {m.name}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
