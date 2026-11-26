// The inbox stack above the input bar (⌘0, docs/DESIGN.md "Inbox"):
// t3code's Needs attention / Working / Snoozed / Settled list in ttyl
// glass. The highlighted row is the bar's target, so you just type to
// answer it; the keys live in Bar.tsx.

import { useEffect, useRef } from 'react'
import { Glyph } from '../lib/glyphs.tsx'
import { label } from '../lib/store.ts'
import { ago, GROUPS, rowLine, type Grouped, type LaterChoice } from '../lib/inbox.ts'
import type { Attention, ClosedMate, MateView } from '../lib/types.ts'

/** One selectable line: an open mate, or a closed one to reopen. */
export type InboxRow = { kind: 'mate'; mate: MateView; group: Attention } | { kind: 'closed'; closed: ClosedMate }

export const rowId = (r: InboxRow) => (r.kind === 'mate' ? r.mate.id : `closed:${r.closed.id}`)

/** The rows ↑↓ walk, in order: every expanded group's. */
export function inboxRows(groups: Grouped, closed: ClosedMate[], expanded: Set<Attention>): InboxRow[] {
  const out: InboxRow[] = []
  for (const g of GROUPS) {
    if (!expanded.has(g.id)) continue
    for (const m of groups[g.id]) out.push({ kind: 'mate', mate: m, group: g.id })
    if (g.id === 'settled') for (const c of closed) out.push({ kind: 'closed', closed: c })
  }
  return out
}

interface Props {
  groups: Grouped
  closed: ClosedMate[]
  expanded: Set<Attention>
  selected: string | null
  now: number
  later: { choices: LaterChoice[]; active: number } | null
  onSelect(row: InboxRow): void
  onOpen(row: InboxRow): void
  onToggle(group: Attention): void
  onLater(i: number): void
}

const Moon = () => (
  <svg className="moon" viewBox="0 0 24 24" aria-hidden>
    <path d="M15.5 2.5A9.5 9.5 0 1 0 21.5 17 7.5 7.5 0 0 1 15.5 2.5Z" />
  </svg>
)

function MateRow({ m, group, now, sel, onSelect, onOpen }: { m: MateView; group: Attention; now: number; sel: boolean; onSelect(): void; onOpen(): void }) {
  const mark =
    m.later_until != null ? (
      <span className="ib-mark later"><Moon /></span>
    ) : m.status === 'ask' || m.helper_ask ? (
      <span className="ib-mark ask">?</span>
    ) : m.status === 'error' ? (
      <span className="ib-mark error">!</span>
    ) : group === 'needs_you' ? (
      <span className="ib-mark unread" />
    ) : null
  return (
    <div
      className={`ib-row${sel ? ' sel' : ''} ${group}`}
      role="option"
      aria-selected={sel}
      onMouseDown={(e) => (e.preventDefault(), onSelect())}
      onDoubleClick={onOpen}
    >
      <span className={`ib-icon${m.status === 'running' ? ' running' : ''}`}>
        <Glyph slot={m.slot} size={18} />
        {mark}
      </span>
      <span className="ib-text">
        <span className="ib-who">
          <span className="mono">#{m.number}</span> <b>{m.name ?? 'unnamed'}</b>
          <span className="ib-ws mono">ws {m.workspace ?? 1}</span>
          {m.back && <span className="ib-back">back</span>}
        </span>
        <span className="ib-line">{rowLine(m, now)}</span>
      </span>
      <span className="ib-age mono">{ago(group === 'settled' && m.settled_since ? m.settled_since : m.status_since, now)}</span>
    </div>
  )
}

export function Inbox({ groups, closed, expanded, selected, now, later, onSelect, onOpen, onToggle, onLater }: Props) {
  const list = useRef<HTMLDivElement>(null)
  useEffect(() => {
    list.current?.querySelector('.ib-row.sel')?.scrollIntoView({ block: 'nearest' })
  }, [selected])
  const count = (g: Attention) => groups[g].length + (g === 'settled' ? closed.length : 0)
  return (
    <div className="inbox glass" role="dialog" aria-label="Inbox">
      <div className="ib-list" role="listbox" ref={list}>
        {GROUPS.map((g) => {
          const open = expanded.has(g.id)
          return (
            <div key={g.id} className={`ib-group ${g.id}${open ? ' open' : ''}`}>
              <button className="ib-head mono" onMouseDown={(e) => (e.preventDefault(), onToggle(g.id))} aria-expanded={open}>
                <span>{g.label.toUpperCase()} ({count(g.id)})</span>
                <span className="ib-rule" />
                <span className="ib-chev">{open ? '⌃' : '⌄'}</span>
              </button>
              {open && (
                <>
                  {groups[g.id].map((m) => (
                    <MateRow
                      key={m.id}
                      m={m}
                      group={g.id}
                      now={now}
                      sel={selected === m.id}
                      onSelect={() => onSelect({ kind: 'mate', mate: m, group: g.id })}
                      onOpen={() => onOpen({ kind: 'mate', mate: m, group: g.id })}
                    />
                  ))}
                  {g.id === 'settled' &&
                    closed.map((c) => {
                      const row: InboxRow = { kind: 'closed', closed: c }
                      const sel = selected === rowId(row)
                      return (
                        <div
                          key={c.id}
                          className={`ib-row closed${sel ? ' sel' : ''}`}
                          role="option"
                          aria-selected={sel}
                          onMouseDown={(e) => (e.preventDefault(), onSelect(row))}
                          onDoubleClick={() => onOpen(row)}
                        >
                          <span className="ib-icon closed" />
                          <span className="ib-text">
                            <span className="ib-who">
                              <b>{c.name ?? 'unnamed'}</b> <span className="ib-ws">closed</span>
                            </span>
                            <span className="ib-line">{c.last_message ?? 'No messages'}</span>
                          </span>
                          <span className="ib-age mono">{sel ? '⏎ reopen' : ago(c.closed_at, now)}</span>
                        </div>
                      )
                    })}
                  {!count(g.id) && <div className="ib-empty dim">{g.id === 'needs_you' ? 'Nothing needs you.' : 'None.'}</div>}
                </>
              )}
            </div>
          )
        })}
      </div>
      {later && (
        <div className="ib-later" role="menu" aria-label="Talk later">
          <span className="dim mono">Later:</span>
          {later.choices.map((c, i) => (
            <button key={c.label} className={`ib-later-btn${i === later.active ? ' active' : ''}`} onMouseDown={(e) => (e.preventDefault(), onLater(i))}>
              <span className="mono dim">{i + 1}</span> {c.label}
            </button>
          ))}
        </div>
      )}
      <div className="ib-foot mono">
        <span><b>↑↓</b> move</span>
        <span><b>type</b> reply</span>
        <span><b>⌘O</b> open box</span>
        <span><b>⌘L</b> later</span>
        <span><b>⌘E</b> settle</span>
        <span><b>⇥</b> next group</span>
        <span><b>esc</b> close</span>
      </div>
    </div>
  )
}

/** The label used when the selected row is named elsewhere. */
export const rowLabel = (r: InboxRow) => (r.kind === 'mate' ? label(r.mate) : (r.closed.name ?? 'closed mate'))
