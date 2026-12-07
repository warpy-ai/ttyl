// The parts of the workspace form and workspace settings that need more
// than a text box (docs/DESIGN.md, "New workspace"): a directory with the
// macOS picker, more directories as chips with a searchable GitHub list, and
// environment variables as KEY / value rows that can be filled from the
// folder's `.env`.

import { useEffect, useMemo, useRef, useState } from 'react'
import { Check, ChevronDown, ChevronRight, Copy, Eye, EyeOff, FileCode, FileInput, Folder, FolderOpen, FolderTree, Lock, Plus, Search, X } from 'lucide-react'
import type { Bridge, FolderInfo } from '../lib/bridge.ts'
import type { DetectedSource, GithubRepo, GithubView } from '../lib/types.ts'
import {
  baseName,
  choiceOf,
  envKeyProblem,
  MAX_REPOS,
  mergeEnv,
  normalizeKey,
  parseDotenv,
  repoKey,
  searchRepos,
  sourceCount,
  type EnvRow,
  type RepoChoice,
} from '../lib/workspace-form.ts'
import { t, tn, tx } from '../lib/i18n/index.ts'
import { keyLabel, modDown } from '../lib/keys.ts'

export function GithubMark({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="currentColor" aria-hidden>
      <path d="M8 0a8 8 0 0 0-2.53 15.59c.4.07.55-.17.55-.38v-1.34c-2.23.48-2.7-1.07-2.7-1.07-.36-.92-.89-1.17-.89-1.17-.73-.5.06-.49.06-.49.8.06 1.23.83 1.23.83.71 1.22 1.87.87 2.33.66.07-.52.28-.87.5-1.07-1.78-.2-3.65-.89-3.65-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82a7.6 7.6 0 0 1 4 0c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.28.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48v2.2c0 .21.15.46.55.38A8 8 0 0 0 8 0Z" />
    </svg>
  )
}

/** What a folder holds, refreshed as the path changes. */
export function useFolderInfo(bridge: Bridge, dir: string): FolderInfo | null {
  const [info, setInfo] = useState<FolderInfo | null>(null)
  useEffect(() => {
    const d = dir.trim()
    if (!d || !(d.startsWith('/') || d.startsWith('~'))) return setInfo(null)
    let live = true
    const t = setTimeout(() => {
      bridge.inspectFolder(d).then((i) => live && setInfo(i), () => live && setInfo(null))
    }, 200)
    return () => {
      live = false
      clearTimeout(t)
    }
  }, [bridge, dir])
  return info
}

export function FolderField({
  bridge,
  value,
  onChange,
  info,
  autoFocus,
}: {
  bridge: Bridge
  value: string
  onChange(dir: string): void
  info: FolderInfo | null
  autoFocus?: boolean
}) {
  const missing = value.trim() && info && !info.exists
  return (
    <div className="ws-folder">
      <div className="ws-input-row">
        <Folder size={14} className="dim" aria-hidden />
        <input
          className="mono"
          aria-label={t('Directory')}
          autoFocus={autoFocus}
          value={value}
          placeholder="~/code/app"
          spellCheck={false}
          onChange={(e) => onChange(e.target.value)}
        />
        <button
          type="button"
          className="btn small"
          onClick={async () => {
            const picked = await bridge.pickFolder(value || undefined).catch(() => null)
            if (picked) onChange(picked)
          }}
        >
          <FolderOpen size={13} aria-hidden />
          {t('Choose…')}
        </button>
      </div>
      {missing && <small className="warn">{t('No folder there yet.')}</small>}
    </div>
  )
}

/**
 * A GitHub device sign-in waiting for its code: the code, big, with copy
 * and a button that copies it and opens GitHub's "Authorize your device"
 * page. The code is on screen before the browser is.
 */
