// Workspace settings, in the panel above the input bar: where a
// workspace's mates work (a folder, git repositories), extra environment
// variables, and the context every mate in it reads first (docs/DESIGN.md,
// "Workspace settings"). Variable values are write-only: ttyld keeps them
// in a private file and only ever reports their names.

import { useEffect, useState } from 'react'
import type { Bridge } from '../lib/bridge.ts'
import { Glyph } from '../lib/glyphs.tsx'
import { cleanupLine, keptIn, shortPath } from '../lib/cleanup.ts'
import { label } from '../lib/store.ts'
import { guestIn } from '../lib/roster.ts'
import type { CleanupView, MateView, MemoryFolder, PutWorkspace, WorkspaceUpdate, WorkspaceView } from '../lib/types.ts'
import { rowsToEnv, sameChoices, sourcesOf, type EnvRow, type RepoChoice } from '../lib/workspace-form.ts'
import { resolveRepos } from './NewWorkspace.tsx'
import { WorkspaceTeam } from './Team.tsx'
import { WorkspaceRoutines } from './Routines.tsx'
import { EnvEditor, FolderField, RepoPicker, useFolderInfo } from './WorkspaceFields.tsx'
import { t, tn } from '../lib/i18n/index.ts'

interface Draft {
  name: string
  /** The first directory: where sessions start. */
  dir: string
  /** The directories after it, and the sources. */
  repos: RepoChoice[]
  worktrees: boolean
  context: string
  /** New or changed values; null removes. */
  env: Record<string, string | null>
}

const dirsOf = (w: WorkspaceView) => w.dirs ?? [...(w.dir ? [w.dir] : []), ...w.repos]

const toDraft = (w: WorkspaceView): Draft => ({
  name: w.name ?? '',
  dir: dirsOf(w)[0] ?? '',
  worktrees: !!w.worktrees,
  repos: [
    ...dirsOf(w)
      .slice(1)
      .map((path): RepoChoice => ({ kind: 'local', path })),
    ...(w.sources ?? []).map((src): RepoChoice => ({ kind: 'source', source: src.kind, path: src.path, excluded: src.excluded })),
  ],
  context: w.context,
  env: {},
})

