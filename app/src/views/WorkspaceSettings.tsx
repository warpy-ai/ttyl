// Settings → Workspaces: the workspaces on the left; on the right, the
// picked one's form: where its mates work (directories, worktrees), the
// context every mate in it reads first, extra environment variables and its
// routines (docs/DESIGN.md, "Workspace settings"). Variable values are
// write-only: ttyld keeps them in a private file and only ever reports their
// names. "New routine…" from a mate's or a workspace's menu lands here with
// `schedule`, on the routine form. A saved workspace has four tabs (C8),
// heading the card they switch (R6): General, the form; Crew map, with the
// Crew on switch, the way to the map, how many tasks a mate takes at once,
// the coding team, the project's memory and the cleanup; Routines; and
// Sessions, what other agents ran in the project's folders and bringing it
// in (#1081). The Crew tab's
// "Crew map" link opens the second.

import { useCallback, useEffect, useState } from 'react'
import { FolderOpen } from 'lucide-react'
import type { Bridge, WorkspaceSection } from '../lib/bridge.ts'
import { cleanupLine, keptIn, shortPath } from '../lib/cleanup.ts'
import { label } from '../lib/store.ts'
import { useRoutines } from '../lib/routines.ts'
import type { ChatWith, CleanupView, MateView, MemoryFolder, PutWorkspace, RouterView, WorkspaceUpdate, WorkspaceView } from '../lib/types.ts'
import { ChatWithChoice } from '../components/ChatWith.tsx'
import { rowsToEnv, sameChoices, sourcesOf, type EnvRow, type RepoChoice } from '../lib/workspace-form.ts'
import { resolveRepos } from './NewWorkspace.tsx'
import { WorkspaceTeam } from './Team.tsx'
import { RoutineForm, WorkspaceRoutines } from './Routines.tsx'
import { WorkspaceSessions } from './WorkspaceSessions.tsx'
import { EnvEditor, RepoPicker, useFolderInfo } from './WorkspaceFields.tsx'
import { Card, Field, Page, Row, Seg, Switch } from '../components/SettingsKit.tsx'
import { t, tn, tx } from '../lib/i18n/index.ts'
import { keyLabel } from '../lib/keys.ts'
import { modelLabel } from '../lib/agents.ts'
import { pickModel } from './InlineComposer.tsx'
import { RouterMark } from '../components/TalkIcon.tsx'
import { BoundsSummary } from '../components/CrewBounds.tsx'
import { useCrewBounds } from '../lib/crewBounds.ts'

interface Draft {
  name: string
  /** The first directory: where sessions start. */
  dir: string
  /** The directories after it, and the sources. */
  repos: RepoChoice[]
  worktrees: boolean
  /** Mates and router, or Router only (R6). */
  chatWith: ChatWith
  context: string
  /** New or changed values; null removes. */
  env: Record<string, string | null>
}

const dirsOf = (w: WorkspaceView) => w.dirs ?? [...(w.dir ? [w.dir] : []), ...w.repos]
const errorText = (e: unknown) => String((e as Error).message ?? e)

/** A workspace not created yet: the form starts empty, and saving it creates the number. */
const unsaved = (n: number): WorkspaceView => ({ n, name: null, dir: null, repos: [], context: '', env_keys: [], mates: [] })

const toDraft = (w: WorkspaceView): Draft => ({
  name: w.name ?? '',
  dir: dirsOf(w)[0] ?? '',
  worktrees: !!w.worktrees,
  chatWith: w.chat_with ?? 'mates',
  repos: [
    ...dirsOf(w)
      .slice(1)
      .map((path): RepoChoice => ({ kind: 'local', path })),
    ...(w.sources ?? []).map((src): RepoChoice => ({ kind: 'source', source: src.kind, path: src.path, excluded: src.excluded })),
  ],
  context: w.context,
  env: {},
})

