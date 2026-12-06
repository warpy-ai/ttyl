// The `+` menu's `Plugins ›` submenu: connected apps and added plugins,
// searchable, each with a switch that turns it on or off for every mate.
// Switching keeps the submenu open so several can be flipped in one visit.

import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Bridge, ManageTab } from '../lib/bridge.ts'
import { SHARED } from '../lib/apps.ts'
import { applyIntegration } from '../lib/integrations.ts'
import { manageTab, placeSubmenu, toggleSections, togglePath, withEnabled, type SubmenuSide, type ToggleRow } from '../lib/plugin-toggles.ts'
import type { IntegrationView, PluginView } from '../lib/types.ts'
import { Tile } from '../views/Apps.tsx'
import { SkillTile } from '../views/Skills.tsx'
import { t } from '../lib/i18n/index.ts'
import { modDown } from '../lib/keys.ts'

const errText = (e: unknown) => String((e as Error).message ?? e)

// The last lists seen, so the submenu opens filled while it asks again.
let lastApps: IntegrationView[] | null = null
let lastPlugins: PluginView[] | null = null

export function PluginsSubmenu({
  bridge,
  anchor,
  boxRef,
  focus,
  onBack,
  onManage,
  onPointerEnter,
}: {
  bridge: Bridge
  /** The `+` menu it opens beside. */
  anchor: React.RefObject<HTMLDivElement | null>
  boxRef: React.RefObject<HTMLDivElement | null>
  /** Opened from the keyboard or a click: the search takes the keyboard. */
  focus: boolean
  /** ← or Esc: back to the `+` menu. */
  onBack(): void
  onManage(tab: ManageTab): void
  onPointerEnter(): void
}) {
  const [apps, setApps] = useState<IntegrationView[] | null>(lastApps)
  const [plugins, setPlugins] = useState<PluginView[] | null>(lastPlugins)
  const [query, setQuery] = useState('')
  /** The row with the keyboard: -1 is the search, past the rows is Manage. */
  const [active, setActive] = useState(-1)
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set())
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [place, setPlace] = useState<{ side: SubmenuSide; left: number; bottom: number } | null>(null)
  const search = useRef<HTMLInputElement>(null)
  const rowEls = useRef<(HTMLElement | null)[]>([])
  const inFlight = useRef(new Set<string>())

  lastApps = apps
  lastPlugins = plugins

  // Asked again on every open, and kept live while it is open.
  useEffect(() => {
    let live = true
    bridge.api<IntegrationView[]>('GET', `/v1/integrations?profile=${encodeURIComponent(SHARED)}`).then(
      (l) => live && setApps(l),
      () => live && setApps((x) => x ?? []),
    )
    bridge.api<PluginView[]>('GET', '/v1/plugins').then(
      (l) => live && setPlugins(l),
      () => live && setPlugins((x) => x ?? []),
    )
    const off = bridge.onEvent((ev) => {
      if (ev.type === 'plugins') setPlugins(ev.plugins)
      else if (ev.type === 'integration') setApps((xs) => (xs ? applyIntegration(xs, ev.integration, SHARED) : xs))
      else if (ev.type === 'integration_removed') setApps((xs) => xs?.filter((a) => a.id !== ev.id) ?? xs)
    })
    return () => {
      live = false
      off()
    }
  }, [bridge])

  useEffect(() => {
    if (focus) search.current?.focus()
  }, [focus])

  // Beside the `+` menu, flipped or over it when the window is narrow.
  useLayoutEffect(() => {
    const place = () => {
      const a = anchor.current
      const box = boxRef.current
      const parent = a?.offsetParent
      if (!a || !box || !parent) return
      const r = a.getBoundingClientRect()
      const p = parent.getBoundingClientRect()
      const at = placeSubmenu(r, box.offsetWidth, window.innerWidth)
      // Its bottom lines up with the menu's, or sits on top of it.
      const bottom = p.bottom - (at.side === 'above' ? r.top - 6 : r.bottom)
      setPlace({ side: at.side, left: at.left - p.left, bottom })
    }
    place()
    window.addEventListener('resize', place)
    return () => window.removeEventListener('resize', place)
  }, [anchor, boxRef])

  const s = toggleSections(apps ?? [], plugins ?? [], query)
  const rows = [...s.apps, ...s.plugins]
  const loading = apps === null || plugins === null
  const nothing = !loading && !(apps ?? []).some((a) => a.state === 'connected') && !(plugins ?? []).length
  const appOf = (id: string) => apps?.find((a) => a.id === id)
  const last = rows.length // Manage

  // A shorter list keeps the keyboard on a row that is still there.
  useEffect(() => setActive((i) => Math.min(i, rows.length)), [rows.length])

  function move(i: number) {
    setActive(i)
    if (i < 0) search.current?.focus()
    else rowEls.current[i]?.focus()
  }

  async function toggle(row: ToggleRow) {
    if (inFlight.current.has(row.key)) return
    inFlight.current.add(row.key)
    setBusy(new Set(inFlight.current))
    setErrors(({ [row.key]: _, ...rest }) => rest)
    const next = !row.enabled
    const flip = (on: boolean) =>
      row.kind === 'app' ? setApps((l) => l && withEnabled(l, row, on)) : setPlugins((l) => l && withEnabled(l, row, on))
    flip(next)
    try {
      const v = await bridge.api<IntegrationView | PluginView>('PATCH', togglePath(row), { enabled: next })
      if (row.kind === 'app') setApps((l) => l && applyIntegration(l, v as IntegrationView, SHARED))
      else setPlugins((l) => l && l.map((p) => (p.name === row.id ? (v as PluginView) : p)))
    } catch (e) {
      flip(row.enabled)
      setErrors((x) => ({ ...x, [row.key]: errText(e) }))
      setTimeout(() => setErrors(({ [row.key]: _, ...rest }) => rest), 4000)
    } finally {
      inFlight.current.delete(row.key)
      setBusy(new Set(inFlight.current))
    }
  }

  function onKey(e: React.KeyboardEvent) {
    const inSearch = e.target === search.current
    if (e.key === 'Escape' || (e.key === 'ArrowLeft' && (!inSearch || !query))) {
      e.preventDefault()
      e.stopPropagation()
      return onBack()
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      const down = e.key === 'ArrowDown'
      return move(down ? Math.min(active + 1, last) : Math.max(active - 1, -1))
    }
    if (e.key === 'Enter' || (e.key === ' ' && !inSearch)) {
      e.preventDefault()
      // In the search, Enter flips the first match.
      const i = inSearch ? (rows.length ? 0 : -1) : active
      if (i === last && !inSearch) return onManage(manageTab(apps ?? [], plugins ?? []))
      const row = rows[i]
      if (row) void toggle(row)
      return
    }
    if (e.key === 'Tab') return onBack()
    // Typing on a row goes to the search.
    if (!inSearch && e.key.length === 1 && !modDown(e) && !e.ctrlKey && !e.altKey) move(-1)
  }

  const both = s.apps.length > 0 && s.plugins.length > 0
  const rowEl = (row: ToggleRow, i: number) => {
    const app = row.kind === 'app' ? appOf(row.id) : undefined
    const err = errors[row.key]
    return (
      <div
        key={row.key}
        ref={(el) => {
          rowEls.current[i] = el
        }}
        className={`row plugins-row${i === active ? ' active' : ''}${row.enabled ? '' : ' off'}`}
        role="switch"
        aria-checked={row.enabled}
        aria-busy={busy.has(row.key) || undefined}
        aria-label={row.name}
        tabIndex={i === active ? 0 : -1}
        title={row.detail}
        onMouseEnter={() => setActive(i)}
        onClick={() => (move(i), void toggle(row))}
      >
        {app ? <Tile app={app} /> : <SkillTile name={row.name} plugin />}
        <span className="plugins-text">
          <span className="plugins-name">{row.name}</span>
          <span className={`plugins-detail${err ? ' err' : ''}`}>{err ? t('Couldn’t switch it: {error}', { error: err }) : row.detail}</span>
        </span>
        <span className={`mini-switch${row.enabled ? ' on' : ''}`} aria-hidden />
      </div>
    )
  }

  return (
    <div
      ref={boxRef}
      className="popover plugins-sub glass"
      data-side={place?.side}
      style={place ? { left: place.left, bottom: place.bottom } : { visibility: 'hidden' }}
      role="menu"
      aria-label={t('Plugins and apps')}
      onKeyDown={onKey}
      onPointerEnter={onPointerEnter}
    >
      <input
        ref={search}
        className="plugins-search"
        placeholder={t('Search plugins & apps…')}
        aria-label={t('Search plugins & apps…')}
        value={query}
        spellCheck={false}
        onChange={(e) => (setQuery(e.target.value), setActive(-1))}
        onFocus={() => setActive(-1)}
      />
      <div className="plugins-list">
        {loading && !rows.length ? (
          <div className="plugins-empty">{t('Loading…')}</div>
        ) : nothing ? (
          <div className="plugins-empty">{t('No apps connected and no plugins added yet.')}</div>
        ) : !rows.length ? (
          <div className="plugins-empty">{t('Nothing matches “{query}”.', { query: query.trim() })}</div>
        ) : (
          <>
            {both && <div className="plugins-head">{t('Apps')}</div>}
            {s.apps.map((r, i) => rowEl(r, i))}
            {both && <div className="plugins-head">{t('Plugins')}</div>}
            {s.plugins.map((r, i) => rowEl(r, s.apps.length + i))}
          </>
        )}
      </div>
      <div
        ref={(el) => {
          rowEls.current[last] = el
        }}
        className={`row plugins-foot${active === last ? ' active' : ''}`}
        role="menuitem"
        tabIndex={active === last ? 0 : -1}
        onMouseEnter={() => setActive(last)}
        onClick={() => onManage(manageTab(apps ?? [], plugins ?? []))}
      >
        <span>{t('Manage')}</span>
        <span className="dim" aria-hidden>
          ↗
        </span>
      </div>
    </div>
  )
}
