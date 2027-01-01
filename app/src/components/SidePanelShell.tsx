// The side panel, the same for a mate (components/Subagents.tsx) and for the
// Captain (components/RouterSide.tsx): a row of tabs, a "+" that opens more, a
// body, and a launcher while nothing is open. Its rules are in lib/panel.ts and
// its state in lib/panelHooks.ts; the host says what its tabs are and draws
// what is inside them.

import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react'
import { t, tn } from '../lib/i18n/index.ts'
import { hint, keyIndex, modDown } from '../lib/keys.ts'
import { menuArrows } from '../lib/menuArrows.ts'
import { toggleWide } from '../lib/panel.ts'
import { asksBeforeClosing, setAsksBeforeClosing, type PanelControl } from '../lib/panelHooks.ts'
import { SURFACES, nextSurfaceTab, parseSurfaceTab, type SurfaceBackends, type SurfaceKind } from '../lib/surfaces.ts'
import { HeaderMenu } from '../views/HeaderMenu.tsx'
import { PanelStrip, type PanelTab } from './PanelStrip.tsx'
import { surfaceGlyph, surfaceName } from './panelTabs.tsx'

/** A tab the "+" menu opens besides the surfaces: Details, Artifacts, Crew, Journal. */
export interface PanelView {
  id: string
  name: string
  key: string
  glyph: ReactNode
  /** Why it can't open now. */
  off?: string
}

interface Row {
  id: string
  name: string
  key: string
  glyph: ReactNode
  off?: string
  open(): void
}

/** Surfaces that open a tab of their own each time; the others come forward when they are open. */
const MANY: ReadonlySet<SurfaceKind> = new Set(['browser', 'terminal', 'pr'])

interface Props {
  panel: PanelControl
  tabs: PanelTab[]
  /** What backs each surface; a kind without one is greyed out. */
  surfaces: SurfaceBackends
  views: PanelView[]
  /** Draws a tab that isn't a surface. */
  body(id: string): ReactNode
  /** The owner brought a tab to the front. */
  onPick?(id: string): void
  /** Beside the panel's own buttons: Stop, for a helper that works. */
  tools?: ReactNode
  /** The host's own commands, in the "…" menu. */
  overflow?(close: () => void): ReactNode
}