/** Which model the router answers on (R6): Auto's fast model, or the pick, with the way to Settings › Router. */
function RouterRow({ bridge }: { bridge: Bridge }) {
  const [view, setView] = useState<RouterView | null>(null)
  useEffect(() => {
    let live = true
    bridge.api<RouterView>('GET', '/v1/router').then((v) => live && setView(v), () => live && setView(null))
    return () => {
      live = false
    }
  }, [bridge])
  const model = view?.pick ? modelLabel(pickModel(view.pick)) : t('Fast model · Auto')
  return (
    <Field label={t('Captain')}>
      <span className="set-router-row">
        <RouterMark size={16} />
        <span>{model}</span>
        <button type="button" className="set-link" onClick={() => void bridge.showManage('router')}>
          {t('Settings › Captain')}
        </button>
      </span>
    </Field>
  )
}

/**
 * The crew's bounds (docs/CREW-STEERING.md): read-only here, since they live
 * in the Captain chat, where the link goes.
 */
function BoundsRow({ bridge, workspace }: { bridge: Bridge; workspace: number }) {
  const { view } = useCrewBounds(bridge, workspace)
  const open = async () => {
    await bridge.setWorkspace(workspace)
    bridge.showRouter()
    await bridge.hideManage()
  }
  if (!view) return null
  return (
    <Field label={t('Crew bounds')} hint={t('How far the Captain may change the mates on its own. Set them in its chat, in words or on its wheel.')}>
      <BoundsSummary bounds={view.bounds} onOpen={() => void open().catch(() => {})} />
    </Field>
  )
}

