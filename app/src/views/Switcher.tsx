// The box's session switcher (docs/PROJECTS-PHASE-6.md, 6.4): Mod+Shift+S or the
// header's session chip opens it under the header, as wide as the box. It
// lists New session, this mate's sessions and the project's backlog, typed
// to filter, so a mate moves to other work in a few keys.

import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react'
import type { Bridge } from '../lib/bridge.ts'
import { AgentIcon } from '../components/AgentIcon.tsx'
import { pickUp, useBacklog } from '../lib/backlog.ts'
import { keyIndex, matches } from '../lib/keys.ts'
import { firstPick, nextGroup, switcherRows, type SwitcherRow } from '../lib/sessions.ts'
import { ago, label } from '../lib/store.ts'
import type { MateView, SessionView } from '../lib/types.ts'
import { t } from '../lib/i18n/index.ts'

const PAGE = 60

const rowKey =(r: SwitcherRow) => (r.kind === 'new' ? 'new' : `${r.kind}:${r.session.id}`)

export function Switcher({
  bridge,
  mate,
  sessions,
  project,
  projectOf,
  onSwitched,
  onClose,
}: {
  bridge: Bridge
  mate: MateView
  /** The mate's own sessions (lib/sessions.ts). */
  sessions: SessionView[]
  /** The project whose backlog it lists: where the mate works now. */
  project: number
  /** A session's project, when it isn't the mate's own workspace. */
  projectOf(s: SessionView): string | null
  /** The mate moved to another conversation: the box shows it. */
  onSwitched(): void
  onClose(): void
}) {
  const backlog = useBacklog(bridge, project)
  const [query, setQuery] = useState('')
  const rows = useMemo(() => switcherRows(sessions, mate.session, backlog, query), [sessions, mate.session, backlog, query])
  // The row the owner moved to, by key; until then, and after typing, the
  // switcher's pick, so the lists coming in move it and keep a chosen row.
  const [chosen, setChosen] = useState<string | null>(null)
  const at = chosen === null ? -1 : rows.findIndex((r) => rowKey(r) === chosen)
  const here = at < 0 ? firstPick(rows) : at
  const setAt = (i: number) => setChosen(rowKey(rows[i]!))
  // Hundreds of sessions: past the first page, only the rows around the
  // selection render until the scroll reaches them, so the switcher opens,
  // and ⇥ jumps to the backlog, at once.
  const [room, setRoom] = useState(PAGE)
  const near = (i: number) => i < room || Math.abs(i - here) < PAGE / 2
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const field = useRef<HTMLInputElement>(null)
  useEffect(() => void field.current?.focus({ preventScroll: true }), [])
  // Scrolling returns a promise in newer engines: an effect must return nothing.
  useEffect(() => void document.getElementById(`sw-${mate.id}-${here}`)?.scrollIntoView?.({ block: 'nearest' }), [here])

  const ownTotal = sessions.length
  const backlogTotal = backlog.filter((s) => s.state === 'backlog').length
  const ownShown = rows.filter((r) => r.kind === 'own').length
  const backlogShown = rows.length - 1 - ownShown

  /** The input bar asks which mate gets it. */
  const reassign = (s: SessionView) => (onClose(), bridge.askReassign(s))
  const act = async (r: SwitcherRow) => {
    if (busy) return
    // The mate is in it already.
    if (r.kind === 'own' && r.current) return (onClose(), void bridge.focusBar())
    setBusy(true)
    setError(null)
    try {
      if (r.kind === 'new') await bridge.api('POST', `/v1/mates/${mate.id}/clear`)
      else if (r.kind === 'own') await bridge.api('POST', `/v1/mates/${mate.id}/sessions/${r.session.id}/resume`)
      else await pickUp(bridge, r.session, mate)
      onSwitched()
      onClose()
      void bridge.focusBar()
    } catch (e) {
      setError(String((e as Error).message ?? e))
      setBusy(false)
    }
  }
  const onKey = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    const move = keyIndex(e, 'sessions-move')
    const group = keyIndex(e, 'sessions-group')
    const row = rows[here]
    if (move >= 0) (e.preventDefault(), setAt((move === 1 ? here + 1 : here - 1 + rows.length) % rows.length))
    else if (group >= 0) (e.preventDefault(), setAt(nextGroup(rows, here, group === 0 ? 1 : -1)))
    else if (matches(e, 'sessions-resume')) (e.preventDefault(), row && void act(row))
    else if (matches(e, 'sessions-reassign') && row?.kind === 'own' && e.currentTarget.selectionStart === query.length) (e.preventDefault(), reassign(row.session))
    else if (matches(e, 'sessions-close')) (e.preventDefault(), e.stopPropagation(), onClose())
  }

  const name = mate.name ?? label(mate)
  const heads = {
    own: [t("{name}'s sessions", { name }), ownShown === ownTotal ? ownTotal : t('{n} of {total}', { n: ownShown, total: ownTotal })],
    backlog: [t('From the backlog'), backlogShown === backlogTotal ? backlogTotal : t('{n} of {total}', { n: backlogShown, total: backlogTotal })],
  }
  const list: ReactNode[] = []
  let skipped = 0
  let group: SwitcherRow['kind'] | null = null
  const gap = (at: number) => skipped && list.push(<div key={`gap-${at}`} className="switcher-gap">{t('{n} more', { n: skipped })}</div>)
  rows.forEach((r, i) => {
    if (!near(i)) return void skipped++
    gap(i)
    skipped = 0
    if (r.kind !== 'new' && r.kind !== group)
      list.push(
        <div key={`head-${r.kind}`} className="switcher-group" role="presentation">
          <span>{heads[r.kind][0]}</span>
          <span>{heads[r.kind][1]}</span>
        </div>,
      )
    group = r.kind
    list.push(rowView(r, i))
  })
  gap(rows.length)

  function rowView(r: SwitcherRow, i: number) {
    const on = i === here
    return (
      <button
        key={rowKey(r)}
        id={`sw-${mate.id}-${i}`}
        role="option"
        aria-selected={on}
        className={`switcher-row${on ? ' active' : ''}${r.kind === 'own' && r.current ? ' current' : ''}`}
        disabled={busy}
        tabIndex={-1}
        title={r.kind === 'new' ? undefined : (r.session.last_message ?? undefined)}
        onMouseEnter={() => setAt(i)}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => void act(r)}
      >
        {r.kind === 'new' ? (
          <>
            <span className="sw-title">{t('New session')}</span>
            <span className="dim mono sw-hint">/clear</span>
          </>
        ) : (
          <>
            <AgentIcon agent={r.session.imported?.agent ?? r.session.agent} size={11} />
            <span className="sw-text">
              <span className="sw-title">{r.session.title}</span>
              {r.kind === 'own' && r.session.outcome && <span className="sw-outcome">{r.session.outcome}</span>}
            </span>
            {r.kind === 'own' && projectOf(r.session) && <span className="dim sw-ws">{projectOf(r.session)}</span>}
            {r.kind === 'own' && r.current && <span className="sw-current">{t('current')}</span>}
            {on ? (
              <span className="dim sw-hint">{r.kind === 'backlog' ? t('⏎ pick up') : r.current ? t('→ reassign') : t('⏎ resume · → reassign')}</span>
            ) : (
              <span className="dim">{ago(r.session.imported?.last_active ?? r.session.updated_at)}</span>
            )}
          </>
        )}
      </button>
    )
  }

  return (
    <div className="switcher" onBlur={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && onClose()}>
      <div className="switcher-find">
        <input
          ref={field}
          value={query}
          placeholder={t('Find a session…')}
          aria-label={t('Find a session')}
          role="combobox"
          aria-expanded
          aria-controls="switcher-list"
          aria-activedescendant={`sw-${mate.id}-${here}`}
          spellCheck={false}
          onChange={(e) => (setQuery(e.target.value), setChosen(null))}
          onKeyDown={onKey}
        />
        <span className="switcher-keys">{t('⇥ next group · Esc closes')}</span>
      </div>
      <div className="switcher-list" id="switcher-list" role="listbox"
        aria-label={t('Sessions')}
        onScroll={(e) => {
          const l = e.currentTarget
          if (room < rows.length && l.scrollTop + l.clientHeight > l.scrollHeight - 200) setRoom(room + PAGE)
        }}
      >
        {list}
        {rows.length === 1 && query.trim() && <div className="menu-note">{t('No session matches “{query}”.', { query: query.trim() })}</div>}
        {rows.length === 1 && !query.trim() && <div className="menu-note">{t('Nothing saved yet. /clear saves this session and starts a new one.')}</div>}
      </div>
      {error && <div className="menu-note error">{error}</div>}
    </div>
  )
}
