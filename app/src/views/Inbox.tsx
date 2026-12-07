// The inbox stack above the input bar (Mod+0, docs/DESIGN.md "Inbox"):
// t3code's Needs attention / Working / Snoozed / Settled list in ttyl
// glass. The highlighted row is the bar's target, so you just type to
// answer it; the keys live in Bar.tsx.

import { useEffect, useRef } from 'react'
import { Glyph } from '../lib/glyphs.tsx'
import { label } from '../lib/store.ts'
import { ago, GROUPS, rowLine, type Grouped, type LaterChoice, type SettledRow } from '../lib/inbox.ts'
import type { Attention, ArchivedMate, MateView } from '../lib/types.ts'
import { t } from '../lib/i18n/index.ts'
import { keyLabel } from '../lib/keys.ts'
import { hostTag, offlineLine, type Hosts } from '../lib/hosts.ts'
import { HostMark } from '../components/Tile.tsx'

/**
 * One selectable line: a mate in the roster, a settled session of one (⏎
 * resumes it), or an archived mate to reopen.
 */
export type InboxRow =
  | { kind: 'mate'; mate: MateView; group: Attention }
  | ({ kind: 'session' } & SettledRow)
  | { kind: 'archived'; archived: ArchivedMate }

export const rowId = (r: InboxRow) =>
  r.kind === 'mate' ? r.mate.id : r.kind === 'session' ? `session:${r.session.id}` : `archived:${r.archived.id}`

/** The rows ↑↓ walk, in order: every expanded group's. */
export function inboxRows(groups: Grouped, settled: SettledRow[], archived: ArchivedMate[], expanded: Set<Attention>): InboxRow[] {
  const out: InboxRow[] = []
  for (const g of GROUPS) {
    if (!expanded.has(g.id)) continue
    for (const m of groups[g.id]) out.push({ kind: 'mate', mate: m, group: g.id })
    if (g.id !== 'settled') continue
    for (const s of settled) out.push({ kind: 'session', ...s })
    for (const c of archived) out.push({ kind: 'archived', archived: c })
  }
  return out
}

/** A settled session's row: its mate, asleep, and what the session was. */
function SessionRow({ row, now, sel, onSelect, onOpen }: { row: SettledRow; now: number; sel: boolean; onSelect(): void; onOpen(): void }) {
  const { session: s, mate: m } = row
  return (
    <div
      className={`ib-row session${sel ? ' sel' : ''} settled`}
      role="option"
      aria-selected={sel}
      onMouseDown={(e) => (e.preventDefault(), onSelect())}
      onDoubleClick={onOpen}
    >
      <span className="ib-icon">
        <Glyph slot={m.slot} size={18} />
      </span>
      <span className="ib-text">
        <span className="ib-who">
          <span className="mono">#{m.number}</span> <b>{m.name ?? t('unnamed')}</b> <span className="ib-session">{s.title}</span>
        </span>
        <span className="ib-line">{s.last_message ?? t('No messages')}</span>
      </span>
      <span className="ib-age mono">{sel ? t('⏎ resume') : ago(s.updated_at, now)}</span>
    </div>
  )
}

interface Props {
  groups: Grouped
  settled: SettledRow[]
  archived: ArchivedMate[]
  expanded: Set<Attention>
  selected: string | null
  now: number
  later: { choices: LaterChoice[]; active: number } | null
  onSelect(row: InboxRow): void
  onOpen(row: InboxRow): void
  onToggle(group: Attention): void
  onLater(i: number): void
  /** The hub's hosts, for the host tag and the offline line. */
  hosts?: Hosts
}

const Moon = () => (
  <svg className="moon" viewBox="0 0 24 24" aria-hidden>
    <path d="M15.5 2.5A9.5 9.5 0 1 0 21.5 17 7.5 7.5 0 0 1 15.5 2.5Z" />
  </svg>
)

