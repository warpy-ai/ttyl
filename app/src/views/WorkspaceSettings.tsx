// Workspace settings, in the panel above the input bar: where a
// workspace's mates work (a folder, git repositories), extra environment
// variables, and the context every mate in it reads first (docs/DESIGN.md,
// "Workspace settings"). Variable values are write-only: ttyld keeps them
// in a private file and only ever reports their names.

import { useEffect, useState } from 'react'
import type { Bridge } from '../lib/bridge.ts'
import { Glyph } from '../lib/glyphs.tsx'
import { label } from '../lib/store.ts'
import type { MateView, PutWorkspace, WorkspaceUpdate, WorkspaceView } from '../lib/types.ts'

interface Draft {
  name: string
  dir: string
  repos: string
  context: string
  /** New or changed values; null removes. */
  env: Record<string, string | null>
}

const toDraft = (w: WorkspaceView): Draft => ({
  name: w.name ?? '',
  dir: w.dir ?? '',
  repos: w.repos.join('\n'),
  context: w.context,
  env: {},
})

export function WorkspaceSettings({ bridge, workspace, setWorkspace }: { bridge: Bridge; workspace: number; setWorkspace(n: number): void }) {
  const [list, setList] = useState<WorkspaceView[]>([])
  const [mates, setMates] = useState<MateView[]>([])
  const [draft, setDraft] = useState<Draft | null>(null)
  const [newKey, setNewKey] = useState('')
  const [newValue, setNewValue] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [confirmRemove, setConfirmRemove] = useState(false)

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
    if (current) setDraft(toDraft(current))
    else bridge.api<WorkspaceView>('GET', `/v1/workspaces/${workspace}`).then((w) => setDraft(toDraft(w)), () => {})
  }, [workspace, current?.n])

  if (!draft) return <div className="manage-body" />
  const keys = [...new Set([...(current?.env_keys ?? []), ...Object.keys(draft.env)])]
    .filter((k) => draft.env[k] !== null)
    .sort()
  const members = mates.filter((c) => (c.workspace ?? 1) === workspace).sort((a, b) => a.number - b.number)
  const tabs = [...new Set([...list.map((w) => w.n), workspace])].sort((a, b) => a - b)
  const next = [1, 2, 3, 4, 5, 6, 7, 8, 9].find((n) => !tabs.includes(n))

  async function save() {
    if (!draft) return
    // A workspace not created yet saves even with nothing filled in: that
    // creates it, so it shows beside the bar.
    const fresh = !current
    const base: WorkspaceView = current ?? { n: workspace, name: null, dir: null, repos: [], context: '', env_keys: [], mates: [] }
    const body: PutWorkspace = {}
    if (draft.name !== (base.name ?? '')) body.name = draft.name
    if (draft.dir !== (base.dir ?? '')) body.dir = draft.dir
    const repos = draft.repos.split('\n').map((r) => r.trim()).filter(Boolean)
    if (repos.join('\n') !== base.repos.join('\n')) body.repos = repos
    if (draft.context !== base.context) body.context = draft.context
    const env = { ...draft.env }
    if (newKey.trim()) env[newKey.trim()] = newValue
    if (Object.keys(env).length) body.env = env
    if (!Object.keys(body).length && !fresh) return setNote('Nothing changed.')
    setBusy(true)
    setError(null)
    try {
      const out = await bridge.api<WorkspaceUpdate>('PUT', `/v1/workspaces/${workspace}`, body)
      setList((xs) => [...xs.filter((w) => w.n !== out.workspace.n), out.workspace].sort((a, b) => a.n - b.n))
      setDraft(toDraft(out.workspace))
      setNewKey('')
      setNewValue('')
      const name = (id: string) => {
        const c = mates.find((m) => m.id === id)
        return c ? label(c) : id
      }
      const parts = [fresh ? `Workspace ${workspace} created.` : 'Saved.']
      if (out.restarted.length) parts.push(`Restarted ${out.restarted.map(name).join(', ')} so the change applies.`)
      if (out.pending.length) parts.push(`${out.pending.map(name).join(', ')} pick${out.pending.length > 1 ? '' : 's'} it up on the next restart.`)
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
      <div className="ws-tabs" role="tablist" aria-label="Workspaces">
        {tabs.map((n) => {
          const w = list.find((x) => x.n === n)
          return (
            <button key={n} role="tab" aria-selected={n === workspace} className={n === workspace ? 'on' : ''} onClick={() => setWorkspace(n)}>
              <span className="mono">{n}</span>
              {w?.name && <span>{w.name}</span>}
            </button>
          )
        })}
        {next && (
          <button className="add" title="Settings for a new workspace; move mates into it from their icon" onClick={() => setWorkspace(next)}>
            +
          </button>
        )}
      </div>

      <div className="ws-members">
        {members.length ? (
          members.map((c) => (
            <span key={c.id} className="chip">
              <Glyph slot={c.slot} size={16} />
              {label(c)}
            </span>
          ))
        ) : (
          <span className="dim">No mates yet. Right-click a mate's icon to move it here.</span>
        )}
      </div>

      <label className="field">
        <span>Name</span>
        <input value={draft.name} maxLength={24} placeholder={`Workspace ${workspace}`} onChange={(e) => set({ name: e.target.value })} />
      </label>
      <label className="field">
        <span>Folder</span>
        <input className="mono" value={draft.dir} placeholder="~/code/app" onChange={(e) => set({ dir: e.target.value })} spellCheck={false} />
        <small className="dim">Mates run here. Empty: each mate works in its own folder.</small>
      </label>
      <label className="field">
        <span>Git repositories</span>
        <textarea className="mono" rows={2} value={draft.repos} placeholder="~/code/app (one per line)" onChange={(e) => set({ repos: e.target.value })} spellCheck={false} />
        <small className="dim">Each mate gets its own worktree of every one, so they never step on each other or on your checkout.</small>
      </label>
      <label className="field">
        <span>Context</span>
        <textarea rows={6} value={draft.context} placeholder="What this workspace is about, conventions, where things live…" onChange={(e) => set({ context: e.target.value })} />
        <small className="dim">Every mate here reads this first, and again when it changes.</small>
      </label>

      <div className="field">
        <span>Environment</span>
        <ul className="ws-env">
          {keys.map((k) => (
            <li key={k}>
              <span className="mono">{k}</span>
              {draft.env[k] !== undefined ? (
                <span className="dim">changed</span>
              ) : (
                <input
                  className="mono"
                  type="password"
                  placeholder="••••••  (type to replace)"
                  onChange={(e) => set({ env: { ...draft.env, [k]: e.target.value } })}
                />
              )}
              <button className="icon" aria-label={`Remove ${k}`} title="Remove" onClick={() => set({ env: { ...draft.env, [k]: null } })}>
                ×
              </button>
            </li>
          ))}
          <li>
            <input className="mono" value={newKey} placeholder="NEW_VARIABLE" onChange={(e) => setNewKey(e.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, '_'))} spellCheck={false} />
            <input className="mono" type="password" value={newValue} placeholder="value" onChange={(e) => setNewValue(e.target.value)} />
          </li>
        </ul>
        <small className="dim">Kept in a private file on this Mac; ttyl never shows a value again. Claude sign-in variables aren't allowed.</small>
      </div>

      {error && <div className="manage-error">{error}</div>}
      {note && <div className="dim" style={{ fontSize: 13 }}>{note}</div>}
      <footer>
        {workspace > 1 && current && (
          <button className="btn danger" disabled={busy} onClick={remove} onBlur={() => setConfirmRemove(false)}>
            {confirmRemove ? `Remove it${members.length ? `, moving ${members.length} mate${members.length > 1 ? 's' : ''} to 1` : ''}?` : 'Remove workspace'}
          </button>
        )}
        <button className="btn primary" disabled={busy} onClick={save}>
          {busy ? 'Saving…' : current ? 'Save' : 'Create workspace'}
        </button>
      </footer>
    </div>
  )
}