export function GithubDeviceCode({
  bridge,
  device,
  help,
  onCancel,
}: {
  bridge: Bridge
  device: NonNullable<GithubView['pending']>
  help: string
  onCancel(): void
}) {
  const [copied, setCopied] = useState(false)
  useEffect(() => setCopied(false), [device.user_code])
  return (
    <div className="gh-device" role="status">
      <span className="gh-step dim">{t('Your GitHub sign-in code')}</span>
      <span className="gh-code mono" aria-label={t('Code {code}', { code: device.user_code })}>
        {device.user_code}
        <button
          type="button"
          className="icon"
          title={t('Copy the code')}
          aria-label={t('Copy the code')}
          onClick={async () => {
            await bridge.copyText(device.user_code).then(() => setCopied(true), () => setCopied(false))
          }}
        >
          {copied ? <Check size={14} /> : <Copy size={14} />}
        </button>
      </span>
      <span className="gh-help dim">{help}</span>
      <span className="gh-actions">
        <button
          type="button"
          className="btn small primary"
          onClick={async () => {
            await bridge.copyText(device.user_code).then(() => setCopied(true), () => {})
            await bridge.openUrl(device.verification_uri)
          }}
        >
          <GithubMark size={12} />
          {t('Copy code and open GitHub')}
        </button>
        <button type="button" className="link dim" onClick={onCancel}>
          {t('Cancel')}
        </button>
      </span>
    </div>
  )
}

/** The GitHub sign-in, live. */
export function useGithub(bridge: Bridge): [GithubView | null, (v: GithubView) => void] {
  const [gh, setGh] = useState<GithubView | null>(null)
  useEffect(() => {
    bridge.api<GithubView>('GET', '/v1/github').then(setGh, () => setGh(null))
    return bridge.onEvent((ev) => {
      if (ev.type === 'github') setGh(ev.github)
    })
  }, [bridge])
  return [gh, setGh]
}

type Option =
  | { kind: 'repo'; repo: GithubRepo }
  | { kind: 'path'; path: string }
  | { kind: 'folder' }
  | { kind: 'workspace-file' }
  | { kind: 'sign-in' }

/** What a folder or `.code-workspace` file holds, from ttyld. */
const detect = (bridge: Bridge, path: string) => bridge.api<DetectedSource>('POST', '/v1/workspaces/detect', { path })

/**
 * More directories as chips plus a search box. The list under it searches
 * the repositories the ttyl GitHub App can see; a local folder, git or not,
 * is added with the folder picker or by typing its path. A folder of
 * checkouts or a `.code-workspace` file becomes one source chip, with a
 * checklist of the repositories it holds under the box.
 */