export function WorkspaceSettings({
  bridge,
  workspace,
  setWorkspace,
  schedule,
}: {
  bridge: Bridge
  workspace: number
  setWorkspace(n: number): void
  /** "New routine…" from a mate's or the workspace's menu: the routine form, for `mate` if set. */
  schedule?: { mate?: string; at: number } | null
}) {
  const [list, setList] = useState<WorkspaceView[]>([])
  const [mates, setMates] = useState<MateView[]>([])
  const [draft, setDraft] = useState<Draft | null>(null)
  const [rows, setRows] = useState<EnvRow[]>([])
  const [error, setError] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [confirmRemove, setConfirmRemove] = useState(false)
  const info = useFolderInfo(bridge, draft?.dir ?? '')

  const current = list.find((w) => w.n === workspace)
  useEffect(() => {
    const load = () => {
      bridge.api<WorkspaceView[]>('GET', '/v1/workspaces').then(setList, (e) => setError(String(e.message ?? e)))
      bridge.api<MateView[]>('GET', '/v1/mates').then(setMates, () => {})
    }
    load()
    return bridge.onEvent((ev) => {
      if (ev.type === 'workspace') setList((xs) => [...xs.filter((w) => w.n !== ev.workspace.n), ev.workspace].sort((a, b) => a.n - b.n))
      if (ev.type === 'workspace_removed') setList((xs) => xs.filter((w) => w.n !== ev.n))
      if (ev.type === 'mate' || ev.type === 'mate_closed') load()
    })
  }, [bridge])
  // A fresh draft whenever another workspace is picked.
  useEffect(() => {
    setNote(null)
    setError(null)
    setRows([])
    if (current) setDraft(toDraft(current))
    else bridge.api<WorkspaceView>('GET', `/v1/workspaces/${workspace}`).then((w) => setDraft(toDraft(w)), () => {})
  }, [workspace, current?.n])

  if (!draft) return <div className="manage-body" />
  const keys = [...new Set([...(current?.env_keys ?? []), ...Object.keys(draft.env)])]
    .filter((k) => draft.env[k] !== null)
    .sort()
  const members = mates.filter((c) => (c.workspace ?? 1) === workspace).sort((a, b) => a.number - b.number)
  // Global mates invited in: in the roster, but removing the workspace only takes them out of it.
  const guests = mates.filter((c) => !c.parent && guestIn(c, workspace)).sort((a, b) => a.number - b.number)
  const tabs = [...new Set([...list.map((w) => w.n), workspace])].sort((a, b) => a - b)
  // A draft tab for a new workspace; saving it asks ttyld for the number.
  const next = Math.max(0, ...tabs) + 1

  async function save() {
    if (!draft) return
    // A workspace not created yet saves even with nothing filled in: that
    // creates it, so it shows beside the bar.
    const fresh = !current
    const base: WorkspaceView = current ?? { n: workspace, name: null, dir: null, repos: [], context: '', env_keys: [], mates: [] }
    const body: PutWorkspace = {}
    if (draft.name !== (base.name ?? '')) body.name = draft.name
    if (draft.worktrees !== !!base.worktrees) body.worktrees = draft.worktrees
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
      setError(String((e as Error).message ?? e))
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
      setError(String((e as Error).message ?? e))
    } finally {
      setBusy(false)
    }
  }

  const set = (patch: Partial<Draft>) => setDraft({ ...draft, ...patch })
  return (
    <div className="manage-body workspace-settings">
      <div className="ws-tabs" role="tablist" aria-label={t('Workspaces')}>
        {tabs.map((n) => {
          const w = list.find((x) => x.n === n)
          return (
            <button key={n} role="tab" aria-selected={n === workspace} className={n === workspace ? 'on' : ''} onClick={() => setWorkspace(n)}>
              <span className="mono">{n}</span>
              {w?.name && <span>{w.name}</span>}
            </button>
          )
        })}
        <button className="add" title={t('Settings for a new workspace; move mates into it from their icon')} onClick={() => setWorkspace(next)}>
          +
        </button>
      </div>

      <div className="ws-members">
        {members.length || guests.length ? (
          [...members, ...guests].map((c) => (
            <span key={c.id} className={`chip${guests.includes(c) ? ' guest' : ''}`} title={guests.includes(c) ? t('Global, invited here') : undefined}>
              <Glyph slot={c.slot} size={16} />
              {label(c)}
            </span>
          ))
        ) : (
          <span className="dim">{t("No mates yet. Right-click a mate's icon to move it here.")}</span>
        )}
      </div>

      <label className="field">
        <span>{t('Name')}</span>
        <input value={draft.name} maxLength={24} placeholder={t('Workspace {n}', { n: workspace })} onChange={(e) => set({ name: e.target.value })} />
      </label>
      <div className="field">
        <span>{t('Directory')}</span>
        <FolderField bridge={bridge} value={draft.dir} onChange={(dir) => set({ dir })} info={info} />
        <small className="dim">{t('Mates work right here: their sessions start in this directory and edit it directly.')}</small>
      </div>
      <div className="field">
        <span>{t('More directories')}</span>
        <RepoPicker bridge={bridge} value={draft.repos} onChange={(repos) => set({ repos })} folder={draft.dir} />
        <small className="dim">
          {t('Other repositories or folders the mates work in beside the first, for work that spans them. GitHub ones are cloned first, into the folder set in Settings › General. A folder of repositories or a .code-workspace file brings in several at once.')}
        </small>
      </div>
      <label className="field team-check">
        <input type="checkbox" checked={draft.worktrees} onChange={(e) => set({ worktrees: e.target.checked })} />
        <span>
          {t('Each mate in its own git worktree')}
          <small className="dim">
            {t('Off: mates edit your directories directly. On: each mate gets its own worktree of every repository, so mates never step on each other or on your checkout. The coding team turns this on.')}
          </small>
        </span>
      </label>
      <label className="field">
        <span>{t('Context')}</span>
        <textarea rows={6} value={draft.context} placeholder={t('What this workspace is about, conventions, where things live…')} onChange={(e) => set({ context: e.target.value })} />
        <small className="dim">{t('Every mate here reads this first, and again when it changes.')}</small>
      </label>

      <div className="field">
        <span>{t('Environment')}</span>
        <EnvEditor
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
                  placeholder={t('••••••  (type to replace)')}
                  onChange={(e) => set({ env: { ...draft.env, [k]: e.target.value } })}
                />
              )}
              <button type="button" className="icon" aria-label={t('Remove {key}', { key: k })} title={t('Remove')} onClick={() => set({ env: { ...draft.env, [k]: null } })}>
                ×
              </button>
            </li>
          )}
        />
        <small className="dim">{t("Kept in a private file on this Mac; ttyl never shows a value again. Claude sign-in variables aren't allowed.")}</small>
      </div>

      <WorkspaceTeam bridge={bridge} workspace={workspace} saved={!!current} hasRepo={!!current && ((current.resolved ?? []).length > 0 || dirsOf(current).length > 0)} />

      {current && <WorkspaceRoutines bridge={bridge} workspace={workspace} mates={mates} schedule={schedule} />}

      {current && <ProjectMemory bridge={bridge} workspace={workspace} />}

      {current && <Cleanup bridge={bridge} workspace={workspace} />}

      {error && <div className="manage-error">{error}</div>}
      {note && <div className="dim" style={{ fontSize: 13 }}>{note}</div>}
      <footer>
        {workspace > 1 && current && (
          <button className="btn danger" disabled={busy} onClick={remove} onBlur={() => setConfirmRemove(false)}>
            {confirmRemove
              ? members.length
                ? tn(members.length, 'Remove it, moving {n} mate to 1?', 'Remove it, moving {n} mates to 1?')
                : t('Remove it?')
              : t('Remove workspace')}
          </button>
        )}
        <button className="btn primary" disabled={busy} onClick={save}>
          {busy ? t('Saving…') : current ? t('Save') : t('Create workspace')}
        </button>
      </footer>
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
  const open = () => void bridge.openMemory({ workspace }).catch((e) => setError(String((e as Error).message ?? e)))
  return (
    <div className="field cleanup">
      <span>{t('Project memory')}</span>
      <div className="cleanup-line">
        <span className="dim mono" title={path ?? undefined}>
          {path ? path.replace(/^\/Users\/[^/]+/, '~') : '…'}
        </span>
        <button type="button" className="btn" onClick={open}>
          {t('Open folder')}
        </button>
      </div>
      {error && <div className="manage-error">{error}</div>}
      <small className="dim">
        {t('What every mate working here knows about this project, one file per subject. Mates write the files and ttyl keeps the index; the folder’s git history keeps every old version.')}
      </small>
    </div>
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
      setError(String((e as Error).message ?? e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="field cleanup">
      <span>{t('Cleanup')}</span>
      <div className="cleanup-line">
        <span className="dim">{cleanupLine(view, Date.now())}</span>
        <button type="button" className="btn" disabled={busy} onClick={run}>
          {busy ? t('Cleaning…') : t('Clean up now')}
        </button>
      </div>
      {kept.length > 0 && (
        <ul className="kept-list" aria-label={t('Kept for you')}>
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
      {error && <div className="manage-error">{error}</div>}
      <small className="dim">
        {t('Once a day ttyl removes worktrees closed mates left behind and deletes their branches once every commit is pushed. Anything with unsaved or unpushed work is kept and listed here.')}
      </small>
    </div>
  )
}
