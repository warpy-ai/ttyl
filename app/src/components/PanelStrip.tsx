// The side panel's row of tabs (components/SidePanelShell.tsx). Click brings a
// tab to the front, Shift-click picks a run of them, a drag moves the tab or
// the run, a middle click closes, and a right click lists the rest. A tab's
// mark turns into its × under the pointer.

import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { t } from '../lib/i18n/index.ts'
import { moveTabs, othersOf, rightOf, selectTo } from '../lib/panel.ts'
import type { PanelControl } from '../lib/panelHooks.ts'
import { menuArrows } from '../lib/menuArrows.ts'

export interface PanelTab {
  id: string
  name: string
  title: string
  glyph: ReactNode
  /** What the panel is called while this tab is in front, when that isn't its title. */
  label?: string
  count?: number
  /** A status beside the name. */
  dot?: ReactNode
}

/** How far the pointer travels before a press is a drag. */
const DRAG_PX = 6

const reduced = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches

interface Props {
  panel: PanelControl
  tabs: PanelTab[]
  onPick(id: string): void
  /** The "+" menu, right after the last tab. */
  children: ReactNode
}

export function PanelStrip({ panel, tabs, onPick, children }: Props) {
  const { state, store } = panel
  const list = useRef<HTMLDivElement>(null)
  const [menu, setMenu] = useState<{ id: string; x: number } | null>(null)
  const [dragged, setDragged] = useState<readonly string[] | null>(null)
  const ids = tabs.map((x) => x.id)

  // The tab in front stays in view.
  useEffect(() => {
    list.current?.querySelector('.sub-tab.on')?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
  }, [state.active, tabs.length])

  // The chevrons show only when the tabs don't fit.
  const [ends, setEnds] = useState<{ left: boolean; right: boolean } | null>(null)
  useEffect(() => {
    const el = list.current
    if (!el) return
    const look = () => {
      const over = el.scrollWidth - el.clientWidth
      const next = over > 1 ? { left: el.scrollLeft > 1, right: el.scrollLeft < over - 1 } : null
      setEnds((old) => (old?.left === next?.left && old?.right === next?.right ? old : next))
    }
    // A wheel that only goes up and down moves the strip sideways.
    const wheel = (e: WheelEvent) => {
      if (Math.abs(e.deltaY) <= Math.abs(e.deltaX) || el.scrollWidth <= el.clientWidth) return
      e.preventDefault()
      el.scrollLeft += e.deltaY
    }
    look()
    el.addEventListener('scroll', look, { passive: true })
    el.addEventListener('wheel', wheel, { passive: false })
    // A narrower strip keeps the tab in front in view too.
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => (el.querySelector('.sub-tab.on')?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' }), look()))
    ro?.observe(el)
    return () => {
      el.removeEventListener('scroll', look)
      el.removeEventListener('wheel', wheel)
      ro?.disconnect()
    }
  }, [ids.join(' ')])
  const page = (by: 1 | -1) => {
    const el = list.current
    el?.scrollBy({ left: by * Math.max(120, el.clientWidth * 0.75), behavior: reduced() ? 'auto' : 'smooth' })
  }

  // ---- drag ----
  const moved = useRef(false)
  const startDrag = (e: ReactPointerEvent<HTMLElement>, id: string) => {
    moved.current = false
    if (e.button !== 0 || e.shiftKey || (e.target as Element).closest('.sub-tab-x')) return
    const el = e.currentTarget
    const x0 = e.clientX
    const before = store.get().tabs
    const block = state.selected.includes(id) ? state.selected : [id]
    const move = (ev: PointerEvent) => {
      if (!moved.current) {
        if (Math.abs(ev.clientX - x0) < DRAG_PX) return
        moved.current = true
        el.setPointerCapture?.(ev.pointerId)
        setDragged(block)
      }
      // It trades places with a tab once the pointer is past that tab's middle.
      const now = store.get().tabs
      const at = now.indexOf(block[0]!)
      for (const other of list.current?.querySelectorAll<HTMLElement>('.sub-tab') ?? []) {
        const to = other.dataset.tab!
        if (block.includes(to)) continue
        const r = other.getBoundingClientRect()
        const mid = r.left + r.width / 2
        const right = now.indexOf(to) > at
        if (ev.clientX >= r.left && ev.clientX <= r.right && (right ? ev.clientX > mid : ev.clientX < mid)) {
          store.act((s) => ({ ...s, tabs: moveTabs(s.tabs, block, to) }))
          break
        }
      }
    }
    const done = (cancel: boolean) => {
      el.removeEventListener('pointermove', move)
      el.removeEventListener('pointerup', up)
      el.removeEventListener('pointercancel', stop)
      window.removeEventListener('keydown', esc, true)
      setDragged(null)
      if (cancel && moved.current) store.act((s) => (s.tabs.length === before.length && s.tabs.every((x) => before.includes(x)) ? { ...s, tabs: before } : s))
    }
    const up = () => done(false)
    const stop = () => done(true)
    const esc = (ev: KeyboardEvent) => {
      if (ev.key !== 'Escape' || !moved.current) return
      ev.preventDefault()
      ev.stopImmediatePropagation()
      done(true)
    }
    el.addEventListener('pointermove', move)
    el.addEventListener('pointerup', up)
    el.addEventListener('pointercancel', stop)
    window.addEventListener('keydown', esc, true)
  }
  const pick = (e: ReactMouseEvent, id: string) => {
    // The click that ends a drag picks nothing.
    if (moved.current) return void (moved.current = false)
    if (e.shiftKey) return store.act((s) => selectTo(s, id))
    onPick(id)
  }

  return (
    <>
      {ends && (
        <button className="icon-btn sub-scroll" aria-label={t('Earlier tabs')} title={t('Earlier tabs')} disabled={!ends.left} onClick={() => page(-1)}>
          <ChevronLeft size={14} aria-hidden />
        </button>
      )}
      <div className="sub-tab-list" role="tablist" aria-label={t('Open tabs')} ref={list}>
        {tabs.map((tab) => (
          <span
            key={tab.id}
            data-tab={tab.id}
            className={`sub-tab${tab.id === state.active ? ' on' : ''}${state.selected.includes(tab.id) ? ' picked' : ''}${dragged?.includes(tab.id) ? ' dragging' : ''}`}
            onPointerDown={(e) => startDrag(e, tab.id)}
            onMouseDown={(e) => e.button === 1 && e.preventDefault()}
            onAuxClick={(e) => e.button === 1 && (e.preventDefault(), panel.close([tab.id]))}
            onContextMenu={(e) => {
              e.preventDefault()
              const strip = e.currentTarget.closest('.sub-tabs')!.getBoundingClientRect()
              // From the keyboard there is no pointer: it hangs from the tab.
              const x = e.clientX || e.currentTarget.getBoundingClientRect().left
              setMenu({ id: tab.id, x: Math.max(6, Math.min(x - strip.left, strip.width - 210)) })
            }}
          >
            <button className="sub-tab-pick" role="tab" aria-selected={tab.id === state.active} onClick={(e) => pick(e, tab.id)} title={tab.title}>
              <span className="sub-mark">{tab.glyph}</span>
              <span className="sub-name">{tab.name}</span>
              {tab.count != null && <span className="sub-count">{tab.count}</span>}
              {tab.dot}
              {state.fresh.includes(tab.id) && <span className="tab-dot" aria-label={t('new')} />}
            </button>
            <button className="sub-tab-x" aria-label={t('Close {name}', { name: tab.name })} onClick={() => panel.close([tab.id])}>
              ×
            </button>
          </span>
        ))}
      </div>
      {ends && (
        <button className="icon-btn sub-scroll" aria-label={t('Later tabs')} title={t('Later tabs')} disabled={!ends.right} onClick={() => page(1)}>
          <ChevronRight size={14} aria-hidden />
        </button>
      )}
      {children}
      {menu && ids.includes(menu.id) && <TabMenu panel={panel} ids={ids} at={menu} onClose={() => setMenu(null)} />}
    </>
  )
}

/** A right click on a tab. */
function TabMenu({ panel, ids, at, onClose }: { panel: PanelControl; ids: string[]; at: { id: string; x: number }; onClose(): void }) {
  const root = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const from = document.activeElement as HTMLElement | null
    root.current?.querySelector<HTMLElement>('button:not(:disabled)')?.focus({ preventScroll: true })
    const away = (e: PointerEvent) => !root.current?.contains(e.target as Node) && onClose()
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') (e.preventDefault(), e.stopImmediatePropagation(), onClose(), from?.focus({ preventScroll: true }))
      else menuArrows(e, root.current)
    }
    window.addEventListener('pointerdown', away, true)
    window.addEventListener('keydown', key, true)
    return () => {
      window.removeEventListener('pointerdown', away, true)
      window.removeEventListener('keydown', key, true)
    }
  }, [])
  const picked = panel.state.selected
  const many = picked.length > 1 && picked.includes(at.id)
  const right = rightOf(ids, at.id)
  const item = (name: string, close: readonly string[], then?: string) => (
    <button
      role="menuitem"
      disabled={close.length === 0}
      onClick={() => {
        onClose()
        // What stays comes to the front before the rest goes.
        if (then && !(panel.state.active && !close.includes(panel.state.active))) panel.show(then)
        panel.close([...close])
      }}
    >
      {name}
    </button>
  )
  return (
    <div className="menu glass sub-tab-menu" role="menu" ref={root} style={{ left: at.x }}>
      {many ? item(t('Close selected tabs'), picked) : item(t('Close'), [at.id])}
      {item(t('Close others'), othersOf(ids, at.id), at.id)}
      {item(t('Close to the right'), right, at.id)}
      {item(t('Close all'), ids)}
    </div>
  )
}
