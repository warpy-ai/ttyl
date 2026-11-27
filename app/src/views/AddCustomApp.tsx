// "Add custom app" in the Apps tab: any MCP server that isn't in the list,
// by its address, by the command that starts it, or by pasting what its
// docs show (docs/SPEC.md, "Integrations"). Keys go to ttyld, which keeps
// them in the macOS Keychain.

import { useState } from 'react'
import type { Bridge } from '../lib/bridge.ts'
import { SHARED } from '../lib/apps.ts'
import { type CustomMode, type CustomServer, formProblem, parseServers, toRequest } from '../lib/custom-apps.ts'
import type { ConnectStarted, IntegrationView } from '../lib/types.ts'
import { WhoPicker } from '../components/WhoPicker.tsx'

const errText = (e: unknown) => String((e as Error).message ?? e)

const EMPTY: CustomServer = { name: '', url: '', command: '', signIn: 'auto', keys: [] }

const MODES: { id: CustomMode; label: string }[] = [
  { id: 'url', label: 'Server address' },
  { id: 'command', label: 'Command' },
  { id: 'paste', label: 'Paste config' },
]

function KeyRows({
  mode,
  keys,
  setKeys,
}: {
  mode: 'url' | 'command'
  keys: CustomServer['keys']
  setKeys: (k: CustomServer['keys']) => void
}) {
  const what = mode === 'url' ? 'header' : 'variable'
  const set = (i: number, part: 'name' | 'value', v: string) => setKeys(keys.map((k, j) => (j === i ? { ...k, [part]: v } : k)))
  return (
    <div className="custom-keys">
      {keys.map((k, i) => (
        <div key={i} className="custom-key">
          <input
            value={k.name}
            onChange={(e) => set(i, 'name', e.target.value)}
            placeholder={mode === 'url' ? 'Authorization' : 'API_KEY'}
            aria-label={`${what} ${i + 1} name`}
            spellCheck={false}
            className="mono"
          />
          <input
            type="password"
            value={k.value}
            onChange={(e) => set(i, 'value', e.target.value)}
            placeholder={mode === 'url' ? 'Bearer sk-…' : 'Paste the value'}
            aria-label={`${what} ${i + 1} value`}
            autoComplete="off"
            className={`mono${!k.value.trim() && k.name.trim() ? ' missing' : ''}`}
          />
          <button type="button" className="btn link" onClick={() => setKeys(keys.filter((_, j) => j !== i))} aria-label={`Remove ${what} ${i + 1}`}>
            ✕
          </button>
        </div>
      ))}
      <button type="button" className="btn link add-key" onClick={() => setKeys([...keys, { name: '', value: '' }])}>
        + Add {what}
      </button>
    </div>
  )
}