function MateRow({ m, group, now, sel, hosts, onSelect, onOpen }: { m: MateView; group: Attention; now: number; sel: boolean; hosts?: Hosts; onSelect(): void; onOpen(): void }) {
  const tag = hosts ? hostTag(hosts, m) : null
  const offline = hosts ? offlineLine(hosts, m, now) : null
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
      className={`ib-row${sel ? ' sel' : ''} ${group}${offline ? ' offline' : ''}`}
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
          <span className="mono">#{m.number}</span> <b>{m.name ?? t('unnamed')}</b>
          {tag && <HostMark tag={tag} inline />}
          <span className="ib-ws mono">{t('ws {n}', { n: m.workspace ?? 1 })}</span>
          {m.back && <span className="ib-back">{t('back')}</span>}
        </span>
        <span className="ib-line">{offline ?? rowLine(m, now)}</span>
      </span>
      <span className="ib-age mono">{ago(group === 'settled' && m.settled_since ? m.settled_since : m.status_since, now)}</span>
    </div>
  )
}

export function Inbox({ groups, settled, archived, expanded, selected, now, later, onSelect, onOpen, onToggle, onLater, hosts }: Props) {
  const list = useRef<HTMLDivElement>(null)
  useEffect(() => {
    list.current?.querySelector('.ib-row.sel')?.scrollIntoView({ block: 'nearest' })
  }, [selected])
  const count = (g: Attention) => groups[g].length + (g === 'settled' ? settled.length + archived.length : 0)
  return (
    <div className="inbox glass" role="dialog" aria-label={t('Inbox')}>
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
                      hosts={hosts}
                      group={g.id}
                      now={now}
                      sel={selected === m.id}
                      onSelect={() => onSelect({ kind: 'mate', mate: m, group: g.id })}
                      onOpen={() => onOpen({ kind: 'mate', mate: m, group: g.id })}
                    />
                  ))}
                  {g.id === 'settled' &&
                    settled.map((s) => {
                      const row: InboxRow = { kind: 'session', ...s }
                      return (
                        <SessionRow
                          key={s.session.id}
                          row={s}
                          now={now}
                          sel={selected === rowId(row)}
                          onSelect={() => onSelect(row)}
                          onOpen={() => onOpen(row)}
                        />
                      )
                    })}
                  {g.id === 'settled' &&
                    archived.map((c) => {
                      const row: InboxRow = { kind: 'archived', archived: c }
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
                              <b>{c.name ?? t('unnamed')}</b> <span className="ib-ws">{t('archived')}</span>
                            </span>
                            <span className="ib-line">{c.last_message ?? t('No messages')}</span>
                          </span>
                          <span className="ib-age mono">{sel ? '⏎ reopen' : ago(c.archived_at, now)}</span>
                        </div>
                      )
                    })}
                  {!count(g.id) && <div className="ib-empty dim">{g.id === 'needs_you' ? t('Nothing needs you.') : t('None.')}</div>}
                </>
              )}
            </div>
          )
        })}
      </div>
      {later && (
        <div className="ib-later" role="menu" aria-label={t('Talk later')}>
          <span className="dim mono">{t('Later:')}</span>
          {later.choices.map((c, i) => (
            <button key={c.label} className={`ib-later-btn${i === later.active ? ' active' : ''}`} onMouseDown={(e) => (e.preventDefault(), onLater(i))}>
              <span className="mono dim">{i + 1}</span> {c.label}
            </button>
          ))}
        </div>
      )}
      <div className="ib-foot mono">
        <span><b>↑↓</b> {t('move')}</span>
        <span><b>{t('type')}</b> {t('reply')}</span>
        <span><b>{keyLabel('Mod+O')}</b> {t('open box')}</span>
        <span><b>{keyLabel('Mod+L')}</b> {t('later')}</span>
        <span><b>{keyLabel('Mod+E')}</b> {t('settle')}</span>
        <span><b>⇥</b> {t('next group')}</span>
        <span><b>esc</b> {t('close')}</span>
      </div>
    </div>
  )
}

/** The label used when the selected row is named elsewhere. */
export const rowLabel = (r: InboxRow) => (r.kind === 'archived' ? (r.archived.name ?? t('archived mate')) : label(r.mate))