export function WorkspaceSettings({
  bridge,
  workspace,
  setWorkspace,
  schedule,
  section,
}: {
  bridge: Bridge
  workspace: number
  setWorkspace(n: number): void
  /** "New routine…" from a mate's or the workspace's menu: the routine form, for `mate` if set. */
  schedule?: { mate?: string; at: number } | null
  /** The tab to open, asked at `at`: the Crew tab's "Crew map" link. */
  section?: { name: WorkspaceSection; at: number } | null
}) {
  const [list, setList] = useState<WorkspaceView[]>([])
  /** The list came in at least once, so a number missing from it is a workspace not created yet. */
  const [loaded, setLoaded] = useState(false)
  /** Why the list or the one workspace wouldn't load; the save errors stay in `error`. */
  const [loadError, setLoadError] = useState<string | null>(null)
  const [mates, setMates] = useState<MateView[]>([])
  const [draft, setDraft] = useState<Draft | null>(null)
  const [rows, setRows] = useState<EnvRow[]>([])
  const [error, setError] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [confirmRemove, setConfirmRemove] = useState(false)
  /** The routine form, open in place of the workspace's, for `mate` if set. */
  const [composing, setComposing] = useState<{ mate?: string } | null>(null)
  const [tab, setTab] = useState<WorkspaceSection>(section?.name ?? 'general')
  const [crewBusy, setCrewBusy] = useState(false)
  const [crewError, setCrewError] = useState<string | null>(null)
  const routines = useRoutines(bridge) ?? []
  const info = useFolderInfo(bridge, draft?.dir ?? '')

  const current = list.find((w) => w.n === workspace)
  const load = useCallback(() => {
    bridge.api<WorkspaceView[]>('GET', '/v1/workspaces').then(
      (xs) => {
        setList(xs)
        setLoaded(true)
        setLoadError(null)
      },
      (e) => setLoadError(errorText(e)),
    )
    bridge.api<MateView[]>('GET', '/v1/mates').then(setMates, () => {})
  }, [bridge])
  useEffect(() => {
    load()
    const offEvent = bridge.onEvent((ev) => {
      if (ev.type === 'workspace') setList((xs) => [...xs.filter((w) => w.n !== ev.workspace.n), ev.workspace].sort((a, b) => a.n - b.n))
      if (ev.type === 'workspace_removed') setList((xs) => xs.filter((w) => w.n !== ev.n))
      if (ev.type === 'mate' || ev.type === 'mate_closed') load()
    })
    // ttyld can answer a minute after the window opens (launch.log), so the
    // first load here often fails. Without this the page keeps whatever that
    // failure left it with, empty, however long ttyld has been up.
    const offConnection = bridge.onConnection((up) => void (up && load()))
    return () => {
      offEvent()
      offConnection()
    }
  }, [bridge, load])
  // A fresh draft whenever another workspace is picked, or once the list has it.
  useEffect(() => {
    setNote(null)
    setError(null)
    setLoadError(null)
    setRows([])
    setComposing(null)
  }, [workspace])
  useEffect(() => {
    if (section) setTab(section.name)
  }, [section?.at])
  useEffect(() => {
    if (current) return setDraft(toDraft(current))
    // The list is in and hasn't this number: a workspace not created yet, so
    // the form starts empty instead of keeping the last one's name and dirs.
    if (loaded) return setDraft(toDraft(unsaved(workspace)))
    let live = true
    bridge.api<WorkspaceView>('GET', `/v1/workspaces/${workspace}`).then(
      (w) => live && setDraft(toDraft(w)),
      (e) => live && setLoadError(errorText(e)),
    )
    return () => {
      live = false
    }
  }, [workspace, current?.n, loaded])
  useEffect(() => {
    if (schedule) setComposing({ mate: schedule.mate })
  }, [schedule?.at])

  const tabs = [...new Set([...list.map((w) => w.n), workspace])]
  // A draft for a new workspace; saving it asks ttyld for the number.
  const next = Math.max(0, ...tabs) + 1
  const head = (
    <button type="button" className="btn" onClick={() => setWorkspace(next)}>
      {t('New workspace')}
    </button>
  )
  const listCard = (
    <Card className="set-ws-list">
      {tabs.map((n) => {
        const w = list.find((x) => x.n === n)
        return (
          <button key={n} type="button" className={`set-ws-item${n === workspace ? ' on' : ''}`} aria-current={n === workspace ? 'page' : undefined} onClick={() => setWorkspace(n)}>
            <span className="set-ws-name">{w ? (w.name ?? t('Workspace {n}', { n })) : t('New workspace')}</span>
            {w && <span className="dim">{w.mates.length ? tn(w.mates.length, '{n} mate', '{n} mates') : t('No mates')}</span>}
          </button>
        )
      })}
    </Card>
  )
  // No form yet: ttyld hasn't answered, or it said no. The workspaces it did
  // send stay listed, and the reason is on the page instead of a blank one.
  if (!draft)
    return (
      <Page title={t('Workspaces')} actions={head}>
        <div className="set-ws">
          {list.length > 0 && listCard}
          <div className="set-ws-main set-card">
            {loadError ? (
              <>
                <p className="set-error">{t("Can't reach ttyld.")}</p>
                <p className="dim">{loadError}</p>
                <div className="set-actions">
                  <button type="button" className="btn" onClick={load}>
                    {t('Retry')}
                  </button>
                </div>
              </>
            ) : (
              <p className="dim">{t('Loading…')}</p>
            )}
            {error && <p className="set-error">{error}</p>}
          </div>
        </div>
      </Page>
    )
  const keys = [...new Set([...(current?.env_keys ?? []), ...Object.keys(draft.env)])].filter((k) => draft.env[k] !== null).sort()
  const members = mates.filter((c) => (c.workspace ?? 1) === workspace)
  const mine = routines.filter((r) => r.workspace === workspace)
  const missing = draft.dir.trim() && info && !info.exists

  async function save() {
    if (!draft) return
    // A workspace not created yet saves even with nothing filled in: that
    // creates it, so it shows beside the bar.
    const fresh = !current
    const base: WorkspaceView = current ?? unsaved(workspace)
    const body: PutWorkspace = {}
    if (draft.name !== (base.name ?? '')) body.name = draft.name
    if (draft.worktrees !== !!base.worktrees) body.worktrees = draft.worktrees
    if (draft.chatWith !== (base.chat_with ?? 'mates')) body.chat_with = draft.chatWith
    if (draft.context !== base.context) body.context = draft.context
    const added = rowsToEnv(rows)
    if (added.error) return setError(added.error)
    const env = { ...draft.env, ...added.env }
    if (Object.keys(env).length) body.env = env
    const reposChanged = draft.dir !== toDraft(base).dir || !sameChoices(draft.repos, toDraft(base).repos)
    if (!reposChanged && !Object.keys(body).length && !fresh) return setNote(t('Nothing changed.'))
    setBusy(true)
    setError(null)
    try {
      if (reposChanged) {
        body.dirs = [draft.dir.trim(), ...(await resolveRepos(bridge, draft.repos, setNote))].filter(Boolean)
        body.sources = sourcesOf(draft.repos)
      }
      // A new one gets the number ttyld picks, never one used before.
      const out = fresh
        ? await bridge.api<WorkspaceUpdate>('POST', '/v1/workspaces', body)
        : await bridge.api<WorkspaceUpdate>('PUT', `/v1/workspaces/${workspace}`, body)
      setList((xs) => [...xs.filter((w) => w.n !== out.workspace.n), out.workspace].sort((a, b) => a.n - b.n))
      setDraft(toDraft(out.workspace))
      if (out.workspace.n !== workspace) setWorkspace(out.workspace.n)
      setRows([])
      const name = (id: string) => {
        const c = mates.find((m) => m.id === id)
        return c ? label(c) : id
      }
      const parts = [fresh ? t('Workspace {n} created.', { n: out.workspace.n }) : t('Saved.')]
      if (out.restarted.length) parts.push(t('Restarted {names} so the change applies.', { names: out.restarted.map(name).join(', ') }))
      if (out.pending.length)
        parts.push(
          out.pending.length > 1
            ? t('{names} pick it up on the next restart.', { names: out.pending.map(name).join(', ') })
            : t('{names} picks it up on the next restart.', { names: out.pending.map(name).join(', ') }),
        )
      setNote(parts.join(' '))
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy(false)
    }
  }

  async function remove() {
    if (!confirmRemove) return setConfirmRemove(true)
    setConfirmRemove(false)
    setBusy(true)
    setError(null)
    try {
      await bridge.api('DELETE', `/v1/workspaces/${workspace}`)
      setList((xs) => xs.filter((w) => w.n !== workspace))
      setWorkspace(1)
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy(false)
    }
  }

  const cancel = () => {
    if (!current) return setWorkspace(list[0]?.n ?? 1)
    setDraft(toDraft(current))
    setRows([])
    setNote(null)
    setError(null)
    setConfirmRemove(false)
  }

  const set = (patch: Partial<Draft>) => setDraft({ ...draft, ...patch })
  // The tab stays as you browse workspaces; a new one has only its form.
  const shown: WorkspaceSection = current ? tab : 'general'
  const crewOn = !!current?.crew
  /** The Crew map tab's own settings save as you pick them. */
  const putCrew = async (body: Pick<PutWorkspace, 'crew' | 'mate_tasks'>) => {
    setCrewBusy(true)
    setCrewError(null)
    try {
      const out = await bridge.api<WorkspaceUpdate>('PUT', `/v1/workspaces/${workspace}`, body)
      setList((xs) => [...xs.filter((x) => x.n !== out.workspace.n), out.workspace].sort((a, b) => a.n - b.n))
    } catch (e) {
      setCrewError(errorText(e))
    } finally {
      setCrewBusy(false)
    }
  }
  const hinted = (text: string, hint: string) => <span title={hint}>{text}</span>
  // The tabs head the card they switch (R6): the form's, or the Crew map's and Routines'.
  const tabRow = current && !composing && (
    <div className="set-ws-tabrow">
      <div className="seg set-ws-tabs" role="tablist" aria-label={t('Workspace settings')}>
        {(['general', 'crew', 'routines', 'sessions'] as const).map((k) => (
          <button key={k} type="button" role="tab" aria-selected={shown === k} className={shown === k ? 'on' : ''} onClick={() => setTab(k)}>
            {k === 'general' ? t('General') : k === 'crew' ? t('Crew map') : k === 'routines' ? t('Routines') : t('Sessions')}
          </button>
        ))}
      </div>
      {shown === 'crew' && (
        <span className="set-ws-crewsw">
          <Switch on={crewOn} disabled={crewBusy} onChange={(crew) => void putCrew({ crew })} label={t('Crew on')} />
          <span>{t('Crew on')}</span>
        </span>
      )}
    </div>
  )
  return (
    <Page
      title={t('Workspaces')}
      actions={head}
    >
      <div className="set-ws">
        {listCard}
        <div className={`set-ws-main${current && !composing && shown !== 'general' ? ' set-card' : ''}`}>
          {current && !composing && shown !== 'general' && tabRow}
          {current && !composing && shown === 'sessions' ? (
            <WorkspaceSessions bridge={bridge} workspace={current} />
          ) : current && !composing && shown === 'routines' ? (
            <WorkspaceRoutines bridge={bridge} mates={mates} workspaces={list} workspace={workspace} />
          ) : current && !composing && shown === 'crew' ? (
            <>
              <CrewSection bridge={bridge} workspace={current} error={crewError} />
              {crewOn && (
                <Card>
                  <MateTasks workspace={current} busy={crewBusy} onChange={(mate_tasks) => void putCrew({ mate_tasks })} />
                </Card>
              )}
              <div className="set-ws-team">
                <WorkspaceTeam bridge={bridge} workspace={workspace} saved hasRepo={(current.resolved ?? []).length > 0 || dirsOf(current).length > 0} />
              </div>
              <Card>
                <ProjectMemory bridge={bridge} workspace={workspace} />
                <Cleanup bridge={bridge} workspace={workspace} />
              </Card>
            </>
          ) : composing && current ? (
            <RoutineForm card bridge={bridge} mates={mates} workspaces={list} workspace={workspace} routine={null} from={composing} onDone={() => setComposing(null)} />
          ) : (
            <div className="set-card set-form set-ws-form">
              {tabRow}
              <Field label={t('Name')}>
                <input value={draft.name} maxLength={24} aria-label={t('Name')} placeholder={t('Workspace {n}', { n: workspace })} onChange={(e) => set({ name: e.target.value })} />
              </Field>
              <Field label={hinted(t('Directory'), t('Mates work right here: their sessions start in this directory and edit it directly.'))}>
                <span className="set-fld set-ws-dir mono">
                  <input aria-label={t('Directory')} value={draft.dir} placeholder="~/code/app" spellCheck={false} onChange={(e) => set({ dir: e.target.value })} />
                  <button
                    type="button"
                    className="set-ws-pick"
                    title={t('Choose…')}
                    aria-label={t('Choose…')}
                    onClick={async () => {
                      const picked = await bridge.pickFolder(draft.dir || undefined).catch(() => null)
                      if (picked) set({ dir: picked })
                    }}
                  >
                    <FolderOpen size={14} aria-hidden />
                  </button>
                </span>
                {missing && <span className="set-warn">{t('No folder there yet.')}</span>}
              </Field>
              <Field
                label={hinted(
                  t('More directories'),
                  t('Other repositories or folders the mates work in beside the first, for work that spans them. GitHub ones are cloned first, into the folder set in Settings › General. A folder of repositories or a .code-workspace file brings in several at once.'),
                )}
              >
                <RepoPicker stacked bridge={bridge} value={draft.repos} onChange={(repos) => set({ repos })} folder={draft.dir} />
              </Field>
              <Field label={t('Worktrees')}>
                <span
                  className="set-ws-check"
                  title={t('Off: mates edit your directories directly. On: each mate gets its own worktree of every repository, so mates never step on each other or on your checkout. The coding team turns this on.')}
                >
                  <Switch on={draft.worktrees} onChange={(worktrees) => set({ worktrees })} label={t('Each mate in its own git worktree')} />
                  <span>{t('Each mate in its own git worktree')}</span>
                </span>
              </Field>
              <Field
                label={t('Chat with')}
                hint={
                  current && !current.crew
                    ? t('The Captain needs Crew: turn it on in the Crew map tab. Until then every mate keeps its own panel.')
                    : tx('Mates keep their runs either way. Switch any time with {key} or from the Captain’s header.', { key: <kbd className="set-kbd">{keyLabel('Mod+Shift+0')}</kbd> })
                }
              >
                <ChatWithChoice value={draft.chatWith} onChange={(chatWith) => set({ chatWith })} />
              </Field>
              <RouterRow bridge={bridge} />
              <BoundsRow bridge={bridge} workspace={workspace} />
              <Field label={t('Context')} hint={t('Every mate here reads this first, and again when it changes.')}>
                <textarea
                  rows={3}
                  value={draft.context}
                  aria-label={t('Context')}
                  placeholder={t('What this workspace is about, conventions, where things live…')}
                  onChange={(e) => set({ context: e.target.value })}
                />
              </Field>
              <Field label={hinted(t('Environment'), t("Kept in a private file on this Mac; ttyl never shows a value again. Claude sign-in variables aren't allowed."))}>
                <EnvEditor
                  stacked
                  bridge={bridge}
                  rows={rows}
                  onChange={setRows}
                  folder={draft.dir}
                  folderInfo={info}
                  existing={keys}
                  existingRow={(k) => (
                    <li key={`saved:${k}`} className="saved">
                      <span className="mono key">{k}</span>
                      {draft.env[k] !== undefined ? (
                        <span className="dim value">{t('changed')}</span>
                      ) : (
                        <input
                          className="mono value"
                          type="password"
                          aria-label={t('New value for {key}', { key: k })}
                          title={t('Type a new value to replace it')}
                          placeholder="••••••"
                          onChange={(e) => set({ env: { ...draft.env, [k]: e.target.value } })}
                        />
                      )}
                      <button type="button" className="icon" aria-label={t('Remove {key}', { key: k })} title={t('Remove')} onClick={() => set({ env: { ...draft.env, [k]: null } })}>
                        ×
                      </button>
                    </li>
                  )}
                />
              </Field>
              {current && (
                <Field label={t('Routines')}>
                  <span className="set-ws-routines">
                    <span>{mine.length ? tn(mine.length, '{n} routine runs in this workspace.', '{n} routines run in this workspace.') : t('No routines run in this workspace yet.')}</span>
                    {mine.length > 0 && (
                      <button type="button" className="set-link" onClick={() => void bridge.showManage('routines')}>
                        {t('See them')}
                      </button>
                    )}
                    <button type="button" className="btn" onClick={() => setComposing({})}>
                      {t('New routine')}
                    </button>
                  </span>
                </Field>
              )}
              {error && <p className="set-error">{error}</p>}
              {loadError && <p className="set-error">{t("Can't reach ttyld.")}</p>}
              {note && <p className="dim">{note}</p>}
              <div className="set-actions">
                {workspace > 1 && current && (
                  <button type="button" className={`btn danger-link${confirmRemove ? ' danger' : ''}`} disabled={busy} onClick={remove} onBlur={() => setConfirmRemove(false)}>
                    {confirmRemove
                      ? members.length
                        ? tn(members.length, 'Delete it, moving {n} mate to 1?', 'Delete it, moving {n} mates to 1?')
                        : t('Delete it?')
                      : t('Delete…')}
                  </button>
                )}
                <button type="button" className="btn" disabled={busy} onClick={cancel}>
                  {t('Cancel')}
                </button>
                <button type="button" className="btn pri" disabled={busy} onClick={save}>
                  {busy ? t('Saving…') : current ? t('Save') : t('Create workspace')}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </Page>
  )
}

/**
 * The Crew map tab: Crew's switch sits in the tab row, and the map itself
 * lives in the Project home's Map tab (H8), which this opens.
 */
function CrewSection({ bridge, workspace, error }: { bridge: Bridge; workspace: WorkspaceView; error: string | null }) {
  const open = async () => {
    await bridge.setWorkspace(workspace.n)
    await bridge.showCrew(null, 'map')
    await bridge.hideManage()
  }
  return (
    <div className="crew-map-card">
      <p className="dim">
        {workspace.crew ? t('The crew map lives in the Project home, beside the Graph and Lanes it drives.') : t('Crew is off here: mates take work from you and each other, not from this map.')}
      </p>
      {error && <p className="set-error">{error}</p>}
      <button type="button" className="btn crew-map-open" onClick={() => void open().catch(() => {})}>
        {t('Open the crew map')}
      </button>
    </div>
  )
}

const TASKS = ['1', '2', '3'] as const

/** How many tasks each mate works on at once (docs/crew.md, "Several tasks per mate"). */
function MateTasks({ workspace, busy, onChange }: { workspace: WorkspaceView; busy: boolean; onChange(n: number): void }) {
  return (
    <Row
      title={t('Tasks per mate')}
      hint={
        <>
          {t('With more than one, a busy mate can start another task in an extra worker when no other mate is free for it.')}{' '}
          {workspace.worktrees
            ? t('Each worker has its own worktrees, but two tasks that change the same files can still conflict.')
            : t('Worktrees are off here, so the workers edit the same folders at once. Turn them on in General to keep them apart.')}
        </>
      }
    >
      <Seg
        label={t('Tasks per mate')}
        value={String(workspace.mate_tasks ?? 1)}
        options={TASKS.map((value) => ({ value, label: value }))}
        onChange={(v) => !busy && onChange(Number(v))}
      />
    </Row>
  )
}

/** Where the project's memory lives, and a button that opens it in Finder (docs/PROJECTS-PHASE-3.md, 3.4). */
function ProjectMemory({ bridge, workspace }: { bridge: Bridge; workspace: number }) {
  const [path, setPath] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    setPath(null)
    setError(null)
    bridge.api<MemoryFolder>('GET', `/v1/workspaces/${workspace}/memory`).then((f) => setPath(f.path), () => {})
  }, [bridge, workspace])
  const open = () => void bridge.openMemory({ workspace }).catch((e) => setError(errorText(e)))
  return (
    <Row
      title={
        <span
          title={t(
            'What every mate working here knows about this project, one file per subject. Mates write the files and ttyl keeps the index; the folder’s git history keeps every old version.',
          )}
        >
          {t('Project memory')}
        </span>
      }
      hint={error ?? <span className="mono">{path ? path.replace(/^\/Users\/[^/]+/, '~') : '…'}</span>}
    >
      <button type="button" className="btn" onClick={open}>
        {t('Open folder')}
      </button>
    </Row>
  )
}

