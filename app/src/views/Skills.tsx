// Skills: single SKILL.md skills and Claude Code plugins, in one tab
// (docs/SPEC.md, "Skills" and "Plugins"). The search box also takes a
// GitHub link, a folder, a .zip or owner/repo: ttyld shows what it found
// there before anything is saved.

import { useEffect, useMemo, useState } from 'react'
import type { Bridge } from '../lib/bridge.ts'
import { monogram, tileHue, whoText } from '../lib/apps.ts'
import { pluginSummary } from '../lib/plugins.ts'
import { groupListings, looksLikeSource, pluginLine, searchAdded, sourceText } from '../lib/skills.ts'
import type { PluginView, ProfileView, SkillListing, SkillPreview, SkillView } from '../lib/types.ts'
import { WhoPicker } from '../components/WhoPicker.tsx'
import { t, tx } from '../lib/i18n/index.ts'

const errText = (e: unknown) => String((e as Error).message ?? e)

export function SkillTile({ name, plugin }: { name: string; plugin?: boolean }) {
  return (
    <span
      className={`app-tile skill-tile${plugin ? ' plugin' : ''}`}
      style={{ background: `hsl(${tileHue(name)} 36% ${plugin ? 30 : 34}%)` }}
      aria-hidden="true"
    >
      {monogram(name.replace(/[-_.]/g, ' '))}
    </span>
  )
}

