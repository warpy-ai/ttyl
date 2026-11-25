// Plugins: Claude Code plugins added to ttyl once and loaded by every mate
// in every workspace (docs/SPEC.md, "Plugins"). Their commands and skills
// show in the input bar's slash menu as /<plugin>:<name>.

import { useEffect, useState } from 'react'
import type { Bridge } from '../lib/bridge.ts'
import { pluginSummary } from '../lib/plugins.ts'
import type { PluginView } from '../lib/types.ts'

export function PluginsTab({ bridge }: { bridge: Bridge }) {
  const [items, setItems] = useState<PluginView[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [source, setSource] = useState('')
  const [pick, setPick] = useState('')
  const [adding, setAdding] = useState(false)
  const [confirm, setConfirm] = useState<string | null>(null)
  const [open, setOpen] = useState<string | null>(null)

  useEffect(() => {
    let live = true
    bridge
      .api<PluginView[]>('GET', '/v1/plugins')
      .then((x) => live && setItems(x))
      .catch((e) => live && setError(String((e as Error).message ?? e)))
    const off = bridge.onEvent((ev) => {
      if (ev && ev.type === 'plugins') setItems(ev.plugins)
    })
    return () => {
      live = false
      off()
    }
  }, [bridge])

  const add = async () => {
    setError(null)
    setAdding(true)
    try {
      const p = await bridge.api<PluginView>('POST', '/v1/plugins', {
        source: source.trim(),
        ...(pick.trim() ? { plugin: pick.trim() } : {}),
      })
      setItems((list) => [...(list ?? []).filter((x) => x.name !== p.name), p])
      setSource('')
      setPick('')
      setOpen(p.name)
    } catch (e) {
      const msg = String((e as Error).message ?? e)
      setError(msg)
    } finally {
      setAdding(false)
    }
  }

  const remove = async (name: string) => {
    setError(null)
    try {
      await bridge.api('DELETE', `/v1/plugins/${encodeURIComponent(name)}`)
      setItems((list) => (list ?? []).filter((x) => x.name !== name))
      setConfirm(null)
    } catch (e) {
      setError(String((e as Error).message ?? e))
    }
  }

  const marketplace = !!error && error.includes('marketplace')

  return (
    <div className="manage-body plugins-tab">
      <p className="dim intro">
        Add a Claude Code plugin once and every mate in every workspace can use it. Its commands and skills show in the
        slash menu as <span className="mono">/plugin:name</span>. Mates pick up changes on their next message.
      </p>
      <ul className="profiles plugins">
        {(items ?? []).map((p) => (
          <li key={p.name} className={open === p.name ? 'open' : ''}>
            <div className="main">
              <div className="line1">
                <button className="who link" onClick={() => setOpen(open === p.name ? null : p.name)}>
                  {p.name}
                </button>
                {p.version && <span className="dim mono">{p.version}</span>}
                <span className="dim">{pluginSummary(p)}</span>
              </div>
              {p.description && <div className="dim desc">{p.description}</div>}
              <div className="mono dim path" title={p.path}>
                {p.source}
              </div>
              {p.hooks && <div className="key-hint">This plugin has hooks: they run commands on your Mac.</div>}
              {open === p.name && p.commands.length > 0 && (
                <ul className="plugin-commands">
                  {p.commands.map((c) => (
                    <li key={c.name}>
                      <span className="mono">/{c.name}</span>
                      {c.argument_hint && <span className="mono dim"> {c.argument_hint}</span>}
                      <span className="dim">
                        {' '}
                        {c.kind === 'skill' ? 'skill' : 'command'}
                        {c.description ? ` · ${c.description}` : ''}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div className="row-actions">
              {confirm === p.name ? (
                <button className="btn danger" onClick={() => void remove(p.name)}>
                  Remove for all mates
                </button>
              ) : (
                <button className="btn" onClick={() => setConfirm(p.name)}>
                  Remove…
                </button>
              )}
            </div>
          </li>
        ))}
        {items && items.length === 0 && <li className="dim empty">No plugins yet.</li>}
      </ul>
      {error && <div className="manage-error">{error}</div>}
      <form
        className="new-profile new-plugin"
        onSubmit={(e) => {
          e.preventDefault()
          if (source.trim() && !adding) void add()
        }}
      >
        <input
          value={source}
          onChange={(e) => setSource(e.target.value)}
          placeholder="Folder, .zip, git URL or owner/repo"
          aria-label="Where the plugin is"
          spellCheck={false}
        />
        {(marketplace || pick) && (
          <input
            value={pick}
            onChange={(e) => setPick(e.target.value)}
            placeholder="Plugin name"
            aria-label="Which plugin from the marketplace"
            spellCheck={false}
          />
        )}
        <button className="btn primary" disabled={!source.trim() || adding}>
          {adding ? 'Adding…' : 'Add plugin'}
        </button>
      </form>
      <p className="dim fine">
        Plugins can run commands and start servers on your Mac. Only add ones you trust. You can also type{' '}
        <span className="mono">/plugin add …</span> in the input bar.
      </p>
    </div>
  )
}
