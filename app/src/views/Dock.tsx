// The mate dock: a grid of 40 px icons in the top-left of the screen.
// Never takes focus; click-through outside the icons (docs/DESIGN.md).

import { useEffect, useRef, useState } from 'react'
import { useHitRegions } from '../lib/hit.ts'
import type { Bridge } from '../lib/bridge.ts'
import { Glyph, tintVar } from '../lib/glyphs.tsx'
import type { Target } from '../lib/routing.ts'
import { ago, label, type DaemonState } from '../lib/store.ts'
import type { MateView } from '../lib/types.ts'
import { StatusRing } from '../components/StatusRing.tsx'
import { MateStatus } from '../components/MateStatus.tsx'

const DAY = 24 * 3600_000

interface Props {
  bridge: Bridge
  state: DaemonState
  target: Target[]
  setTarget(t: Target[]): void
}

export function Dock({ bridge, state, target, setTarget }: Props) {
  const [hover, setHover] = useState<{ c: MateView; x: number; y: number } | null>(null)
  const [menu, setMenu] = useState<{ c: MateView; x: number; y: number; confirm?: boolean } | null>(null)
  const [renaming, setRenaming] = useState<string | null>(null)
  const root = useRef<HTMLDivElement>(null)

  // Tell the shell which parts of the window take clicks.
  useHitRegions(bridge, root, '.dock-icon, .dock-label, .menu')

  useEffect(() => {
    if (!menu) return
    const close = () => setMenu(null)
    // Enter confirms "Close mate"; any other key dismisses the menu.
    const onKey = (e: KeyboardEvent) => {
      if (menu.confirm && e.key === 'Enter') return
      close()
    }
    window.addEventListener('blur', close)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('blur', close)
      window.removeEventListener('keydown', onKey)
    }
  }, [menu])

  const targeted = (id: string) => target.some((t) => t.kind === 'all' || (t.kind === 'mate' && t.id === id))

  function click(c: MateView, e: React.MouseEvent) {
    setMenu(null)
    if (e.metaKey) {
      const has = target.some((t) => t.kind === 'mate' && t.id === c.id)
      const base = target.filter((t) => t.kind === 'mate')
      setTarget(has ? base.filter((t) => t.kind === 'mate' && t.id !== c.id) : [...base, { kind: 'mate', id: c.id }])
      return
    }
    setTarget([{ kind: 'mate', id: c.id }])
    bridge.openBox(c.id, { focus: true })
  }

  async function act(what: string, c: MateView) {
    // window.confirm() never shows in the app's webview, so closing asks
    // inside the menu instead.
    if (what === 'close') return setMenu((m) => (m ? { ...m, confirm: true } : m))
    setMenu(null)
    if (what === 'rename') setRenaming(c.id)
    if (what === 'minimize') bridge.hideBox(c.id)
    if (what === 'close-now') {
      await bridge.hideBox(c.id).catch(() => {})
      await bridge.api('DELETE', `/v1/mates/${c.id}`).catch(() => {})
    }
  }

  return (
    <div ref={root} style={{ height: '100%' }} onMouseLeave={() => setHover(null)}>
      <div className="dock" role="toolbar" aria-label="Mates">
        {state.mates.map((c) => {
          const dimmed = c.status === 'waiting' && Date.now() - c.status_since > DAY
          return (
            <button
              key={c.id}
              className={`dock-icon glass${targeted(c.id) ? ' targeted' : ''}${dimmed ? ' dimmed' : ''}`}
              aria-label={`ttyl ${c.number}, ${c.name ?? 'unnamed'}, ${c.status}${c.status_note ? `, ${c.status_note}` : ''}${c.status_emoji && c.status !== 'error' ? `, ${c.status_emoji}` : ''}`}
              onClick={(e) => click(c, e)}
              onDoubleClick={() => bridge.openBox(c.id, { focus: true, expand: true })}
              onContextMenu={(e) => {
                e.preventDefault()
                setHover(null)
                setMenu({ c, x: e.clientX, y: e.clientY })
              }}
              onMouseEnter={(e) => {
                // The label slides out to the right of the whole grid so it
                // never covers a neighbour.
                const r = e.currentTarget.getBoundingClientRect()
                const grid = e.currentTarget.parentElement!.getBoundingClientRect()
                setHover({ c, x: grid.right + 8, y: r.top + 2 })
              }}
            >
              <Glyph slot={c.slot} />
              <span className="num">{c.number}</span>
              <StatusRing status={c.status} />
              <Badge c={c} />
              {c.status === 'waiting' && c.unread > 0 && (
                <span className="unread" style={{ background: tintVar(c.slot) }} />
              )}
              {state.passed.has(c.id) && <span className="passed">✓</span>}
            </button>
          )
        })}
      </div>

      {hover && !menu && (
        <div className="dock-label glass" style={{ left: hover.x, top: hover.y }}>
          {(() => {
            const c = state.mates.find((x) => x.id === hover.c.id) ?? hover.c
            return (
              <>
                <div>
                  <span className="mono">#{c.number}</span> {c.name ?? 'unnamed'} · {c.status} · {ago(c.status_since)}
                </div>
                {c.status === 'running' || c.status === 'stalled' ? (
                  <MateStatus mate={c} className="mate-status" />
                ) : (
                  c.status_note && <div className="note">{c.status_note}</div>
                )}
              </>
            )
          })()}
        </div>
      )}

      {menu && (
        <div className="menu glass" style={{ left: menu.x, top: menu.y }} role="menu">
          {menu.confirm ? (
            <>
              <div className="menu-note">
                Close <b>{label(menu.c)}</b>? It saves its memory, then its session ends.
              </div>
              <button className="danger" autoFocus onClick={() => act('close-now', menu.c)}>
                Close mate
              </button>
              <button onClick={() => setMenu(null)}>Cancel</button>
            </>
          ) : (
            <>
              <button onClick={() => act('rename', menu.c)}>Rename…</button>
              <button onClick={() => act('minimize', menu.c)}>Minimize</button>
              <hr />
              <button onClick={() => act('close', menu.c)}>Close mate…</button>
            </>
          )}
        </div>
      )}

      {renaming && (
        <RenameField
          mate={state.mates.find((c) => c.id === renaming)!}
          onDone={async (name) => {
            const id = renaming
            setRenaming(null)
            if (name !== null) await bridge.api('PATCH', `/v1/mates/${id}`, { name }).catch((e) => alert(String(e)))
          }}
        />
      )}
    </div>
  )
}