export function SidePanelShell({ panel, tabs: given, surfaces, views, body, onPick, tools, overflow }: Props) {
  const { state, store, frame } = panel
  const [more, setMore] = useState(false)
  const tabs = given.map((x) => {
    const name = surfaces[parseSurfaceTab(x.id)?.kind ?? ('' as SurfaceKind)]?.name?.(x.id)
    return name ? { ...x, name, title: name } : x
  })
  const active = state.open ? state.active : null
  const front = tabs.find((x) => x.id === active)
  const surf = active ? parseSurfaceTab(active) : null
  const pick = (id: string) => (panel.show(id), onPick?.(id))

  const openSurface = (kind: SurfaceKind) => {
    const b = surfaces[kind]
    if (b?.open) return b.open()
    const there = MANY.has(kind) ? undefined : state.tabs.find((id) => parseSurfaceTab(id)?.kind === kind)
    if (b?.render) pick(there ?? nextSurfaceTab([...state.tabs], kind))
  }
  const rows: Row[] = [
    ...SURFACES.map(({ kind, key }) => ({
      id: kind,
      name: surfaceName(kind),
      key,
      glyph: surfaceGlyph(kind, 14),
      off: surfaces[kind] ? undefined : t('Not available yet'),
      open: () => openSurface(kind),
    })),
    ...views.map((v) => ({ ...v, open: () => pick(v.id) })),
  ]
  const wide = state.wide
  const dock = frame.dock
  return (
    <>
      {frame.sheet && !wide && <div className="sub-scrim" aria-hidden onPointerDown={panel.hide} />}
      {!wide && !frame.sheet && (
        <div
          className="sub-split"
          role="separator"
          aria-orientation="vertical"
          aria-label={t('Resize the side panel')}
          aria-valuenow={frame.width}
          tabIndex={0}
          title={t('Drag to resize. Double-click to reset.')}
          onPointerDown={frame.startSplit}
          onDoubleClick={frame.resetSplit}
          onKeyDown={frame.splitKey}
        />
      )}
      <aside className={`sub-panel${wide ? ' wide' : ''}`} data-dock={dock} style={{ width: frame.width }} aria-label={front ? (front.label ?? front.title) : t('Side panel')}>
        <div className="sub-tabs">
          <PanelStrip panel={panel} tabs={tabs} onPick={pick}>
            {tabs.length > 0 && <PlusMenu panel={panel} rows={rows} />}
          </PanelStrip>
          <span style={{ flex: 1 }} />
          {tools}
          <button
            className={`icon-btn sub-tool${dock === 'bottom' ? ' on' : ''}`}
            title={dock === 'bottom' ? t('Dock to the side') : t('Dock to the bottom')}
            aria-label={dock === 'bottom' ? t('Dock to the side') : t('Dock to the bottom')}
            onClick={() => frame.setDock(dock === 'bottom' ? 'side' : 'bottom')}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <rect x="3" y="4" width="18" height="16" rx="3" />
              <path d={dock === 'bottom' ? 'M15 4v16' : 'M3 14h18'} />
            </svg>
          </button>
          <HeaderMenu
            open={more}
            setOpen={setMore}
            className="sub-more sub-tool"
            label={t('More')}
            title={t('More')}
            button={
              <svg width="15" height="15" viewBox="0 0 12 12" fill="currentColor" aria-hidden>
                <circle cx="2.5" cy="6" r="1.1" />
                <circle cx="6" cy="6" r="1.1" />
                <circle cx="9.5" cy="6" r="1.1" />
              </svg>
            }
          >
            {surf && active && surfaces[surf.kind]?.menu?.(active, () => setMore(false))}
            {surf?.kind === 'terminal' && (
              <button role="menuitemcheckbox" aria-checked={asksBeforeClosing()} onClick={() => (setMore(false), setAsksBeforeClosing(!asksBeforeClosing()))}>
                {t('Ask before closing a terminal')}
              </button>
            )}
            {overflow?.(() => setMore(false))}
          </HeaderMenu>
          <button
            className={`icon-btn${wide ? ' on' : ''}`}
            title={`${wide ? t('Shrink the panel') : t('Expand the panel')} (${hint('panel-wide')})`}
            aria-label={wide ? t('Shrink the panel') : t('Expand the panel')}
            aria-pressed={wide}
            onClick={() => store.act(toggleWide)}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <path d={wide ? 'M20 10h-6V4M4 14h6v6M14 10l7-7M3 21l7-7' : 'M14 4h6v6M10 20H4v-6M20 4l-7 7M4 20l7-7'} />
            </svg>
          </button>
          {/* Where the button that opened it was: one place to press for both. */}
          <button className="icon-btn sub-close on" aria-label={t('Close panel')} title={`${t('Close panel')} (${hint('panel-toggle')})`} onClick={panel.hide}>
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <rect x="3" y="4" width="18" height="16" rx="3" />
              <path d="M12 4v16" />
            </svg>
          </button>
        </div>
        {/* Every open surface is drawn and all but the one in front are hidden
            (#1086): a terminal's shell or a browser's page would otherwise be
            torn down on each switch. */}
        {state.tabs.map((id) => {
          const render = surfaces[parseSurfaceTab(id)?.kind ?? ('' as SurfaceKind)]?.render
          return render ? (
            <div key={id} className={`sub-surface${id === active ? ' on' : ''}`} style={{ display: id === active ? undefined : 'none' }}>
              {render(id, id === active)}
            </div>
          ) : null
        })}
        {active === null ? (
          <Launcher rows={rows} focus={panel.launchFocus} />
        ) : surf ? (
          surfaces[surf.kind]?.render ? null : (
            <div className="sub-body">
              <div className="sub-live">{t('Not available yet')}</div>
            </div>
          )
        ) : (
          body(active)
        )}
        {panel.asking && <CloseAsk panel={panel} tabs={tabs} />}
      </aside>
    </>
  )
}

/** "+" right after the last tab: what the panel can open, each with a letter that opens it. */
function PlusMenu({ panel, rows }: { panel: PanelControl; rows: Row[] }) {
  const { plus, setPlus } = panel
  const box = useRef<HTMLDivElement>(null)
  const now = useRef(rows)
  now.current = rows
  useEffect(() => {
    if (!plus) return
    const from = document.activeElement as HTMLElement | null
    const down = (e: KeyboardEvent) => {
      if (e.key === 'Escape') return void from?.focus?.({ preventScroll: true })
      if (menuArrows(e, box.current)) return
      const row = byLetter(now.current, e)
      if (!row) return
      e.preventDefault()
      e.stopPropagation()
      setPlus(false)
      row.open()
    }
    window.addEventListener('keydown', down, true)
    return () => window.removeEventListener('keydown', down, true)
  }, [plus])
  return (
    <HeaderMenu
      open={plus}
      setOpen={setPlus}
      className="sub-plus"
      label={t('Open a surface')}
      title={`${t('Open a surface')} (${hint('box-terminal')})`}
      button={
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden>
          <path d="M12 5v14M5 12h14" />
        </svg>
      }
    >
      <div ref={box}>
        <Rows rows={rows} role="menuitem" onOpen={() => setPlus(false)} />
      </div>
    </HeaderMenu>
  )
}