export function SkillsTab({ bridge }: { bridge: Bridge }) {
  const [skills, setSkills] = useState<SkillView[] | null>(null)
  const [plugins, setPlugins] = useState<PluginView[] | null>(null)
  const [catalog, setCatalog] = useState<SkillListing[]>([])
  const [profiles, setProfiles] = useState<string[]>([])
  const [query, setQuery] = useState('')
  const [error, setError] = useState<string | null>(null)

  const load = () => {
    bridge.api<SkillListing[]>('GET', '/v1/skills/catalog').then(setCatalog, () => {})
  }
  useEffect(() => {
    let live = true
    bridge.api<SkillView[]>('GET', '/v1/skills').then((x) => live && setSkills(x), (e) => live && setError(errText(e)))
    bridge.api<PluginView[]>('GET', '/v1/plugins').then((x) => live && setPlugins(x), (e) => live && setError(errText(e)))
    bridge
      .api<ProfileView[]>('GET', '/v1/profiles')
      .then((x) => live && setProfiles(x.map((p) => p.name)), () => {})
    load()
    const off = bridge.onEvent((ev) => {
      if (ev.type === 'skills') {
        setSkills(ev.skills)
        load()
      }
      if (ev.type === 'plugins') setPlugins(ev.plugins)
    })
    return () => {
      live = false
      off()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bridge])

  const source = looksLikeSource(query)
  const added = useMemo(
    () => searchAdded(skills ?? [], plugins ?? [], source ? '' : query),
    [skills, plugins, query, source],
  )
  const groups = useMemo(() => groupListings(catalog, source ? '' : query), [catalog, query, source])
  const count = (skills?.length ?? 0) + (plugins?.length ?? 0)

  const addStarter = async (l: SkillListing) => {
    setError(null)
    try {
      await bridge.api('POST', '/v1/skills', { source: `ttyl:${l.id}` })
      load()
    } catch (e) {
      setError(errText(e))
    }
  }

  return (
    <div className="manage-body apps skills">
      <p className="dim intro">
        {tx(
          'Skills teach a mate a task, and it can call each one as {name}. Plugins bring several skills and commands at once. Mates pick up changes on their next message.',
          { name: <span className="mono">/name</span> },
        )}
      </p>
      <input
        className="apps-search"
        type="search"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder={t('Search, or paste a GitHub link, a folder or a .zip')}
        aria-label={t('Search skills, or paste where to add them from')}
        spellCheck={false}
      />
      {source && (
        <Finder
          key={query.trim()}
          bridge={bridge}
          source={query.trim()}
          profiles={profiles}
          onDone={() => {
            setQuery('')
            load()
          }}
        />
      )}
      {error && <div className="manage-error">{error}</div>}

      <section className="apps-group" aria-label={t('Added')}>
        <div className="apps-group-head">
          <b>{t('Added')}</b>
          <span className="dim">{count}</span>
        </div>
        <ul className="skills-list">
          {added.plugins.map((p) => (
            <PluginRow key={`p-${p.name}`} bridge={bridge} plugin={p} onError={setError} />
          ))}
          {added.skills.map((s) => (
            <SkillRow key={`s-${s.name}`} bridge={bridge} skill={s} profiles={profiles} onError={setError} />
          ))}
          {skills && plugins && count === 0 && <li className="dim empty">{t('Nothing yet. Add one below, or paste a link above.')}</li>}
          {count > 0 && !added.plugins.length && !added.skills.length && (
            <li className="dim empty">{t('Nothing added matches “{query}”.', { query: query.trim() })}</li>
          )}
        </ul>
      </section>

      {groups.map((g) => (
        <section key={g.id} className="apps-group" aria-label={g.label}>
          <div className="apps-group-head">
            <b>{g.label}</b>
            <span className="dim">{t('from ttyl')}</span>
          </div>
          <ul className="apps-grid">
            {g.items.map((l) => (
              <li key={l.id} className="app-row">
                <span className="app-open static">
                  <SkillTile name={l.name} />
                  <span className="tx">
                    <span className="nm mono">/{l.name}</span>
                    <span className="ds dim" title={l.description}>
                      {l.description}
                    </span>
                  </span>
                </span>
                {l.added ? (
                  <span className="dim added-mark">{t('Added ✓')}</span>
                ) : (
                  <button className="btn" onClick={() => void addStarter(l)}>
                    {t('+ Add')}
                  </button>
                )}
              </li>
            ))}
          </ul>
        </section>
      ))}
      <p className="dim fine">
        {tx(
          'Skills and plugins come with instructions mates follow, and plugins can run commands on your Mac. Only add ones you trust. You can also type {command} in the input bar.',
          { command: <span className="mono">/plugin add …</span> },
        )}
      </p>
    </div>
  )
}

/** What a pasted source holds, and adding it. */
function Finder({
  bridge,
  source,
  profiles,
  onDone,
}: {
  bridge: Bridge
  source: string
  profiles: string[]
  onDone: () => void
}) {
  const [found, setFound] = useState<SkillPreview | null>(null)
  const [looking, setLooking] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [pick, setPick] = useState<Set<string>>(new Set())
  const [who, setWho] = useState<string[] | undefined>(undefined)
  const [market, setMarket] = useState('')

  const look = async () => {
    setError(null)
    setLooking(true)
    try {
      const p = await bridge.api<SkillPreview>('POST', '/v1/skills/preview', { source })
      setFound(p)
      setPick(new Set(p.skills.map((s) => s.name)))
    } catch (e) {
      setError(errText(e))
    } finally {
      setLooking(false)
    }
  }

  const add = async () => {
    setError(null)
    setBusy(true)
    try {
      if (found?.kind === 'plugin' || market.trim()) {
        await bridge.api('POST', '/v1/plugins', { source, ...(market.trim() ? { plugin: market.trim() } : {}) })
      } else {
        const all = found!.skills.length === pick.size
        await bridge.api('POST', '/v1/skills', {
          source,
          skills: all ? [] : [...pick],
          ...(who ? { profiles: who } : {}),
        })
      }
      onDone()
    } catch (e) {
      setError(errText(e))
    } finally {
      setBusy(false)
    }
  }

  const marketplace = !!error && error.includes('marketplace')

  return (
    <div className="skill-finder">
      {!found && (
        <div className="finder-head">
          <span className="dim">
            {tx('Add from {source}', { source: <span className="mono">{source}</span> })}
          </span>
          <span style={{ flex: 1 }} />
          {!marketplace && (
            <button className="btn primary" disabled={looking} onClick={() => void look()}>
              {looking ? t('Looking…') : t('Look')}
            </button>
          )}
        </div>
      )}
      {marketplace && (
        <form
          className="finder-head"
          onSubmit={(e) => {
            e.preventDefault()
            if (market.trim()) void add()
          }}
        >
          <input
            value={market}
            onChange={(e) => setMarket(e.target.value)}
            placeholder={t('Which plugin')}
            aria-label={t('Which plugin from the marketplace')}
            spellCheck={false}
          />
          <button className="btn primary" disabled={!market.trim() || busy}>
            {busy ? t('Adding…') : t('Add plugin')}
          </button>
        </form>
      )}
      {found?.kind === 'plugin' && found.plugin && (
        <>
          <div className="finder-head">
            <SkillTile name={found.plugin.name} plugin />
            <span className="tx">
              <b>{found.plugin.name}</b>
              <span className="dim"> · {pluginSummary(found.plugin)}</span>
            </span>
          </div>
          {found.plugin.description && <p className="dim">{found.plugin.description}</p>}
          {found.plugin.hooks && <div className="key-hint">{t('This plugin has hooks: they run commands on your Mac.')}</div>}
          <footer>
            <small className="dim">{t('A plugin goes to every mate in every profile.')}</small>
            <span style={{ flex: 1 }} />
            <button className="btn primary" disabled={busy} onClick={() => void add()}>
              {busy ? t('Adding…') : t('Add plugin')}
            </button>
          </footer>
        </>
      )}
      {found?.kind === 'skills' && (
        <>
          <div className="dim">
            {found.skills.length === 1
              ? tx('Found {n} skill in {source}', { n: 1, source: <span className="mono">{source}</span> })
              : tx('Found {n} skills in {source}', { n: found.skills.length, source: <span className="mono">{source}</span> })}
          </div>
          <ul className="found-list">
            {found.skills.map((s) => (
              <li key={s.name}>
                <label>
                  <input
                    type="checkbox"
                    checked={pick.has(s.name)}
                    onChange={() =>
                      setPick((p) => {
                        const n = new Set(p)
                        if (n.has(s.name)) n.delete(s.name)
                        else n.add(s.name)
                        return n
                      })
                    }
                  />
                  <span className="mono">/{s.name}</span>
                  {s.description && <span className="dim"> · {s.description}</span>}
                </label>
              </li>
            ))}
          </ul>
          <WhoPicker id="finder" profiles={profiles} who={who} setWho={setWho} busy={busy} />
          <footer>
            <span style={{ flex: 1 }} />
            <button className="btn primary" disabled={busy || pick.size === 0} onClick={() => void add()}>
              {busy ? t('Adding…') : pick.size === 1 ? t('Add skill') : t('Add {n} skills', { n: pick.size })}
            </button>
          </footer>
        </>
      )}
      {error && !marketplace && <div className="manage-error">{error}</div>}
      {marketplace && <div className="dim">{error}</div>}
    </div>
  )
}

function SkillRow({
  bridge,
  skill: s,
  profiles,
  onError,
}: {
  bridge: Bridge
  skill: SkillView
  profiles: string[]
  onError: (e: string | null) => void
}) {
  const [editing, setEditing] = useState(false)
  const [who, setWho] = useState<string[] | undefined>(s.profiles ?? undefined)
  const [confirm, setConfirm] = useState(false)
  const [busy, setBusy] = useState(false)
  const act = async (f: () => Promise<unknown>) => {
    onError(null)
    setBusy(true)
    try {
      await f()
    } catch (e) {
      onError(errText(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <li className={`skill-row${editing ? ' open' : ''}`}>
      <div className="skill-main">
        <SkillTile name={s.name} />
        <span className="tx">
          <span className="nm">
            <span className="mono">/{s.name}</span>
          </span>
          <span className="ds dim">
            {whoText(s.profiles ?? undefined)} · {sourceText(s.source)}
            {s.description ? ` · ${s.description}` : ''}
          </span>
        </span>
        <span className="row-actions">
          <button
            className="btn"
            onClick={() => {
              setWho(s.profiles ?? undefined)
              setEditing(!editing)
            }}
          >
            {editing ? t('Close') : t('Who…')}
          </button>
          {confirm ? (
            <button className="btn danger" disabled={busy} onClick={() => void act(() => bridge.api('DELETE', `/v1/skills/${encodeURIComponent(s.name)}`))}>
              {t('Remove from every profile')}
            </button>
          ) : (
            <button className="btn" onClick={() => setConfirm(true)}>
              {t('Remove…')}
            </button>
          )}
        </span>
      </div>
      {editing && (
        <div className="skill-edit">
          <WhoPicker id={`skill-${s.name}`} profiles={profiles} who={who} setWho={setWho} busy={busy} />
          <footer>
            <span style={{ flex: 1 }} />
            <button
              className="btn primary"
              disabled={busy}
              onClick={() =>
                void act(async () => {
                  await bridge.api('PUT', `/v1/skills/${encodeURIComponent(s.name)}/profiles`, { profiles: who ?? null })
                  setEditing(false)
                })
              }
            >
              {t('Save')}
            </button>
          </footer>
        </div>
      )}
    </li>
  )
}

function PluginRow({ bridge, plugin: p, onError }: { bridge: Bridge; plugin: PluginView; onError: (e: string | null) => void }) {
  const [open, setOpen] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const remove = async () => {
    onError(null)
    try {
      await bridge.api('DELETE', `/v1/plugins/${encodeURIComponent(p.name)}`)
    } catch (e) {
      onError(errText(e))
    }
  }
  return (
    <li className={`skill-row${open ? ' open' : ''}`}>
      <div className="skill-main">
        <SkillTile name={p.name} plugin />
        <button className="tx link-ish" onClick={() => setOpen(!open)} aria-expanded={open}>
          <span className="nm">
            {p.name} {p.version && <span className="dim mono">{p.version}</span>}
          </span>
          <span className="ds dim">
            {pluginLine(p)} · {t('Every profile')} · {sourceText(p.source)}
          </span>
        </button>
        <span className="row-actions">
          {confirm ? (
            <button className="btn danger" onClick={() => void remove()}>
              {t('Remove for all mates')}
            </button>
          ) : (
            <button className="btn" onClick={() => setConfirm(true)}>
              {t('Remove…')}
            </button>
          )}
        </span>
      </div>
      {open && (
        <div className="skill-edit">
          {p.description && <p className="dim">{p.description}</p>}
          {p.hooks && <div className="key-hint">{t('This plugin has hooks: they run commands on your Mac.')}</div>}
          {p.commands.length > 0 && (
            <ul className="plugin-commands">
              {p.commands.map((c) => (
                <li key={c.name}>
                  <span className="mono">/{c.name}</span>
                  {c.argument_hint && <span className="mono dim"> {c.argument_hint}</span>}
                  <span className="dim">
                    {' '}
                    {c.kind === 'skill' ? t('skill') : t('command')}
                    {c.description ? ` · ${c.description}` : ''}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </li>
  )
}
