// Settings → Skills: single SKILL.md skills and Claude Code plugins, in one
// page (docs/SPEC.md, "Skills" and "Plugins"). The search field also takes a
// GitHub link, a folder, a .zip or owner/repo: ttyld shows what it found
// there before anything is saved.

import { useEffect, useMemo, useState } from 'react'
import type { Bridge } from '../lib/bridge.ts'
import { monogram, tileHue, whoText } from '../lib/apps.ts'
import { pluginSummary } from '../lib/plugins.ts'
import { looksLikeSource, pluginLine, searchAdded, searchListings, searchShipped, sourceText, SHIPPED_PLUGINS } from '../lib/skills.ts'
import type { PluginView, ProfileView, SkillListing, SkillPreview, SkillView } from '../lib/types.ts'
import { WhoPicker } from '../components/WhoPicker.tsx'
import { Card, Page, Row, Section } from '../components/SettingsKit.tsx'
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
  const starters = useMemo(() => searchListings(catalog, source ? '' : query), [catalog, query, source])
  const shipped = useMemo(() => searchShipped(source ? '' : query), [query, source])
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

  const addShipped = async (p: (typeof SHIPPED_PLUGINS)[number]) => {
    setError(null)
    try {
      await bridge.api('POST', '/v1/plugins', { source: p.source, plugin: p.name })
      bridge.api<PluginView[]>('GET', '/v1/plugins').then(setPlugins, () => {})
    } catch (e) {
      setError(errText(e))
    }
  }

  return (
    <Page title={t('Skills')}>
      <input
        className="set-search set-find"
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
      {error && <p className="set-error">{error}</p>}

      <Section title={t('Added')}>
        <Card>
          {added.plugins.map((p) => (
            <PluginRow key={`p-${p.name}`} bridge={bridge} plugin={p} onError={setError} />
          ))}
          {added.skills.map((s) => (
            <SkillRow key={`s-${s.name}`} bridge={bridge} skill={s} profiles={profiles} onError={setError} />
          ))}
          {skills && plugins && count === 0 && <Row hint={t('Nothing yet. Add one below, or paste a link above.')} />}
          {count > 0 && !added.plugins.length && !added.skills.length && (
            <Row hint={t('Nothing added matches “{query}”.', { query: query.trim() })} />
          )}
        </Card>
      </Section>

      {(starters.length > 0 || shipped.length > 0) && (
        <Section title={t('From ttyl')}>
          <Card>
            {starters.map((l) => (
              <Row key={l.id} title={<span className="mono set-skill-name">{l.name}</span>} hint={l.description}>
                {l.added ? (
                  <span className="dim set-skill-added">{t('Added ✓')}</span>
                ) : (
                  <button type="button" className="btn" onClick={() => void addStarter(l)}>
                    {t('+ Add')}
                  </button>
                )}
              </Row>
            ))}
            {shipped.map((p) => (
              <Row
                key={`plugin-${p.name}`}
                title={
                  <>
                    <span className="mono set-skill-name">{p.name}</span> <span className="dim">{t('Plugin')}</span>
                  </>
                }
                hint={p.description}
              >
                {plugins?.some((x) => x.name === p.name) ? (
                  <span className="dim set-skill-added">{t('Added ✓')}</span>
                ) : (
                  <button type="button" className="btn" onClick={() => void addShipped(p)}>
                    {t('+ Add')}
                  </button>
                )}
              </Row>
            ))}
          </Card>
        </Section>
      )}
      <p className="dim">
        {tx(
          'Skills and plugins come with instructions mates follow, and plugins can run commands on your Mac. Only add ones you trust. You can also type {command} in the input bar.',
          { command: <span className="mono">/plugin add …</span> },
        )}
      </p>
    </Page>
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
    <Card className="set-form skill-finder">
      {!found && (
        <div className="finder-head">
          <span className="dim">
            {tx('Add from {source}', { source: <span className="mono">{source}</span> })}
          </span>
          <span style={{ flex: 1 }} />
          {!marketplace && (
            <button type="button" className="btn primary" disabled={looking} onClick={() => void look()}>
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
          <div className="set-actions">
            <small className="set-note set-skill-why">{t('A plugin goes to every mate in every profile.')}</small>
            <button type="button" className="btn primary" disabled={busy} onClick={() => void add()}>
              {busy ? t('Adding…') : t('Add plugin')}
            </button>
          </div>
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
          <div className="set-actions">
            <button type="button" className="btn primary" disabled={busy || pick.size === 0} onClick={() => void add()}>
              {busy ? t('Adding…') : pick.size === 1 ? t('Add skill') : t('Add {n} skills', { n: pick.size })}
            </button>
          </div>
        </>
      )}
      {error && !marketplace && <p className="set-error">{error}</p>}
      {marketplace && <p className="dim">{error}</p>}
    </Card>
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
    <>
      <Row
        title={<span className="mono set-skill-name">{s.name}</span>}
        hint={`${whoText(s.profiles ?? undefined)} · ${sourceText(s.source)}`}
      >
        <button
          type="button"
          className="btn"
          aria-expanded={editing}
          onClick={() => {
            setWho(s.profiles ?? undefined)
            setEditing(!editing)
          }}
        >
          {editing ? t('Close') : t('Who…')}
        </button>
        {confirm ? (
          <button type="button" className="btn danger" disabled={busy} onClick={() => void act(() => bridge.api('DELETE', `/v1/skills/${encodeURIComponent(s.name)}`))}>
            {t('Remove from every profile')}
          </button>
        ) : (
          <button type="button" className="btn" onClick={() => setConfirm(true)}>
            {t('Remove…')}
          </button>
        )}
      </Row>
      {editing && (
        <div className="set-row set-skill-more">
          {s.description && <p className="dim">{s.description}</p>}
          <WhoPicker id={`skill-${s.name}`} profiles={profiles} who={who} setWho={setWho} busy={busy} />
          <div className="set-actions">
            <button
              type="button"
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
          </div>
        </div>
      )}
    </>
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
    <>
      <div className="set-row">
        <button type="button" className="set-l set-skill-open" onClick={() => setOpen(!open)} aria-expanded={open}>
          <b>
            <span className="mono set-skill-name">{p.name}</span> {p.version && <span className="dim mono">{p.version}</span>}
          </b>
          <span className="dim">
            {pluginLine(p)} · {t('Every profile')} · {sourceText(p.source)}
          </span>
        </button>
        {confirm ? (
          <button type="button" className="btn danger" onClick={() => void remove()}>
            {t('Remove for all mates')}
          </button>
        ) : (
          <button type="button" className="btn" onClick={() => setConfirm(true)}>
            {t('Remove…')}
          </button>
        )}
      </div>
      {open && (
        <div className="set-row set-skill-more">
          {p.description && <p className="dim">{p.description}</p>}
          {p.hooks && <p className="key-hint">{t('This plugin has hooks: they run commands on your Mac.')}</p>}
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
    </>
  )
}
