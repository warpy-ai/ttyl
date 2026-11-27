// The parts of the workspace form and workspace settings that need more
// than a text box (docs/DESIGN.md, "New workspace"): a folder with the
// macOS picker, repositories as chips with a searchable GitHub list, and
// environment variables as KEY / value rows that can be filled from the
// folder's `.env`.

import { useEffect, useMemo, useRef, useState } from 'react'
import { Check, Copy, Eye, EyeOff, FileInput, Folder, FolderOpen, Lock, Plus, Search, X } from 'lucide-react'
import type { Bridge, FolderInfo } from '../lib/bridge.ts'
import type { GithubRepo, GithubView } from '../lib/types.ts'
import {
  baseName,
  envKeyProblem,
  MAX_REPOS,
  mergeEnv,
  normalizeKey,
  parseDotenv,
  repoKey,
  searchRepos,
  type EnvRow,
  type RepoChoice,
} from '../lib/workspace-form.ts'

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
          aria-label="Folder"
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
          Choose…
        </button>
      </div>
      {missing && <small className="warn">No folder there yet.</small>}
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
  | { kind: 'this-folder'; path: string }
  | { kind: 'sign-in' }

/**
 * Repositories as chips plus a search box. The list under it searches the
 * repositories the ttyl GitHub App can see; a local checkout is added with
 * the folder picker or by typing its path.
 */
