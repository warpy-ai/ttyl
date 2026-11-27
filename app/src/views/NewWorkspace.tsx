// The form `/workspace create` opens above the input bar: every workspace
// setting in one go (docs/DESIGN.md, "New workspace"). The full settings
// panel edits them later.

import { useEffect, useState } from 'react'
import type { Bridge } from '../lib/bridge.ts'
import type { ClonedRepo, FactoryView, PutWorkspace, WorkspaceUpdate } from '../lib/types.ts'
import { rowsToEnv, sourcesOf, type EnvRow, type RepoChoice } from '../lib/workspace-form.ts'
import { EnvEditor, FolderField, RepoPicker, useFolderInfo } from './WorkspaceFields.tsx'
import { t } from '../lib/i18n/index.ts'

/**
 * Local paths for the chosen repositories, cloning the GitHub ones first
 * (into `~/ttyl/repos/<owner>/<name>`, or reusing a clone already there).
 */
export async function resolveRepos(bridge: Bridge, repos: RepoChoice[], progress: (msg: string) => void): Promise<string[]> {
  const out: string[] = []
  for (const r of repos) {
    // Sources go to ttyld as they are (sourcesOf).
    if (r.kind === 'source') continue
    if (r.kind === 'local') {
      out.push(r.path)
      continue
    }
    progress(t('Cloning {repo}…', { repo: r.full_name }))
    const c = await bridge.api<ClonedRepo>('POST', '/v1/github/clone', { full_name: r.full_name })
    out.push(c.path)
  }
  return out
}

export function NewWorkspace({ bridge, n, name: initial, onDone }: { bridge: Bridge; n: number; name?: string; onDone(created: number | null): void }) {
  const [name, setName] = useState(initial ?? '')
  const [dir, setDir] = useState('')
  const [repos, setRepos] = useState<RepoChoice[]>([])
  const [context, setContext] = useState('')
  const [env, setEnv] = useState<EnvRow[]>([])
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const info = useFolderInfo(bridge, dir)
  // Set up the coding team (pm, eng, review) on this workspace's repository.
  const [withTeam, setWithTeam] = useState(false)
  const [teamRepo, setTeamRepo] = useState<string | null>(null)
  useEffect(() => {
    bridge.api<FactoryView>('GET', '/v1/factory').then((f) => setTeamRepo(f.repo), () => setTeamRepo(null))
  }, [bridge])
  const first = repos.find((r) => r.kind !== 'source')
  // With only sources, the team works on the first ticked repository in them.
  const fromSource = repos
    .flatMap((r) => (r.kind === 'source' ? (r.found?.repos ?? []).filter((x) => !r.excluded.includes(x.path)) : []))
    .at(0)?.path
  const teamTarget = first ? (first.kind === 'github' ? first.full_name : first.kind === 'local' ? first.path : null) : (fromSource ?? (info?.git ? dir.trim() : null))

  async function create() {
    if (busy) return
    const vars = rowsToEnv(env)
    if (vars.error) return setError(vars.error)
    setBusy(t('Creating…'))
    setError(null)
    try {
      const paths = await resolveRepos(bridge, repos, setBusy)
      setBusy(t('Creating…'))
      const body: PutWorkspace = {
        name: name.trim(),
        dir: dir.trim(),
        repos: paths,
        sources: sourcesOf(repos),
        context,
        ...(Object.keys(vars.env).length ? { env: vars.env } : {}),
      }
      await bridge.api<WorkspaceUpdate>('PUT', `/v1/workspaces/${n}`, body)
      const repo = paths[0] ?? fromSource ?? (info?.git ? dir.trim() : null)
      if (withTeam && repo) {
        setBusy(t('Setting up the team…'))
        await bridge.api<FactoryView>('POST', '/v1/factory', { repo })
      }
      onDone(n)
    } catch (e) {
      setError(String((e as Error).message ?? e))
    } finally {
      setBusy(null)
    }
  }

  return (
    <form
      className="new-ws glass"
      aria-label={t('New workspace {n}', { n })}
      onSubmit={(e) => {
        e.preventDefault()
        void create()
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !e.defaultPrevented) {
          e.preventDefault()
          onDone(null)
        }
        if (e.key === 'Enter' && e.metaKey) {
          e.preventDefault()
          void create()
        }
      }}
    >
      <header>
        <span className="mono num">{n}</span>
        <b>{t('New workspace')}</b>
        <span className="dim">{t('⌘⏎ to create · Esc to cancel')}</span>
      </header>
      <div className="grid">
        <label>
          <span>{t('Name')}</span>
          <input autoFocus value={name} maxLength={24} placeholder={t('Workspace {n}', { n })} onChange={(e) => setName(e.target.value)} />
        </label>
        <div className="field">
          <span>{t('Folder')}</span>
          <FolderField bridge={bridge} value={dir} onChange={setDir} info={info} />
        </div>
        <div className="field wide">
          <span>{t('Git repositories')}</span>
          <RepoPicker bridge={bridge} value={repos} onChange={setRepos} folder={dir} folderInfo={info} />
        </div>
        <div className="field wide">
          <span>{t('Environment')}</span>
          <EnvEditor bridge={bridge} rows={env} onChange={setEnv} folder={dir} folderInfo={info} />
        </div>
        <label className="wide">
          <span>{t('Context')}</span>
          <textarea rows={2} value={context} placeholder={t('What this workspace is about, conventions, where things live…')} onChange={(e) => setContext(e.target.value)} />
        </label>
      </div>
      {error && <div className="manage-error">{error}</div>}
      <footer>
        <label className="team-check" title={teamTarget ? undefined : t('Add a git repository first')}>
          <input type="checkbox" checked={withTeam && !!teamTarget} disabled={!teamTarget} onChange={(e) => setWithTeam(e.target.checked)} />
          <span>
            {t('Set up a coding team here')}
            <small className="dim">
              {!teamTarget
                ? t('pm, eng and review, once there is a repository')
                : teamRepo && teamRepo !== teamTarget
                  ? t('pm, eng and review move here from {repo}', { repo: teamRepo.split('/').pop() ?? teamRepo })
                  : t('pm, eng and review work in this repository')}
            </small>
          </span>
        </label>
        <button type="button" className="btn" onClick={() => onDone(null)}>
          {t('Cancel')}
        </button>
        <button type="submit" className="btn primary" disabled={!!busy}>
          {busy ?? t('Create workspace')}
        </button>
      </footer>
    </form>
  )
}