export function AddCustomSheet({
  bridge,
  profiles,
  onBack,
  onAdded,
}: {
  bridge: Bridge
  profiles: string[]
  onBack(): void
  onAdded(app: IntegrationView): void
}) {
  const [mode, setMode] = useState<CustomMode>('url')
  const [form, setForm] = useState<CustomServer>(EMPTY)
  const [pasted, setPasted] = useState('')
  const [found, setFound] = useState<CustomServer[] | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const [who, setWho] = useState<string[] | undefined>(undefined)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const kind: 'url' | 'command' = mode === 'command' ? 'command' : 'url'
  const set = (patch: Partial<CustomServer>) => setForm((f) => ({ ...f, ...patch }))

  const use = (s: CustomServer) => {
    setForm({ ...EMPTY, ...s })
    setMode(s.command ? 'command' : 'url')
    setFound(null)
    const missing = s.keys.filter((k) => !k.value.trim()).map((k) => k.name)
    setNote(
      missing.length
        ? `Read ${s.name || 'the server'}. Fill in ${missing.join(' and ')} before adding it.`
        : `Read ${s.name || 'the server'}. Check it, then add it.`,
    )
  }

  const read = () => {
    setError(null)
    const r = parseServers(pasted)
    if (typeof r === 'string') setError(r)
    else if (r.length === 1) use(r[0]!)
    else setFound(r)
  }

  const add = async () => {
    const problem = formProblem(form, kind)
    if (problem) {
      setError(problem)
      return
    }
    setError(null)
    setBusy(true)
    try {
      const app = await bridge.api<IntegrationView>('POST', '/v1/custom-apps', toRequest(form, kind, who))
      if (app.sign_in === 'browser') {
        const r = await bridge.api<ConnectStarted>('POST', `/v1/integrations/${app.id}/connect`, {
          profile: SHARED,
          ...(who ? { profiles: who } : {}),
        })
        if (!r.done) await bridge.openUrl(r.auth_url)
      }
      onAdded(app)
    } catch (e) {
      setError(errText(e))
    } finally {
      setBusy(false)
    }
  }

  const signIn = (v: CustomServer['signIn']) =>
    set({ signIn: v, keys: v === 'key' && form.keys.length === 0 ? [{ name: kind === 'url' ? 'Authorization' : '', value: '' }] : form.keys })

  return (
    <form
      className="app-sheet custom-sheet"
      onSubmit={(e) => {
        e.preventDefault()
        if (mode === 'paste') read()
        else void add()
      }}
    >
      <button type="button" className="btn link back" onClick={onBack}>
        ‹ All apps
      </button>
      <div className="app-sheet-head">
        <span className="app-tile big custom-tile" aria-hidden="true">
          +
        </span>
        <div className="tx">
          <h3>Add an app of your own</h3>
          <div className="dim">Any MCP server works: one on the web, or one that runs on this Mac.</div>
        </div>
      </div>
      <div className="seg wide" role="tablist" aria-label="How to add it">
        {MODES.map((m) => (
          <button
            key={m.id}
            type="button"
            role="tab"
            aria-selected={mode === m.id}
            className={mode === m.id ? 'on' : ''}
            onClick={() => {
              if (m.id !== 'paste' && m.id !== kind) {
                // Headers and variables don't carry over between the two.
                setForm((f) => ({ ...f, signIn: m.id === 'url' ? 'auto' : 'none', keys: [] }))
              }
              setMode(m.id)
              setError(null)
              if (m.id !== 'paste') setNote(null)
            }}
          >
            {m.label}
          </button>
        ))}
      </div>

      {mode === 'paste' ? (
        <>
          <label className="custom-field">
            <span>What the app’s docs show</span>
            <textarea
              className="mono"
              rows={7}
              value={pasted}
              onChange={(e) => setPasted(e.target.value)}
              placeholder={'{\n  "mcpServers": {\n    "acme": { "url": "https://mcp.acme.com/mcp" }\n  }\n}\n\nor: claude mcp add --transport http acme https://mcp.acme.com/mcp'}
              spellCheck={false}
              aria-label="Pasted config"
            />
            <small className="dim">
              An <code>mcpServers</code> block from Claude or Cursor, VS Code’s <code>servers</code>, Zed’s{' '}
              <code>context_servers</code>, or a <code>claude mcp add</code> line.
            </small>
          </label>
          {found && (
            <div className="custom-found" aria-label="Servers found">
              <span className="dim">That has {found.length} servers. Pick one:</span>
              {found.map((s) => (
                <button key={s.name} type="button" className="chip" onClick={() => use(s)}>
                  {s.name}
                </button>
              ))}
            </div>
          )}
        </>
      ) : (
        <>
          {note && <div className="key-hint">{note}</div>}
          <label className="custom-field">
            <span>Name</span>
            <input value={form.name} onChange={(e) => set({ name: e.target.value })} placeholder="Team wiki" maxLength={40} />
          </label>
          {kind === 'url' ? (
            <>
              <label className="custom-field">
                <span>Server address</span>
                <input
                  className="mono"
                  value={form.url ?? ''}
                  onChange={(e) => set({ url: e.target.value })}
                  placeholder="https://mcp.example.com/mcp"
                  spellCheck={false}
                  inputMode="url"
                />
              </label>
              <fieldset className="custom-signin">
                <legend>Sign-in</legend>
                {(
                  [
                    ['auto', 'Find out', 'ttyl asks the server when you add it'],
                    ['browser', 'In the browser', 'You sign in once; tokens stay in the Keychain'],
                    ['key', 'API key', 'A header with your key, sent with every request'],
                    ['none', 'None', 'An open server'],
                  ] as const
                ).map(([id, label, hint]) => (
                  <label key={id} className={`app-opt${form.signIn === id ? ' on' : ''}`}>
                    <input type="radio" name="custom-signin" checked={form.signIn === id} onChange={() => signIn(id)} />
                    <span>
                      <span>{label}</span>
                      <small className="dim">{hint}</small>
                    </span>
                  </label>
                ))}
              </fieldset>
            </>
          ) : (
            <>
              <label className="custom-field">
                <span>Command</span>
                <input
                  className="mono"
                  value={form.command ?? ''}
                  onChange={(e) => set({ command: e.target.value })}
                  placeholder="npx -y @acme/mcp-server"
                  spellCheck={false}
                />
                <small className="dim">Runs on this Mac each time a mate starts. Quote a path with spaces.</small>
              </label>
              <label className="custom-check">
                <input type="checkbox" checked={form.signIn === 'key'} onChange={(e) => signIn(e.target.checked ? 'key' : 'none')} />
                <span>It needs a key or other environment variables</span>
              </label>
            </>
          )}
          {form.signIn === 'key' && (
            <>
              <KeyRows mode={kind} keys={form.keys} setKeys={(keys) => set({ keys })} />
              <small className="dim">Kept in your macOS Keychain. ttyl hands it to the server, never to a file.</small>
            </>
          )}
          <WhoPicker id="custom" profiles={profiles} who={who} setWho={(w) => {
              if (!w || w.length) setWho(w)
            }} busy={busy} />
        </>
      )}
      {error && <div className="manage-error">{error}</div>}
      <footer>
        <small className="dim">
          Only add servers you trust: a mate can call any tool they offer, after you approve it.
        </small>
        <span style={{ flex: 1 }} />
        {mode === 'paste' ? (
          <button type="submit" className="btn primary" disabled={!pasted.trim()}>
            Read it
          </button>
        ) : (
          <button type="submit" className="btn primary" disabled={busy}>
            {busy ? 'Adding…' : form.signIn === 'browser' ? 'Add and sign in' : 'Add'}
          </button>
        )}
      </footer>
    </form>
  )
}