export function RepoPicker({
  bridge,
  value,
  onChange,
  folder,
  folderInfo,
  max = MAX_REPOS,
}: {
  bridge: Bridge
  value: RepoChoice[]
  onChange(next: RepoChoice[]): void
  /** The workspace folder: offered as a repository when it is a git checkout. */
  folder: string
  folderInfo: FolderInfo | null
  /** How many can be chosen; with 1 the chip is the whole answer. */
  max?: number
}) {
  const [gh, setGh] = useGithub(bridge)
  const [repos, setRepos] = useState<GithubRepo[] | null>(null)
  const [reposError, setReposError] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)
  const [copied, setCopied] = useState(false)
  const [busy, setBusy] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLUListElement>(null)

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
    const f = folder.trim()
    if (!q && f && folderInfo?.git && !chosen.has(`local:${f}`)) out.push({ kind: 'this-folder', path: f })
    if (!looksLikePath && repos) {
      for (const repo of searchRepos(repos, q, 40)) if (!chosen.has(`github:${repo.full_name}`)) out.push({ kind: 'repo', repo })
    }
    if (gh?.available && !signedIn && !gh.pending) out.push({ kind: 'sign-in' })
    out.push({ kind: 'folder' })
    return out
  }, [q, repos, folder, folderInfo?.git, value, gh?.available, signedIn, gh?.pending])
  useEffect(() => setActive(0), [q, open])
  useEffect(() => {
    listRef.current?.querySelector('[data-active="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [active])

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
      setGh(v)
      // Show the code first; GitHub opens from the card's button, so the
      // code is on screen (and on the clipboard) before the browser is.
      setCopied(false)
    } catch (e) {
      setReposError(String((e as Error).message ?? e))
    } finally {
      setBusy(false)
    }
  }

  async function pick(o: Option) {
    if (o.kind === 'repo') add({ kind: 'github', full_name: o.repo.full_name, private: o.repo.private })
    else if (o.kind === 'path' || o.kind === 'this-folder') add({ kind: 'local', path: o.path })
    else if (o.kind === 'sign-in') await signIn()
    else {
      const picked = await bridge.pickFolder(folder || undefined).catch(() => null)
      if (!picked) return
      const info = await bridge.inspectFolder(picked).catch(() => null)
      if (info && !info.git) return setReposError(`${picked} isn't a git checkout`)
      setReposError(null)
      add({ kind: 'local', path: picked })
    }
  }

  const label = (o: Option) => {
    switch (o.kind) {
      case 'repo':
        return (
          <>
            <GithubMark size={13} />
            <span className="name">{o.repo.full_name}</span>
            {o.repo.private && <Lock size={11} className="dim" aria-label="private" />}
            {o.repo.description && <span className="dim desc">{o.repo.description}</span>}
          </>
        )
      case 'path':
        return (
          <>
            <Folder size={13} />
            <span className="name mono">{o.path}</span>
            <span className="dim desc">local checkout</span>
          </>
        )
      case 'this-folder':
        return (
          <>
            <Folder size={13} />
            <span className="name">This folder's repository</span>
            <span className="dim desc mono">{o.path}</span>
          </>
        )
      case 'sign-in':
        return (
          <>
            <GithubMark size={13} />
            <span className="name">Sign in with GitHub to search your repositories</span>
          </>
        )
      case 'folder':
        return (
          <>
            <FolderOpen size={13} />
            <span className="name">Add a local repository…</span>
          </>
        )
    }
  }

  return (
    <div className="repo-picker" onBlur={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && setOpen(false)}>
      <div className="repo-box" onMouseDown={(e) => e.target === e.currentTarget && (e.preventDefault(), input.current?.focus())}>
        {value.map((r) => (
          <span key={repoKey(r)} className="repo-chip" title={r.kind === 'local' ? r.path : `github.com/${r.full_name}`}>
            {r.kind === 'github' ? <GithubMark size={12} /> : <Folder size={12} />}
            <span>{r.kind === 'github' ? r.full_name : baseName(r.path)}</span>
            {r.kind === 'github' && r.private && <Lock size={10} className="dim" aria-label="private" />}
            <button type="button" aria-label={`Remove ${r.kind === 'github' ? r.full_name : r.path}`} onClick={() => onChange(value.filter((x) => repoKey(x) !== repoKey(r)))}>
              <X size={11} />
            </button>
          </span>
        ))}
        <span className="repo-search" style={full && max === 1 ? { display: 'none' } : undefined}>
          {!value.length && <Search size={13} className="dim" aria-hidden />}
          <input
            ref={input}
            aria-label="Search repositories"
            role="combobox"
            aria-expanded={open}
            aria-controls="repo-options"
            className="mono"
            value={query}
            disabled={full}
            placeholder={full ? (max === 1 ? '' : `${max} at most`) : value.length ? 'Add another…' : signedIn ? 'Search your GitHub repositories, or type a path' : 'Pick a repository or type a path'}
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
              } else if (e.key === 'Enter' && !e.metaKey && open && options[active]) {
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

      {gh?.pending && (
        <div className="gh-device" role="status">
          <span className="gh-step dim">Your GitHub sign-in code</span>
          <span className="gh-code mono" aria-label={`Code ${gh.pending.user_code}`}>
            {gh.pending.user_code}
            <button
              type="button"
              className="icon"
              title="Copy the code"
              aria-label="Copy the code"
              onClick={async () => {
                await bridge.copyText(gh.pending!.user_code).then(() => setCopied(true), () => setCopied(false))
              }}
            >
              {copied ? <Check size={14} /> : <Copy size={14} />}
            </button>
          </span>
          <span className="gh-help dim">Paste it (⌘V) into the boxes on GitHub's "Authorize your device" page. This form fills in once GitHub says yes.</span>
          <span className="gh-actions">
            <button
              type="button"
              className="btn small primary"
              onClick={async () => {
                await bridge.copyText(gh.pending!.user_code).then(() => setCopied(true), () => {})
                await bridge.openUrl(gh.pending!.verification_uri)
              }}
            >
              <GithubMark size={12} />
              Copy code and open GitHub
            </button>
            <button type="button" className="link dim" onClick={() => bridge.api<GithubView>('DELETE', '/v1/github').then(setGh)}>
              Cancel
            </button>
          </span>
        </div>
      )}

      {open && !full && (
        <div className="repo-pop">
          <ul id="repo-options" role="listbox" ref={listRef}>
            {signedIn && !repos && !reposError && <li className="dim note">Loading your repositories…</li>}
            {signedIn && repos && !repos.length && (
              <li className="dim note">
                ttyl can't see any repositories yet.{' '}
                {gh?.install_url && (
                  <button type="button" className="link" onMouseDown={(e) => e.preventDefault()} onClick={() => bridge.openUrl(gh.install_url!)}>
                    Choose which ones on GitHub
                  </button>
                )}
              </li>
            )}
            {signedIn && repos && !!repos.length && q && !options.some((o) => o.kind === 'repo') && <li className="dim note">No repository matches "{q}".</li>}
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
              <span>
                Signed in as <b>{gh?.login}</b>
              </span>
              {gh?.install_url && (
                <button type="button" className="link" onMouseDown={(e) => e.preventDefault()} onClick={() => bridge.openUrl(gh.install_url!)}>
                  Change which repositories
                </button>
              )}
              <button type="button" className="link dim" onMouseDown={(e) => e.preventDefault()} onClick={() => bridge.api<GithubView>('DELETE', '/v1/github').then(setGh)}>
                Sign out
              </button>
            </footer>
          )}
        </div>
      )}
      {(reposError || gh?.error) && <small className="warn">{reposError ?? gh?.error}</small>}
      {busy && <small className="dim">Asking GitHub for a code…</small>}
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
}) {
  const [show, setShow] = useState(false)
  const [note, setNote] = useState<string | null>(null)
  const [menu, setMenu] = useState(false)
  const shown = rows.length ? rows : [{ key: '', value: '' }]
  const files = folderInfo?.env_files ?? []

  const set = (i: number, patch: Partial<EnvRow>) => onChange(shown.map((r, j) => (j === i ? { ...r, ...patch } : r)))
  const take = (incoming: EnvRow[], from: string) => {
    const { rows: next, skipped } = mergeEnv(shown, incoming)
    onChange(next.length ? next : [{ key: '', value: '' }])
    const added = incoming.length - skipped.length
    const replaced = incoming.filter((r) => existing.includes(r.key)).length
    const parts = [`${added} variable${added === 1 ? '' : 's'} from ${from}`]
    if (replaced) parts.push(`${replaced} replace${replaced === 1 ? 's' : ''} a saved one`)
    if (skipped.length) parts.push(`skipped ${skipped.join(', ')} (ttyl takes UPPER_SNAKE names and sets some itself)`)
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

  return (
    <div className="env-editor">
      <div className="env-tools">
        {files.length > 0 && (
          <span className="env-import">
            <button
              type="button"
              className="btn small"
              aria-expanded={menu}
              onClick={() => (files.length === 1 ? void importFile(files[0]!) : setMenu((m) => !m))}
              onBlur={(e) => !e.currentTarget.parentElement?.contains(e.relatedTarget as Node) && setMenu(false)}
            >
              <FileInput size={13} aria-hidden />
              Import {files.length === 1 ? files[0] : '.env'}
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
        <button type="button" className="icon" aria-pressed={show} title={show ? 'Hide values' : 'Show values'} aria-label={show ? 'Hide values' : 'Show values'} onClick={() => setShow((s) => !s)}>
          {show ? <EyeOff size={13} /> : <Eye size={13} />}
        </button>
      </div>
      <ul className="env-rows">
        {existing.map((k) => existingRow?.(k))}
        {shown.map((r, i) => {
          const problem = r.key ? envKeyProblem(r.key) : null
          return (
            <li key={i} className={problem ? 'bad' : ''}>
              <input
                className="mono key"
                aria-label="Variable name"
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
                  take(parsed, 'the clipboard')
                }}
              />
              <input
                className="mono value"
                aria-label={`Value of ${r.key || 'variable'}`}
                type={show ? 'text' : 'password'}
                value={r.value}
                placeholder="value"
                spellCheck={false}
                autoComplete="off"
                onChange={(e) => set(i, { value: e.target.value })}
              />
              <button
                type="button"
                className="icon"
                aria-label={`Remove ${r.key || 'row'}`}
                onClick={() => onChange(shown.filter((_, j) => j !== i))}
              >
                <X size={12} />
              </button>
            </li>
          )
        })}
      </ul>
      <div className="env-foot">
        <button type="button" className="link" onClick={() => onChange([...shown, { key: '', value: '' }])}>
          <Plus size={12} aria-hidden /> Add variable
        </button>
        <span className="dim">{note ?? 'Paste KEY=value lines into a name to add several.'}</span>
      </div>
    </div>
  )
}