export function RepoPicker({
  bridge,
  value,
  onChange,
  folder,
  max = MAX_REPOS,
  stacked = false,
}: {
  bridge: Bridge
  value: RepoChoice[]
  onChange(next: RepoChoice[]): void
  /** The workspace's first directory: where the pickers open. */
  folder: string
  /** How many can be chosen; with 1 the chip is the whole answer. */
  max?: number
  /** Settings: each directory on a line of its own, and the search behind "Add a directory". */
  stacked?: boolean
}) {
  const [gh, setGh] = useGithub(bridge)
  const [repos, setRepos] = useState<GithubRepo[] | null>(null)
  const [reposError, setReposError] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState(false)
  const [adding, setAdding] = useState(false)
  const [active, setActive] = useState(0)
  const [busy, setBusy] = useState(false)
  const [expanded, setExpanded] = useState<string | null>(null)
  const input = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLUListElement>(null)
  useEffect(() => {
    if (adding) input.current?.focus()
  }, [adding])

  const signedIn = !!gh?.signed_in
  useEffect(() => {
    if (!signedIn) return setRepos(null)
    setReposError(null)
    bridge.api<GithubRepo[]>('GET', '/v1/github/repos').then(setRepos, (e) => setReposError(String((e as Error).message ?? e)))
  }, [bridge, signedIn])

  const chosen = new Set(value.map(repoKey))
  const full = value.length >= max
  const q = query.trim()
  const options = useMemo<Option[]>(() => {
    const out: Option[] = []
    const looksLikePath = q.startsWith('/') || q.startsWith('~')
    if (looksLikePath) out.push({ kind: 'path', path: q })
    if (!looksLikePath && repos) {
      for (const repo of searchRepos(repos, q, 40)) if (!chosen.has(`github:${repo.full_name}`)) out.push({ kind: 'repo', repo })
    }
    if (gh?.available && !signedIn && !gh.pending) out.push({ kind: 'sign-in' })
    out.push({ kind: 'folder' })
    out.push({ kind: 'workspace-file' })
    return out
  }, [q, repos, value, gh?.available, signedIn, gh?.pending])
  useEffect(() => setActive(0), [q, open])
  useEffect(() => {
    listRef.current?.querySelector('[data-active="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [active])

  // Sources saved earlier come back without what they hold: look it up.
  useEffect(() => {
    const missing = value.filter((c) => c.kind === 'source' && !c.found)
    if (!missing.length) return
    let live = true
    Promise.all(missing.map((c) => detect(bridge, (c as { path: string }).path).catch(() => null))).then((found) => {
      if (!live) return
      onChange(
        value.map((c) => {
          const i = missing.indexOf(c)
          return i >= 0 && c.kind === 'source' && found[i] ? { ...c, found: found[i]! } : c
        }),
      )
    })
    return () => {
      live = false
    }
  }, [bridge, value.map(repoKey).join('\n')])

  // A typed or picked path: a checkout, a folder of them, a
  // `.code-workspace`, or any other folder, taken as it is.
  async function addPath(path: string) {
    try {
      const d = await detect(bridge, path)
      setReposError(null)
      const c = choiceOf(d)
      add(c)
      if (c.kind === 'source') setExpanded(repoKey(c))
    } catch (e) {
      const info = await bridge.inspectFolder(path).catch(() => null)
      if (info?.exists) {
        setReposError(null)
        return add({ kind: 'local', path })
      }
      setReposError(String((e as Error).message ?? e))
    }
  }

  const add = (r: RepoChoice) => {
    if (full || chosen.has(repoKey(r))) return
    onChange([...value, r])
    setQuery('')
    input.current?.focus()
  }

  async function signIn() {
    setBusy(true)
    try {
      const v = await bridge.api<GithubView>('POST', '/v1/github/login')
      // Show the code first; GitHub opens from the card's button, so the
      // code is on screen (and on the clipboard) before the browser is.
      setGh(v)
    } catch (e) {
      setReposError(String((e as Error).message ?? e))
    } finally {
      setBusy(false)
    }
  }

  async function pick(o: Option) {
    if (o.kind === 'repo') add({ kind: 'github', full_name: o.repo.full_name, private: o.repo.private })
    else if (o.kind === 'path') await addPath(o.path)
    else if (o.kind === 'sign-in') await signIn()
    else if (o.kind === 'workspace-file') {
      const picked = await bridge.pickFile(folder || undefined, ['code-workspace']).catch(() => null)
      if (picked) await addPath(picked)
    } else {
      const picked = await bridge.pickFolder(folder || undefined).catch(() => null)
      if (picked) await addPath(picked)
    }
  }

  const label = (o: Option) => {
    switch (o.kind) {
      case 'repo':
        return (
          <>
            <GithubMark size={13} />
            <span className="name">{o.repo.full_name}</span>
            {o.repo.private && <Lock size={11} className="dim" aria-label={t('private')} />}
            {o.repo.description && <span className="dim desc">{o.repo.description}</span>}
          </>
        )
      case 'path':
        return (
          <>
            <Folder size={13} />
            <span className="name mono">{o.path}</span>
            <span className="dim desc">{o.path.endsWith('.code-workspace') ? t('workspace file') : t('checkout or folder of checkouts')}</span>
          </>
        )
      case 'sign-in':
        return (
          <>
            <GithubMark size={13} />
            <span className="name">{t('Sign in with GitHub to search your repositories')}</span>
          </>
        )
      case 'folder':
        return (
          <>
            <FolderOpen size={13} />
            <span className="name">{t('Add a folder…')}</span>
          </>
        )
      case 'workspace-file':
        return (
          <>
            <FileCode size={13} />
            <span className="name">{t('Add a .code-workspace file…')}</span>
          </>
        )
    }
  }

  const remove = (r: RepoChoice) => onChange(value.filter((x) => repoKey(x) !== repoKey(r)))
  const searching = !stacked || adding
  const sourceLists = value.map((c) =>
    c.kind === 'source' && expanded === repoKey(c) ? (
      <SourceList key={repoKey(c)} choice={c} onChange={(next) => onChange(value.map((x) => (repoKey(x) === repoKey(c) ? next : x)))} />
    ) : null,
  )
  return (
    <div
      className={`repo-picker${stacked ? ' stacked' : ''}`}
      onBlur={(e) => {
        if (e.currentTarget.contains(e.relatedTarget as Node)) return
        setOpen(false)
        if (!query) setAdding(false)
      }}
    >
      {stacked &&
        value.map((r) => {
          const key = repoKey(r)
          const count = r.kind === 'source' ? sourceCount(r) : null
          return (
            <span key={key} className="set-fld mono repo-line" title={r.kind === 'github' ? `github.com/${r.full_name}` : r.path}>
              {r.kind === 'github' && <GithubMark size={12} />}
              <span className="repo-line-name">{r.kind === 'github' ? r.full_name : r.path.replace(/^\/Users\/[^/]+/, '~')}</span>
              {r.kind === 'source' && (
                <button type="button" className="repo-line-more" aria-expanded={expanded === key} onClick={() => setExpanded(expanded === key ? null : key)}>
                  {count ? (count.on === count.all ? t('{n} repos', { n: count.all }) : t('{on} of {n} repos', { on: count.on, n: count.all })) : '…'}
                  {expanded === key ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                </button>
              )}
              <button type="button" className="repo-line-x" aria-label={t('Remove {name}', { name: r.kind === 'github' ? r.full_name : r.path })} onClick={() => remove(r)}>
                <X size={12} />
              </button>
            </span>
          )
        })}
      {stacked && sourceLists}
      {searching && (
      <div className="repo-box" onMouseDown={(e) => e.target === e.currentTarget && (e.preventDefault(), input.current?.focus())}>
        {!stacked && value.map((r) => {
          const key = repoKey(r)
          const count = r.kind === 'source' ? sourceCount(r) : null
          return (
            <span key={key} className={`repo-chip${r.kind === 'source' ? ' source' : ''}`} title={r.kind === 'github' ? `github.com/${r.full_name}` : r.path}>
              {r.kind === 'github' ? <GithubMark size={12} /> : r.kind === 'local' ? <Folder size={12} /> : r.source === 'code_workspace' ? <FileCode size={12} /> : <FolderTree size={12} />}
              {r.kind === 'source' ? (
                <button type="button" className="chip-toggle" aria-expanded={expanded === key} onClick={() => setExpanded(expanded === key ? null : key)}>
                  <span>{baseName(r.path).replace(/\.code-workspace$/, '')}</span>
                  <span className="dim">{count ? (count.on === count.all ? t('{n} repos', { n: count.all }) : t('{on} of {n} repos', { on: count.on, n: count.all })) : '…'}</span>
                  {expanded === key ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
                </button>
              ) : (
                <span>{r.kind === 'github' ? r.full_name : baseName(r.path)}</span>
              )}
              {r.kind === 'github' && r.private && <Lock size={10} className="dim" aria-label={t('private')} />}
              <button type="button" aria-label={t('Remove {name}', { name: r.kind === 'github' ? r.full_name : r.path })} onClick={() => onChange(value.filter((x) => repoKey(x) !== key))}>
                <X size={11} />
              </button>
            </span>
          )
        })}
        <span className="repo-search" style={full && max === 1 ? { display: 'none' } : undefined}>
          {!value.length && <Search size={13} className="dim" aria-hidden />}
          <input
            ref={input}
            aria-label={t('Search repositories')}
            role="combobox"
            aria-expanded={open}
            aria-controls="repo-options"
            className="mono"
            value={query}
            disabled={full}
            placeholder={full ? (max === 1 ? '' : t('{n} at most', { n: max })) : value.length ? t('Add another…') : signedIn ? t('Search your GitHub repositories, or type a path') : t('Pick a folder or type a path')}
            spellCheck={false}
            onFocus={() => setOpen(true)}
            onChange={(e) => {
              setQuery(e.target.value)
              setOpen(true)
            }}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault()
                setOpen(true)
                const d = e.key === 'ArrowDown' ? 1 : -1
                setActive((a) => (a + d + options.length) % options.length)
              } else if (e.key === 'Enter' && !modDown(e) && open && options[active]) {
                e.preventDefault()
                void pick(options[active]!)
              } else if (e.key === 'Escape' && open) {
                // Close the list, not the form.
                e.preventDefault()
                e.stopPropagation()
                setOpen(false)
              } else if (e.key === 'Backspace' && !query && value.length) {
                onChange(value.slice(0, -1))
              }
            }}
          />
        </span>
      </div>
      )}

      {gh?.pending && (
        <GithubDeviceCode
          bridge={bridge}
          device={gh.pending}
          help={t('Paste it ({key}) into the boxes on GitHub\'s "Authorize your device" page. This form fills in once GitHub says yes.', { key: keyLabel('Mod+V') })}
          onCancel={() => void bridge.api<GithubView>('DELETE', '/v1/github').then(setGh)}
        />
      )}

      {open && !full && (
        <div className="repo-pop">
          <ul id="repo-options" role="listbox" ref={listRef}>
            {signedIn && !repos && !reposError && <li className="dim note">{t('Loading your repositories…')}</li>}
            {signedIn && repos && !repos.length && (
              <li className="dim note">
                {t("ttyl can't see any repositories yet.")}{' '}
                {gh?.install_url && (
                  <button type="button" className="link" onMouseDown={(e) => e.preventDefault()} onClick={() => bridge.openUrl(gh.install_url!)}>
                    {t('Choose which ones on GitHub')}
                  </button>
                )}
              </li>
            )}
            {signedIn && repos && !!repos.length && q && !options.some((o) => o.kind === 'repo') && <li className="dim note">{t('No repository matches "{q}".', { q })}</li>}
            {options.map((o, i) => (
              <li
                key={o.kind === 'repo' ? o.repo.full_name : o.kind}
                role="option"
                aria-selected={i === active}
                data-active={i === active}
                className={i === active ? 'on' : ''}
                onMouseEnter={() => setActive(i)}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => void pick(o)}
              >
                {label(o)}
              </li>
            ))}
          </ul>
          {signedIn && (
            <footer>
              <GithubMark size={12} />
              <span>{tx('Signed in as {login}', { login: <b>{gh?.login}</b> })}</span>
              {gh?.install_url && (
                <button type="button" className="link" onMouseDown={(e) => e.preventDefault()} onClick={() => bridge.openUrl(gh.install_url!)}>
                  {t('Change which repositories')}
                </button>
              )}
              <button type="button" className="link dim" onMouseDown={(e) => e.preventDefault()} onClick={() => bridge.api<GithubView>('DELETE', '/v1/github').then(setGh)}>
                {t('Sign out')}
              </button>
            </footer>
          )}
        </div>
      )}
      {!stacked && sourceLists}
      {(reposError || gh?.error) && <small className="warn">{reposError ?? gh?.error}</small>}
      {busy && <small className="dim">{t('Asking GitHub for a code…')}</small>}
      {stacked && !adding && !full && (
        <button type="button" className="btn" onClick={() => setAdding(true)}>
          {t('Add a directory')}
        </button>
      )}
    </div>
  )
}

/**
 * The repositories a folder or `.code-workspace` holds, each with a box to
 * leave it out. Folders that aren't in git are listed as shared: the mates
 * edit them in place.
 */
function SourceList({ choice, onChange }: { choice: Extract<RepoChoice, { kind: 'source' }>; onChange(next: Extract<RepoChoice, { kind: 'source' }>): void }) {
  const found = choice.found
  if (!found) return <div className="source-list dim">{t('Looking in {path}…', { path: choice.path })}</div>
  const toggle = (path: string, on: boolean) =>
    onChange({ ...choice, excluded: on ? choice.excluded.filter((p) => p !== path) : [...choice.excluded, path] })
  const many = found.repos.length > 15
  return (
    <div className="source-list" role="group" aria-label={t('Repositories in {name}', { name: baseName(choice.path) })}>
      <small className="dim">
        {found.kind === 'code_workspace' ? t('From this workspace file.') : t('Checkouts in this folder, two levels deep.')}{' '}
        {t('Each mate gets its own worktree of every ticked one; one branch covers them all.')}
        {many && ` ${t("That is a lot of worktrees per mate: untick the ones they won't need.")}`}
      </small>
      <ul>
        {found.repos.map((r) => {
          const on = !choice.excluded.includes(r.path)
          return (
            <li key={r.path}>
              <label>
                <input type="checkbox" checked={on} onChange={(e) => toggle(r.path, e.target.checked)} />
                <span className="name">{r.label}</span>
                <span className="dim mono">{r.path}</span>
                {!!r.submodules.length && (
                  <span className="dim" title={r.submodules.join('\n')}>
                    {tn(r.submodules.length, '{n} submodule, pinned', '{n} submodules, pinned')}
                  </span>
                )}
              </label>
            </li>
          )
        })}
        {found.folders.map((f) => (
          <li key={f} className="shared">
            <Folder size={12} className="dim" aria-hidden />
            <span className="name">{baseName(f)}</span>
            <span className="dim">{t('not in git: shared, mates edit it in place')}</span>
          </li>
        ))}
      </ul>
    </div>
  )
}

/**
 * KEY / value rows. Pasting `KEY=value` lines into a name splits them into
 * rows; the folder's `.env` files can be imported in one go.
 */
export function EnvEditor({
  bridge,
  rows,
  onChange,
  folder,
  folderInfo,
  existing = [],
  existingRow,
  stacked = false,
}: {
  bridge: Bridge
  rows: EnvRow[]
  onChange(rows: EnvRow[]): void
  folder: string
  folderInfo: FolderInfo | null
  /** Saved names (settings): imports of these count as replacing them. */
  existing?: string[]
  /** Draws a saved variable above the new rows. */
  existingRow?: (key: string) => React.ReactNode
  /** Settings: no empty row until "Add a variable", and the tools under the list. */
  stacked?: boolean
}) {
  const [show, setShow] = useState(false)
  const [note, setNote] = useState<string | null>(null)
  const [menu, setMenu] = useState(false)
  const shown = rows.length || stacked ? rows : [{ key: '', value: '' }]
  const files = folderInfo?.env_files ?? []

  const set = (i: number, patch: Partial<EnvRow>) => onChange(shown.map((r, j) => (j === i ? { ...r, ...patch } : r)))
  const take = (incoming: EnvRow[], from: string) => {
    const { rows: next, skipped } = mergeEnv(shown, incoming)
    onChange(next.length ? next : [{ key: '', value: '' }])
    const added = incoming.length - skipped.length
    const replaced = incoming.filter((r) => existing.includes(r.key)).length
    const parts = [tn(added, '{n} variable from {from}', '{n} variables from {from}', { from })]
    if (replaced) parts.push(tn(replaced, '{n} replaces a saved one', '{n} replace a saved one'))
    if (skipped.length) parts.push(t('skipped {names} (ttyl takes UPPER_SNAKE names and sets some itself)', { names: skipped.join(', ') }))
    setNote(parts.join('; ') + '.')
  }

  async function importFile(name: string) {
    setMenu(false)
    try {
      take(parseDotenv(await bridge.readEnvFile(folder, name)), name)
    } catch (e) {
      setNote(String((e as Error).message ?? e))
    }
  }

  const add = () => onChange([...shown, { key: '', value: '' }])
  const tools = (
    <div className="env-tools">
      {stacked && (
        <button type="button" className="btn" onClick={add}>
          {t('Add a variable')}
        </button>
      )}
      {files.length > 0 && (
        <span className="env-import">
          <button
            type="button"
            className={stacked ? 'btn' : 'btn small'}
            aria-expanded={menu}
            onClick={() => (files.length === 1 ? void importFile(files[0]!) : setMenu((m) => !m))}
            onBlur={(e) => !e.currentTarget.parentElement?.contains(e.relatedTarget as Node) && setMenu(false)}
          >
            <FileInput size={13} aria-hidden />
            {t('Import {file}', { file: files.length === 1 ? files[0]! : '.env' })}
          </button>
          {menu && (
            <span className="env-menu glass" role="menu">
              {files.map((f) => (
                <button key={f} type="button" role="menuitem" className="mono" onClick={() => void importFile(f)}>
                  {f}
                </button>
              ))}
            </span>
          )}
        </span>
      )}
      {(!stacked || shown.length > 0) && (
        <button type="button" className="icon" aria-pressed={show} title={show ? t('Hide values') : t('Show values')} aria-label={show ? t('Hide values') : t('Show values')} onClick={() => setShow((s) => !s)}>
          {show ? <EyeOff size={13} /> : <Eye size={13} />}
        </button>
      )}
      {stacked && note && <span className="dim">{note}</span>}
    </div>
  )

  return (
    <div className={`env-editor${stacked ? ' stacked' : ''}`}>
      {!stacked && tools}
      <ul className="env-rows">
        {existing.map((k) => existingRow?.(k))}
        {shown.map((r, i) => {
          const problem = r.key ? envKeyProblem(r.key) : null
          return (
            <li key={i} className={problem ? 'bad' : ''}>
              <input
                className="mono key"
                aria-label={t('Variable name')}
                autoFocus={stacked && i === shown.length - 1 && !r.key}
                value={r.key}
                placeholder="KEY"
                spellCheck={false}
                title={problem ? `${r.key} ${problem}` : undefined}
                onChange={(e) => set(i, { key: normalizeKey(e.target.value) })}
                onPaste={(e) => {
                  const text = e.clipboardData.getData('text')
                  if (!text.includes('=')) return
                  const parsed = parseDotenv(text)
                  if (!parsed.length) return
                  e.preventDefault()
                  take(parsed, t('the clipboard'))
                }}
              />
              <input
                className="mono value"
                aria-label={r.key ? t('Value of {key}', { key: r.key }) : t('Value of the variable')}
                type={show ? 'text' : 'password'}
                value={r.value}
                placeholder={t('value')}
                spellCheck={false}
                autoComplete="off"
                onChange={(e) => set(i, { value: e.target.value })}
              />
              <button
                type="button"
                className="icon"
                aria-label={r.key ? t('Remove {name}', { name: r.key }) : t('Remove this row')}
                onClick={() => onChange(shown.filter((_, j) => j !== i))}
              >
                <X size={12} />
              </button>
            </li>
          )
        })}
      </ul>
      {stacked ? (
        tools
      ) : (
        <div className="env-foot">
          <button type="button" className="link" onClick={add}>
            <Plus size={12} aria-hidden /> {t('Add variable')}
          </button>
          <span className="dim">{note ?? t('Paste KEY=value lines into a name to add several.')}</span>
        </div>
      )}
    </div>
  )
}