function byLetter(rows: Row[], e: KeyboardEvent): Row | undefined {
  if (modDown(e) || e.altKey || e.ctrlKey) return
  return rows.find((r) => !r.off && r.key.toLowerCase() === e.key.toLowerCase())
}

function Rows({ rows, role, onOpen }: { rows: Row[]; role?: 'menuitem'; onOpen?(): void }) {
  return (
    <>
      {rows.map((r) => (
        <button key={r.id} role={role} className="sub-row" data-row={r.id} disabled={!!r.off} title={r.off} onClick={() => (onOpen?.(), r.open())}>
          <span className="sub-mark">{r.glyph}</span>
          <span className="sub-row-name">{r.name}</span>
          {r.off && <span className="sub-row-off">{r.off}</span>}
          <kbd className="key">{r.key}</kbd>
        </button>
      ))}
    </>
  )
}

/** Nothing open: everything the panel can show, as in the "+" menu. */
function Launcher({ rows, focus }: { rows: Row[]; focus: { current: boolean } }) {
  const root = useRef<HTMLDivElement>(null)
  // Opened by the owner, it takes the keyboard, so a letter or ↵ is next.
  useEffect(() => {
    if (!focus.current) return
    focus.current = false
    root.current?.querySelector<HTMLElement>('button:not(:disabled)')?.focus({ preventScroll: true })
  })
  const onKey = (e: ReactKeyboardEvent) => {
    const at = keyIndex(e.nativeEvent, 'panel-launch')
    if (at === 0 || at === 1) return void menuArrows(e.nativeEvent, root.current)
    const held = (e.target as HTMLElement).dataset.row
    const row = at === 2 ? rows.find((r) => r.id === held && !r.off) : byLetter(rows, e.nativeEvent)
    if (!row) return
    e.preventDefault()
    e.stopPropagation()
    row.open()
  }
  return (
    <div className="sub-launch" ref={root} onKeyDown={onKey}>
      <div className="sub-launch-head">{t('Open a surface')}</div>
      <Rows rows={rows} />
    </div>
  )
}

/** Closing a terminal ends what runs in it, so it asks. (window.confirm never shows in the app's webview.) */
function CloseAsk({ panel, tabs }: { panel: PanelControl; tabs: PanelTab[] }) {
  const ids = panel.asking!
  const names = ids.flatMap((id) => (panel.runs(id) ? [tabs.find((x) => x.id === id)?.name ?? ''] : []))
  const [quiet, setQuiet] = useState(false)
  const yes = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    const from = document.activeElement as HTMLElement | null
    yes.current?.focus({ preventScroll: true })
    return () => void (from?.isConnected && from.focus({ preventScroll: true }))
  }, [])
  const answer = (ok: boolean) => {
    if (ok && quiet) setAsksBeforeClosing(false)
    panel.answer(ok)
  }
  return (
    <div className="sub-ask-wrap" onPointerDown={(e) => e.target === e.currentTarget && answer(false)}>
      <div
        className="sub-ask"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="sub-ask-title"
        aria-describedby="sub-ask-text"
        onKeyDown={(e) => e.key === 'Escape' && (e.preventDefault(), e.stopPropagation(), answer(false))}
      >
        <b id="sub-ask-title">{names.length === 1 ? t('Close “{name}”?', { name: names[0]! }) : tn(names.length, 'Close {n} terminal?', 'Close {n} terminals?')}</b>
        <p id="sub-ask-text">{names.length === 1 ? t('This stops what runs in it and clears its history.') : t('This stops what runs in {names} and clears their history.', { names: names.join(', ') })}</p>
        <label>
          <input type="checkbox" checked={quiet} onChange={(e) => setQuiet(e.target.checked)} /> {t('Don’t ask again')}
        </label>
        <div className="sub-ask-row">
          <button className="btn" onClick={() => answer(false)}>
            {t('Cancel')}
          </button>
          <button className="btn primary" ref={yes} onClick={() => answer(true)}>
            {t('verb|Close')}
          </button>
        </div>
      </div>
    </div>
  )
}