/** What the daily sweep removed, and the closed mates' work it kept here
 *  because something would be lost (core/cleanup.rs). */
function Cleanup({ bridge, workspace }: { bridge: Bridge; workspace: number }) {
  const [view, setView] = useState<CleanupView | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    bridge.api<CleanupView>('GET', '/v1/cleanup').then(setView, () => {})
  }, [bridge])
  if (!view) return null
  const kept = keptIn(view, workspace)
  const run = async () => {
    setBusy(true)
    setError(null)
    try {
      setView(await bridge.api<CleanupView>('POST', '/v1/cleanup'))
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <Row
        title={
          <span
            title={t(
              'Once a day ttyl removes worktrees closed mates left behind and deletes their branches once every commit is pushed. Anything with unsaved or unpushed work is kept and listed here.',
            )}
          >
            {t('Cleanup')}
          </span>
        }
        hint={error ?? cleanupLine(view, Date.now())}
      >
        <button type="button" className="btn" disabled={busy} onClick={run}>
          {busy ? t('Cleaning…') : t('Clean up now')}
        </button>
      </Row>
      {kept.length > 0 && (
        <ul className="set-row set-ws-kept" aria-label={t('Kept for you')}>
          {kept.map((k) => (
            <li key={`${k.path}:${k.branch ?? ''}`}>
              <span className="mono" title={k.path}>
                {k.branch && !k.path.includes('/workspaces/') ? `${shortPath(k.path)} · ${k.branch}` : shortPath(k.path)}
              </span>
              <span className="dim">{k.reason}</span>
            </li>
          ))}
        </ul>
      )}
    </>
  )
}
