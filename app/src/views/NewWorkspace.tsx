// The form `/workspace create` opens above the input bar: every workspace
// setting in one go (docs/DESIGN.md, "New workspace"). The full settings
// panel edits them later.

import { useState } from 'react'
import type { Bridge } from '../lib/bridge.ts'
import type { ChatWith, ClonedRepo, FactoryView, PutWorkspace, WorkspaceUpdate } from '../lib/types.ts'
import { ChatWithChoice } from '../components/ChatWith.tsx'
import { rowsToEnv, sourcesOf, type EnvRow, type RepoChoice } from '../lib/workspace-form.ts'
import { EnvEditor, FolderField, RepoPicker, useFolderInfo } from './WorkspaceFields.tsx'
import { t } from '../lib/i18n/index.ts'
import { keyLabel, modDown } from '../lib/keys.ts'

/**
 * Local paths for the chosen repositories, cloning the GitHub ones first
 * (into `<folder>/<owner>/<name>`, the folder set in General, or reusing a
 * clone already there).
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

export function NewWorkspace({ bridge, name: initial, onDone }: { bridge: Bridge; name?: string; onDone(created: number | null): void }) {
  const [name, setName] = useState(initial ?? '')
  const [dir, setDir] = useState('')
  const [repos, setRepos] = useState<RepoChoice[]>([])
  // Off: mates work right in the directories.
  const [worktrees, setWorktrees] = useState(false)
  const [context, setContext] = useState('')
  // Mates and router by default (brief #644, open decision 7).
  const [chatWith, setChatWith] = useState<ChatWith>('mates')
  const [env, setEnv] = useState<EnvRow[]>([])
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const info = useFolderInfo(bridge, dir)
  // Set up the coding team (pm, eng, review) in this workspace: it works in
  // the workspace's repositories, each mate in its own worktree.
  const [withTeam, setWithTeam] = useState(false)
  const fromSource = repos.some((r) => r.kind === 'source' && (r.found?.repos ?? []).some((x) => !r.excluded.includes(x.path)))
  const teamReady = repos.some((r) => r.kind !== 'source') || fromSource || !!info?.git

  // The number ttyld picked, once the workspace exists, so a retry only
  // sets the team up.
  const [created, setCreated] = useState<number | null>(null)

  async function create() {
    if (busy) return
    const vars = rowsToEnv(env)
    if (vars.error) return setError(vars.error)
    setError(null)
    let n = created
    if (n == null) {
      setBusy(t('Creating…'))
      try {
        const paths = await resolveRepos(bridge, repos, setBusy)
        setBusy(t('Creating…'))
        const body: PutWorkspace = {
          name: name.trim(),
          dirs: [dir.trim(), ...paths].filter(Boolean),
          // The coding team turns worktrees on itself.
          worktrees: worktrees || (withTeam && teamReady),
          sources: sourcesOf(repos),
          context,
          chat_with: chatWith,
          // There is no router without Crew: Router only turns it on.
          ...(chatWith === 'router' ? { crew: true } : {}),
          ...(Object.keys(vars.env).length ? { env: vars.env } : {}),
        }
        // ttyld picks the number, never one used before.
        const out = await bridge.api<WorkspaceUpdate>('POST', '/v1/workspaces', body)
        n = out.workspace.n
        setCreated(n)
      } catch (e) {
        setBusy(null)
        return setError(String((e as Error).message ?? e))
      }
    }
    if (withTeam && teamReady) {
      setBusy(t('Setting up the team…'))
      try {
        await bridge.api<FactoryView>('POST', `/v1/workspaces/${n}/team`)
      } catch (e) {
        // The workspace is there; say so, and let the button retry the team.
        setBusy(null)
        return setError(t("Workspace {n} is created, but its coding team isn't set up: {error}", { n, error: String((e as Error).message ?? e) }))
      }
    }
    setBusy(null)
    onDone(n)
  }

  return (
    <form
      className="new-ws glass"
      aria-label={t('New workspace')}
      onSubmit={(e) => {
        e.preventDefault()
        void create()
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !e.defaultPrevented) {
          e.preventDefault()
          onDone(created)
        }
        if (e.key === 'Enter' && modDown(e)) {
          e.preventDefault()
          void create()
        }
      }}
    >
      <header>
        {created != null && <span className="mono num">{created}</span>}
        <div className="new-ws-title">
          <b>{t('New workspace')}</b>
          <span className="dim">{t('A folder, the mates that work in it, and how you talk to them.')}</span>
        </div>
      </header>
      <div className="grid">
        <label>
          <span>{t('Name')}</span>
          <input autoFocus value={name} maxLength={24} placeholder={dir.split('/').filter(Boolean).pop() ?? ''} onChange={(e) => setName(e.target.value)} />
        </label>
        <div className="field">
          <span>{t('Directory')}</span>
          <FolderField bridge={bridge} value={dir} onChange={setDir} info={info} />
        </div>
        <div className="field wide">
          <span>{t('More directories')}</span>
          <RepoPicker bridge={bridge} value={repos} onChange={setRepos} folder={dir} />
        </div>
        <div className="field wide">
          <span>{t('Environment')}</span>
          <EnvEditor bridge={bridge} rows={env} onChange={setEnv} folder={dir} folderInfo={info} />
        </div>
        <label className="wide">
          <span>{t('Context')}</span>
          <textarea rows={2} value={context} placeholder={t('What this workspace is about, conventions, where things live…')} onChange={(e) => setContext(e.target.value)} />
        </label>
        {withTeam && teamReady && (
          <div className="field wide">
            <span>{t('Crew')}</span>
            <span className="crew-line">{t('The router proposes the first mates from your recent sessions')}</span>
          </div>
        )}
        <div className="field wide">
          <span>{t('How do you want to talk to it?')}</span>
          <ChatWithChoice compact value={chatWith} onChange={setChatWith} />
          <small className="dim">
            {chatWith === 'router' ? t('Router only turns Crew on: the router needs it. You can change this later in Settings › Workspaces.') : t('You can change this later in Settings › Workspaces.')}
          </small>
        </div>
      </div>
      {error && <div className="manage-error">{error}</div>}
      <footer>
        <label className="team-check">
          <input type="checkbox" checked={worktrees || (withTeam && teamReady)} disabled={withTeam && teamReady} onChange={(e) => setWorktrees(e.target.checked)} />
          <span>
            {t('Each mate in its own git worktree')}
            <small className="dim">{t('Off: mates edit your directories directly')}</small>
          </span>
        </label>
        <label className="team-check" title={teamReady ? undefined : t('Add a git repository first')}>
          <input type="checkbox" checked={withTeam && teamReady} disabled={!teamReady} onChange={(e) => setWithTeam(e.target.checked)} />
          <span>
            {t('Set up a coding team here')}
            <small className="dim">{teamReady ? t('pm, eng and review start in this workspace') : t('pm, eng and review, once there is a repository')}</small>
          </span>
        </label>
        <button type="button" className="btn" onClick={() => onDone(created)}>
          {t('Cancel')}
        </button>
        <button type="submit" className="btn primary" disabled={!!busy} title={t('{key} to create · Esc to cancel', { key: keyLabel('Mod+Enter') })}>
          {busy ?? (created != null ? t('Set up the team') : t('Create workspace'))}
        </button>
      </footer>
    </form>
  )
}
