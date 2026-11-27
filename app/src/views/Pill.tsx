// The closed input bar: a small ⌥Space pill just above the macOS Dock.
// Clicking it opens the bar. A dot per mate keeps their statuses in view
// while the bar is away (docs/DESIGN.md, "Pill"). Hovering it grows an
// island with what needs you (docs/DESIGN.md, "Inbox").

import { useEffect, useRef, useState } from 'react'
import type { Bridge } from '../lib/bridge.ts'
import { useHitRegions } from '../lib/hit.ts'
import type { DaemonState } from '../lib/store.ts'
import { Glyph } from '../lib/glyphs.tsx'
import { ago, attentionOf, groupMates, rowLine } from '../lib/inbox.ts'
import { t, tn } from '../lib/i18n/index.ts'

/** Rows the island shows before "+N more". */
const ISLAND_ROWS = 5

export function Pill({ bridge, state }: { bridge: Bridge; state: DaemonState }) {
  const root = useRef<HTMLDivElement>(null)
  const [hover, setHover] = useState(false)
  const leave = useRef<ReturnType<typeof setTimeout>>(undefined)
  useHitRegions(bridge, root, '.pill, .island')
  useEffect(() => () => clearTimeout(leave.current), [])
  const now = Date.now()
  const mates = state.mates.filter((c) => !c.parent)
  const g = groupMates(mates, now)
  const needs = g.needs_you.length
  // Leaving the window's clickable part can swallow mouseleave, so the
  // island also folds after a while with no pointer movement over it.
  const enter = () => {
    clearTimeout(leave.current)
    setHover(true)
    leave.current = setTimeout(() => setHover(false), 8000)
  }
  const away = () => {
    clearTimeout(leave.current)
    leave.current = setTimeout(() => setHover(false), 250)
  }
  const summary = [
    g.working.length && t('{n} working', { n: g.working.length }),
    g.later.length && t('{n} later', { n: g.later.length }),
    g.settled.length && t('{n} settled', { n: g.settled.length }),
  ].filter(Boolean)
  return (
    <div className="pill-wrap" ref={root}>
      {hover && needs > 0 && (
        <div className="island glass" role="list" aria-label={t('What needs you')} onMouseEnter={enter} onMouseMove={enter} onMouseLeave={away}>
          {g.needs_you.slice(0, ISLAND_ROWS).map((m) => (
            <div
              key={m.id}
              className="ib-row"
              role="listitem"
              onClick={() => {
                setHover(false)
                bridge.setTarget([{ kind: 'mate', id: m.id }])
                bridge.showBar()
              }}
            >
              <span className="ib-icon">
                <Glyph slot={m.slot} size={14} />
                {m.status === 'ask' || m.helper_ask ? (
                  <span className="ib-mark ask">?</span>
                ) : m.status === 'error' ? (
                  <span className="ib-mark error">!</span>
                ) : (
                  <span className="ib-mark unread" />
                )}
              </span>
              <span className="ib-line">
                <b>{m.name ?? `#${m.number}`}</b> {rowLine(m, now)}
              </span>
              <span className="ib-age mono">{ago(m.status_since, now)}</span>
            </div>
          ))}
          <div className="island-foot mono">
            <span>{needs > ISLAND_ROWS ? `${t('+{n} more', { n: needs - ISLAND_ROWS })} · ` : ''}{summary.join(' · ') || t('nothing else')}</span>
            <span>{t('⌘0 inbox · ⌥space bar')}</span>
          </div>
        </div>
      )}
      <button
        className="pill glass"
        title={t('Open the input bar (⌥Space)')}
        aria-label={
          needs
            ? tn(needs, 'Open the input bar, ⌥Space. {n} mate needs you', 'Open the input bar, ⌥Space. {n} mates need you')
            : t('Open the input bar, ⌥Space')
        }
        onClick={() => bridge.showBar()}
        onMouseEnter={enter}
        onMouseLeave={away}
      >
        <kbd>⌥</kbd>
        <span className="pill-key">space</span>
        {mates.length > 0 && (
          <span className="pill-dots" aria-hidden>
            {[...mates]
              .sort((a, b) => a.number - b.number)
              .map((c) => (
                <span key={c.id} className={`pill-dot ${attentionOf(c, now) === 'later' ? 'later' : c.status}`} />
              ))}
          </span>
        )}
      </button>
    </div>
  )
}