/**
 * The top-right corner badge. `error` is always the red "!" and `ask` keeps
 * its amber, so the two states that need the owner read at a glance; a
 * mate's emoji only changes what sits inside (docs/DESIGN.md, "Badge emoji").
 */
function Badge({ c }: { c: MateView }) {
  if (c.status === 'error') return <span className="badge error">!</span>
  const emoji = c.status_emoji
  if (c.status === 'ask') {
    return emoji ? (
      <span className="badge ask emoji" aria-hidden>
        {emoji}
      </span>
    ) : (
      <span className="badge ask">?</span>
    )
  }
  if (!emoji || c.status === 'stalled') return null
  return (
    <span className="badge emoji" aria-hidden>
      {emoji}
    </span>
  )
}

function RenameField({ mate, onDone }: { mate: MateView; onDone(name: string | null): void }) {
  const [value, setValue] = useState(mate?.name ?? '')
  if (!mate) return null
  return (
    <div className="menu glass" style={{ left: 16, top: 12 + Math.ceil(mate.number / 3) * 48 }}>
      <input
        autoFocus
        className="mono"
        value={value}
        maxLength={16}
        placeholder={`name for #${mate.number}`}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') onDone(value.trim())
          if (e.key === 'Escape') onDone(null)
        }}
        onBlur={() => onDone(null)}
        style={{ border: 0, outline: 'none', background: 'transparent', color: 'var(--text)', padding: '6px 8px', width: 170 }}
      />
    </div>
  )
}
