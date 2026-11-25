// The form `/workspace create` opens above the input bar: every workspace
// setting in one go (docs/DESIGN.md, "Slash commands"). The full settings
// panel edits them later.

import { useState } from 'react'
import type { Bridge } from '../lib/bridge.ts'
import type { PutWorkspace, WorkspaceUpdate } from '../lib/types.ts'

/** `KEY=value` lines into variables; bad lines come back as an error. */
export function parseEnvLines(text: string): { env: Record<string, string>; error?: string } {
  const env: Record<string, string> = {}
  for (const raw of text.split('\n')) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    const eq = line.indexOf('=')
    if (eq < 1) return { env, error: `"${line}" needs KEY=value` }
    env[line.slice(0, eq).trim()] = line.slice(eq + 1).trim()
  }
  return { env }
}

export function NewWorkspace({ bridge, n, name: initial, onDone }: { bridge: Bridge; n: number; name?: string; onDone(created: number | null): void }) {
  const [name, setName] = useState(initial ?? '')
  const [dir, setDir] = useState('')
  const [repos, setRepos] = useState('')
  const [context, setContext] = useState('')
  const [env, setEnv] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function create() {
    const vars = parseEnvLines(env)
    if (vars.error) return setError(vars.error)
    const body: PutWorkspace = {
      name: name.trim(),
      dir: dir.trim(),
      repos: repos.split('\n').map((r) => r.trim()).filter(Boolean),
      context,
      ...(Object.keys(vars.env).length ? { env: vars.env } : {}),
    }
    setBusy(true)
    setError(null)
    try {
      await bridge.api<WorkspaceUpdate>('PUT', `/v1/workspaces/${n}`, body)
      onDone(n)
    } catch (e) {
      setError(String((e as Error).message ?? e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <form
      className="new-ws glass"
      aria-label={`New workspace ${n}`}
      onSubmit={(e) => {
        e.preventDefault()
        void create()
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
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
        <b>New workspace</b>
        <span className="dim">⌘⏎ to create · Esc to cancel</span>
      </header>
      <div className="grid">
        <label>
          <span>Name</span>
          <input autoFocus value={name} maxLength={24} placeholder={`Workspace ${n}`} onChange={(e) => setName(e.target.value)} />
        </label>
        <label>
          <span>Folder</span>
          <input className="mono" value={dir} placeholder="~/code/app" spellCheck={false} onChange={(e) => setDir(e.target.value)} />
        </label>
        <label>
          <span>Git repositories</span>
          <textarea className="mono" rows={1} value={repos} placeholder="~/code/app (one per line)" spellCheck={false} onChange={(e) => setRepos(e.target.value)} />
        </label>
        <label>
          <span>Environment</span>
          <textarea className="mono" rows={1} value={env} placeholder="API_BASE=http://localhost:3000" spellCheck={false} onChange={(e) => setEnv(e.target.value)} />
        </label>
        <label className="wide">
          <span>Context</span>
          <textarea rows={2} value={context} placeholder="What this workspace is about, conventions, where things live…" onChange={(e) => setContext(e.target.value)} />
        </label>
      </div>
      {error && <div className="manage-error">{error}</div>}
      <footer>
        <button type="button" className="btn" onClick={() => onDone(null)}>
          Cancel
        </button>
        <button type="submit" className="btn primary" disabled={busy}>
          {busy ? 'Creating…' : 'Create workspace'}
        </button>
      </footer>
    </form>
  )
}
