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
import { Page } from '../components/SettingsKit.tsx'
import { t, tx } from '../lib/i18n/index.ts'

const errText = (e: unknown) => String((e as Error).message ?? e)

const EMPTY: CustomServer = { name: '', url: '', command: '', signIn: 'auto', keys: [] }

const MODES: { id: CustomMode; label: string }[] = [
  { id: 'url', label: t('Server address') },
  { id: 'command', label: t('Command') },
  { id: 'paste', label: t('Paste config') },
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
  const url = mode === 'url'
  const set = (i: number, part: 'name' | 'value', v: string) => setKeys(keys.map((k, j) => (j === i ? { ...k, [part]: v } : k)))
  return (
    <div className="custom-keys">
      {keys.map((k, i) => (
        <div key={i} className="custom-key">
          <input
            value={k.name}
            onChange={(e) => set(i, 'name', e.target.value)}
            placeholder={mode === 'url' ? 'Authorization' : 'API_KEY'}
            aria-label={url ? t('header {n} name', { n: i + 1 }) : t('variable {n} name', { n: i + 1 })}
            spellCheck={false}
            className="mono"
          />
          <input
            type="password"
            value={k.value}
            onChange={(e) => set(i, 'value', e.target.value)}
            placeholder={mode === 'url' ? 'Bearer sk-…' : t('Paste the value')}
            aria-label={url ? t('header {n} value', { n: i + 1 }) : t('variable {n} value', { n: i + 1 })}
            autoComplete="off"
            className={`mono${!k.value.trim() && k.name.trim() ? ' missing' : ''}`}
          />
          <button type="button" className="btn link" onClick={() => setKeys(keys.filter((_, j) => j !== i))} aria-label={url ? t('Remove header {n}', { n: i + 1 }) : t('Remove variable {n}', { n: i + 1 })}>
            ✕
          </button>
        </div>
      ))}
      <button type="button" className="btn link add-key" onClick={() => setKeys([...keys, { name: '', value: '' }])}>
        {url ? t('+ Add header') : t('+ Add variable')}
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
        ? t('Read {name}. Fill in {keys} before adding it.', { name: s.name || t('the server'), keys: missing.join(t(' and ')) })
        : t('Read {name}. Check it, then add it.', { name: s.name || t('the server') }),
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
    <Page
      title={t('Add an app of your own')}
      actions={
        <button type="button" className="btn" onClick={onBack}>
          {t('‹ All apps')}
        </button>
      }
    >
      <p className="set-intro">{t('Any MCP server works: one on the web, or one that runs on this Mac.')}</p>
      <form
        className="set-card set-form custom-sheet"
        onSubmit={(e) => {
          e.preventDefault()
          if (mode === 'paste') read()
          else void add()
        }}
      >
        <div className="seg wide" role="tablist" aria-label={t('How to add it')}>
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
              <span>{t('What the app’s docs show')}</span>
              <textarea
                className="mono"
                rows={7}
                value={pasted}
                onChange={(e) => setPasted(e.target.value)}
                placeholder={`{\n  "mcpServers": {\n    "acme": { "url": "https://mcp.acme.com/mcp" }\n  }\n}\n\n${t('or:')} claude mcp add --transport http acme https://mcp.acme.com/mcp`}
                spellCheck={false}
                aria-label={t('Pasted config')}
              />
              <small className="dim">
                {tx('An {a} block from Claude or Cursor, VS Code’s {b}, Zed’s {c}, or a {d} line.', {
                  a: <code>mcpServers</code>,
                  b: <code>servers</code>,
                  c: <code>context_servers</code>,
                  d: <code>claude mcp add</code>,
                })}
              </small>
            </label>
            {found && (
              <div className="custom-found" aria-label={t('Servers found')}>
                <span className="dim">{t('That has {n} servers. Pick one:', { n: found.length })}</span>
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
              <span>{t('Name')}</span>
              <input value={form.name} onChange={(e) => set({ name: e.target.value })} placeholder={t('Team wiki')} maxLength={40} />
            </label>
            {kind === 'url' ? (
              <>
                <label className="custom-field">
                  <span>{t('Server address')}</span>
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
                  <legend>{t('Sign-in')}</legend>
                  {(
                    [
                      ['auto', t('Find out'), t('ttyl asks the server when you add it')],
                      ['browser', t('In the browser'), t('You sign in once; tokens stay in the Keychain')],
                      ['key', t('API key'), t('A header with your key, sent with every request')],
                      ['none', t('None'), t('An open server')],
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
                  <span>{t('Command')}</span>
                  <input
                    className="mono"
                    value={form.command ?? ''}
                    onChange={(e) => set({ command: e.target.value })}
                    placeholder="npx -y @acme/mcp-server"
                    spellCheck={false}
                  />
                  <small className="dim">{t('Runs on this Mac each time a mate starts. Quote a path with spaces.')}</small>
                </label>
                <label className="custom-check">
                  <input type="checkbox" checked={form.signIn === 'key'} onChange={(e) => signIn(e.target.checked ? 'key' : 'none')} />
                  <span>{t('It needs a key or other environment variables')}</span>
                </label>
              </>
            )}
            {form.signIn === 'key' && (
              <>
                <KeyRows mode={kind} keys={form.keys} setKeys={(keys) => set({ keys })} />
                <small className="dim">{t('Kept in your macOS Keychain. ttyl hands it to the server, never to a file.')}</small>
              </>
            )}
            <WhoPicker id="custom" profiles={profiles} who={who} setWho={(w) => {
                if (!w || w.length) setWho(w)
              }} busy={busy} />
          </>
        )}
        {error && <p className="set-error">{error}</p>}
        <div className="set-actions">
          <small className="set-note custom-trust">
            {t('Only add servers you trust: a mate can call any tool they offer, after you approve it.')}
          </small>
          {mode === 'paste' ? (
            <button type="submit" className="btn primary" disabled={!pasted.trim()}>
              {t('Read it')}
            </button>
          ) : (
            <button type="submit" className="btn primary" disabled={busy}>
              {busy ? t('Adding…') : form.signIn === 'browser' ? t('Add and sign in') : t('Add')}
            </button>
          )}
        </div>
      </form>
    </Page>
  )
}
