// Settings → Workspaces: the workspaces on the left; on the right, the
// picked one's form: where its mates work (directories, worktrees), the
// context every mate in it reads first, extra environment variables and its
// routines (docs/DESIGN.md, "Workspace settings"). Variable values are
// write-only: ttyld keeps them in a private file and only ever reports their
// names. "New routine…" from a mate's or a workspace's menu lands here with
// `schedule`, on the routine form. A saved workspace has two tabs (C8):
// General, the form, and Crew map, with the Crew on switch, the map and
// each stage's live counts; the Crew tab's "Crew map" link opens the second.

import { useEffect, useState } from 'react'
import { FolderOpen } from 'lucide-react'
import type { Bridge, WorkspaceSection } from '../lib/bridge.ts'
import { useCrewBoard } from '../lib/crew.ts'
import { CrewMap } from '../components/CrewMap.tsx'
import { cleanupLine, keptIn, shortPath } from '../lib/cleanup.ts'
import { label } from '../lib/store.ts'
import { useRoutines } from '../lib/routines.ts'
import type { ChatWith, CleanupView, MateView, MemoryFolder, PutWorkspace, RouterView, WorkspaceUpdate, WorkspaceView } from '../lib/types.ts'
import { ChatWithChoice } from '../components/ChatWith.tsx'
import { rowsToEnv, sameChoices, sourcesOf, type EnvRow, type RepoChoice } from '../lib/workspace-form.ts'
import { resolveRepos } from './NewWorkspace.tsx'
import { WorkspaceTeam } from './Team.tsx'
import { RoutineForm, WorkspaceRoutines } from './Routines.tsx'
import { EnvEditor, RepoPicker, useFolderInfo } from './WorkspaceFields.tsx'
import { Card, Field, Page, Row, Switch } from '../components/SettingsKit.tsx'
import { t, tn, tx } from '../lib/i18n/index.ts'
import { keyLabel } from '../lib/keys.ts'
import { modelLabel } from '../lib/agents.ts'
import { pickModel } from '../components/RouterComposer.tsx'
import { RouterMark } from '../components/TalkIcon.tsx'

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
  /** The crew map editor is open (C9): it takes the page's width and puts Discard and Save by the title. */
  const [mapEditing, setMapEditing] = useState(false)
  const [mapDirty, setMapDirty] = useState(false)
  const [slot, setSlot] = useState<HTMLElement | null>(null)
  const [crewBusy, setCrewBusy] = useState(false)
  const [crewError, setCrewError] = useState<string | null>(null)
  const routines = useRoutines(bridge) ?? []
  const info = useFolderInfo(bridge, draft?.dir ?? '')

  const current = list.find((w) => w.n === workspace)
  useEffect(() => {
    const load = () => {
      bridge.api<WorkspaceView[]>('GET', '/v1/workspaces').then(setList, (e) => setError(errorText(e)))
      bridge.api<MateView[]>('GET', '/v1/mates').then(setMates, () => {})
    }
    load()
    return bridge.onEvent((ev) => {
      if (ev.type === 'workspace') setList((xs) => [...xs.filter((w) => w.n !== ev.workspace.n), ev.workspace].sort((a, b) => a.n - b.n))
      if (ev.type === 'workspace_removed') setList((xs) => xs.filter((w) => w.n !== ev.n))
      if (ev.type === 'mate' || ev.type === 'mate_closed') load()
    })
  }, [bridge])
  // A fresh draft whenever another workspace is picked, or once the list has it.
  useEffect(() => {
    setNote(null)
    setError(null)
    setRows([])
    setComposing(null)
  }, [workspace])
  useEffect(() => {
    if (section) setTab(section.name)
  }, [section?.at])
  useEffect(() => {
    if (current) setDraft(toDraft(current))
    else bridge.api<WorkspaceView>('GET', `/v1/workspaces/${workspace}`).then((w) => setDraft(toDraft(w)), () => {})
  }, [workspace, current?.n])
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
  if (!draft)
    return (
      <Page title={t('Workspaces')} actions={head}>
        {error && <p className="set-error">{error}</p>}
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
    const base: WorkspaceView = current ?? { n: workspace, name: null, dir: null, repos: [], context: '', env_keys: [], mates: [] }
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
  const editingMap = mapEditing && !!current && !composing && shown === 'crew'
  const crewOn = !!current?.crew
  const turnCrew = async (crew: boolean) => {
    setCrewBusy(true)
    setCrewError(null)
    try {
      const out = await bridge.api<WorkspaceUpdate>('PUT', `/v1/workspaces/${workspace}`, { crew } satisfies PutWorkspace)
      setList((xs) => [...xs.filter((x) => x.n !== out.workspace.n), out.workspace].sort((a, b) => a.n - b.n))
    } catch (e) {
      setCrewError(errorText(e))
    } finally {
      setCrewBusy(false)
    }
  }
  const hinted = (text: string, hint: string) => <span title={hint}>{text}</span>
  return (
    <Page
      title={
        <>
          {t('Workspaces')}
          {editingMap && <span className="dim set-head-sub">{current?.name ?? t('Workspace {n}', { n: workspace })}</span>}
        </>
      }
      actions={editingMap ? <span className="set-head-slot" ref={setSlot} /> : head}
    >
      <div className={`set-ws${editingMap ? ' editing' : ''}`}>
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
        <div className={`set-ws-main${current && !composing && shown === 'crew' && !editingMap ? ' set-card' : ''}`}>
          {current && !composing && (
            <div className="set-ws-tabrow">
              <div className="seg set-ws-tabs" role="tablist" aria-label={t('Workspace settings')}>
                {(['general', 'crew', 'routines'] as const).map((k) => (
                  <button key={k} type="button" role="tab" aria-selected={shown === k} className={shown === k ? 'on' : ''} onClick={() => {
                      if (k !== shown && mapDirty && editingMap && !window.confirm(t('Discard your changes to the crew map?'))) return
                      setTab(k)
                    }}>
                    {k === 'general' ? t('General') : k === 'crew' ? t('Crew map') : t('Routines')}
                  </button>
                ))}
              </div>
              {shown === 'crew' && !editingMap && (
                <span className="set-ws-crewsw">
                  <Switch on={crewOn} disabled={crewBusy} onChange={(v) => void turnCrew(v)} label={t('Crew on')} />
                  <span>{t('Crew on')}</span>
                </span>
              )}
            </div>
          )}
          {current && !composing && shown === 'routines' ? (
            <WorkspaceRoutines bridge={bridge} mates={mates} workspaces={list} workspace={workspace} />
          ) : current && !composing && shown === 'crew' ? (
            <CrewSection bridge={bridge} workspace={current} mates={mates} error={crewError} slot={slot} onEditing={setMapEditing} onDirty={setMapDirty} />
          ) : composing && current ? (
            <RoutineForm card bridge={bridge} mates={mates} workspaces={list} workspace={workspace} routine={null} from={composing} onDone={() => setComposing(null)} />
          ) : (
            <div className="set-card set-form">
              <Field label={t('Name')}>
                <input value={draft.name} maxLength={24} aria-label={t('Name')} placeholder={t('Workspace {n}', { n: workspace })} onChange={(e) => set({ name: e.target.value })} />
              </Field>
              <Field label={hinted(t('Directory'), t('Mates work right here: their sessions start in this directory and edit it directly.'))}>
                <span className="set-fld set-ws-dir">
                  <input className="mono" aria-label={t('Directory')} value={draft.dir} placeholder="~/code/app" spellCheck={false} onChange={(e) => set({ dir: e.target.value })} />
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
                    : tx('Mates keep their runs either way. Switch any time with {key}.', { key: <kbd className="set-kbd">{keyLabel('Mod+Shift+0')}</kbd> })
                }
              >
                <ChatWithChoice value={draft.chatWith} onChange={(chatWith) => set({ chatWith })} />
              </Field>
              <RouterRow bridge={bridge} />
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
          {!composing && shown === 'general' && (
            <div className="set-ws-team">
              <WorkspaceTeam bridge={bridge} workspace={workspace} saved={!!current} hasRepo={!!current && ((current.resolved ?? []).length > 0 || dirsOf(current).length > 0)} />
            </div>
          )}
          {!composing && current && shown === 'general' && (
            <Card>
              <ProjectMemory bridge={bridge} workspace={workspace} />
              <Cleanup bridge={bridge} workspace={workspace} />
            </Card>
          )}
        </div>
      </div>
    </Page>
  )
}

/** The Crew map tab (C8): its map with live counts, or its editor (C9). Crew on or off is the tab row's switch. */
function CrewSection({ bridge, workspace, mates, error, slot, onEditing, onDirty }: { bridge: Bridge; workspace: WorkspaceView; mates: MateView[]; error: string | null; slot: HTMLElement | null; onEditing(on: boolean): void; onDirty(dirty: boolean): void }) {
  const on = !!workspace.crew
  const { board } = useCrewBoard(bridge, workspace.n, on)
  return (
    <div className="crew-map-card">
      {!on && <p className="dim">{t('Crew is off here: mates take work from you and each other, not from this map.')}</p>}
      {error && <p className="set-error">{error}</p>}
      <CrewMap bridge={bridge} workspace={workspace.n} board={on ? board : null} mates={mates} slot={slot} onEditing={onEditing} onDirty={onDirty} />
    </div>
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
