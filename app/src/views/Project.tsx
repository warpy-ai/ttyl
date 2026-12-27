// The project view (docs/PROJECTS-PHASE-6.md, 6.3): Mod+P shows the current
// project as a sheet, Mod+K "Open {project}" any project. Three columns, the
// roster, the backlog and the project's other sessions, read one model
// (lib/project.ts, `projectModel`), so a mate's key here is the key that
// reaches it. ⇥ moves between columns, ↑↓ between rows, typing filters the
// column, and each row's action has a key (lib/keys.ts, `sheet:project`).
// A pickup moves its row from Backlog to Sessions while the sheet is open.

import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { AgentIcon } from '../components/AgentIcon.tsx'
import { RouteLog } from '../components/RouteLog.tsx'
import type { Bridge } from '../lib/bridge.ts'
import { agentOf, agentView } from '../lib/agents.ts'
import { pickUp, pickupActions, useBacklog } from '../lib/backlog.ts'
import { Glyph } from '../lib/glyphs.tsx'
import { resumeBadge } from '../lib/import.ts'
import { ago } from '../lib/inbox.ts'
import { hint, keyIndex, keyLabel, matches, type KeyId } from '../lib/keys.ts'
import type { PaletteAction } from '../lib/palette.ts'
import { lastActive, mateOnKey, matchesQuery, projectModel, useProjectSessions, type RosterRow } from '../lib/project.ts'
import { canInvite, rosterCalls } from '../lib/roster.ts'
import { statusLabel } from '../lib/status.ts'
import { label, useWorkspaceList, type DaemonState } from '../lib/store.ts'
import type { MateView, SessionState, SessionView } from '../lib/types.ts'
import { t } from '../lib/i18n/index.ts'
import { Palette } from './Palette.tsx'

type Col = 'roster' | 'backlog' | 'sessions'
const COLS: readonly Col[] = ['roster', 'backlog', 'sessions']

/** The roster picker open under a row: who picks a session up, who gets it, or which global mate joins. */
type Picker = { kind: 'pickup' | 'reassign'; session: SessionView } | { kind: 'invite' }

/** The sheet's keys, in the order a press is matched. */
const SHEET_KEYS = ['project-column', 'project-move', 'project-enter', 'project-pick', 'project-lead', 'project-invite', 'project-remove', 'project-new', 'project-reassign'] as const satisfies readonly KeyId[]
type SheetKey = (typeof SHEET_KEYS)[number]
/** A key's action; `false` lets the press through (a digit typed into a filter). */
type Act = (i: number) => void | false

/** Where the cursor is in a column: its row, and where that row was, for when the row leaves. */
type Cursor = { id: string | null; i: number }

/** Rows a column renders at first, and adds as it scrolls: a backlog of 500 paints a window of it. */
const WINDOW = 40

const agentName = (id: string) => agentView(id)?.label ?? id
const sessionAgent = (s: SessionView) => s.imported?.agent ?? s.agent
const errorText = (e: unknown) => String((e as Error).message ?? e)

function stateLabel(s: SessionState): string {
  switch (s) {
    case 'active':
      return t('active')
    case 'waiting':
      return t('waiting')
    case 'done':
      return t('done')
    case 'archived':
      return t('archived')
    case 'backlog':
      return t('backlog')
  }
}

/** Whether `folder` is the project's first folder: a `~/` path matches the absolute one it ends like. */
function sameFolder(folder: string, first: string | undefined): boolean {
  if (!first) return false
  const trim = (p: string) => p.replace(/\/+$/, '')
  const [a, b] = [trim(folder), trim(first)]
  return a === b || (a.startsWith('~/') && b.endsWith(a.slice(1))) || (b.startsWith('~/') && a.endsWith(b.slice(1)))
}

export function ProjectSheet({ bridge, state, n }: { bridge: Bridge; state: DaemonState; n: number }) {
  const workspaces = useWorkspaceList(bridge)
  const ws = workspaces.get(n)
  const names = useMemo(() => new Map([...workspaces.values()].flatMap((w) => (w.name ? [[w.n, w.name] as const] : []))), [workspaces])
  const backlog = useBacklog(bridge, n)
  const others = useProjectSessions(bridge, n)
  const model = useMemo(
    () => projectModel(ws ?? { n, name: null, dir: null }, state.mates, backlog, others.sessions),
    [ws, n, state.mates, backlog, others.sessions],
  )
  const mateById = useMemo(() => new Map(state.mates.map((m) => [m.id, m])), [state.mates])

  const [col, setCol] = useState<Col>('roster')
  const [query, setQuery] = useState<Record<Col, string>>({ roster: '', backlog: '', sessions: '' })
  const [at, setAt] = useState<Record<Col, Cursor>>({ roster: { id: null, i: 0 }, backlog: { id: null, i: 0 }, sessions: { id: null, i: 0 } })
  const [picker, setPicker] = useState<Picker | null>(null)
  // The routing history in place of the columns (Mod+Y).
  const [routes, setRoutes] = useState(false)
  const [shown, setShown] = useState<Record<Col, number>>({ roster: WINDOW, backlog: WINDOW, sessions: WINDOW })
  const [note, setNote] = useState<{ text: string; error?: boolean } | null>(null)
  const inputs = useRef<Partial<Record<Col, HTMLInputElement | null>>>({})
  // Ages read this clock, which moves every 30 s: a keystroke redraws no row.
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(timer)
  }, [])

  // Esc closes the sheet wherever the keyboard is; a picker's own Esc closes the picker first.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.defaultPrevented && matches(e, 'project-close')) (e.preventDefault(), void bridge.hideProject())
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [bridge])

  // The active column's filter has the keyboard from the commit that opens the sheet or closes a
  // picker, so the next key lands in it; Window.tsx leaves a sheet's own focus alone.
  useLayoutEffect(() => {
    if (!picker && !routes) inputs.current[col]?.focus()
  }, [col, picker, routes])

  const holder =(s: SessionView) => (s.mate_id ? mateById.get(s.mate_id) : undefined)
  const rows = {
    roster: model.roster.filter((r) => matchesQuery(query.roster, label(r.mate), r.mate.role, agentName(agentOf(r.mate.model).id), r.session?.title)),
    backlog: model.backlog.filter((s) => matchesQuery(query.backlog, s.title, agentName(sessionAgent(s)))),
    sessions: model.sessions.filter((s) => {
      const c = holder(s)
      return matchesQuery(query.sessions, s.title, agentName(s.agent), c && label(c))
    }),
  }
  const ids: Record<Col, string[]> = {
    roster: rows.roster.map((r) => r.mate.id),
    backlog: rows.backlog.map((s) => s.id),
    sessions: rows.sessions.map((s) => s.id),
  }
  /** The cursor's index in column `c`: its row, or where it was when that row left. */
  const indexIn = (c: Col) => {
    const i = ids[c].indexOf(at[c].id ?? '')
    return i >= 0 ? i : Math.max(0, Math.min(at[c].i, ids[c].length - 1))
  }
  const cursor = indexIn(col)
  const rosterRow = col === 'roster' ? rows.roster[cursor] : undefined
  const session = col === 'backlog' ? rows.backlog[cursor] : col === 'sessions' ? rows.sessions[cursor] : undefined

  useEffect(() => {
    document.getElementById(rowId(col, ids[col][cursor] ?? ''))?.scrollIntoView({ block: 'nearest' })
  }, [col, ids[col][cursor]])
  // A filter that leaves the Sessions column short reads further back.
  useEffect(() => {
    if (others.more && rows.sessions.length < 30) others.loadMore()
  }, [others.more, rows.sessions.length])

  const moveTo = (c: Col, i: number) => setAt((a) => ({ ...a, [c]: { id: ids[c][i] ?? null, i } }))
  const say = (done: Promise<string>) => void done.then((text) => setNote({ text }), (e) => setNote({ text: errorText(e), error: true }))
  const roster = rosterCalls(bridge, names)

  /** Mate `c`'s box, with the input bar addressing it; the sheet closes. */
  async function openMate(c: MateView) {
    await bridge.hideProject()
    bridge.setTarget([{ kind: 'mate', id: c.id }])
    await bridge.openBox(c.id, { focus: true })
  }
  /** Session `s` in its mate's box, resumed first when the mate is in another one. */
  async function openSession(s: SessionView) {
    const c = holder(s)
    if (!c) return setNote({ text: t('No open mate holds “{title}”.', { title: s.title }), error: true })
    try {
      if (c.session !== s.id) await bridge.api('POST', `/v1/mates/${c.id}/sessions/${s.id}/resume`)
      await openMate(c)
    } catch (e) {
      setNote({ text: errorText(e), error: true })
    }
  }
  /** Mate `c` picks `s` up; Sessions' cursor waits on it, so ⇥ ⏎ opens it (the mate's old session moves up too). */
  function give(s: SessionView, c: MateView) {
    setAt((a) => ({ ...a, sessions: { id: s.id, i: 0 } }))
    say(pickUp(bridge, s, c).then(() => t('{name} picked up “{title}”.', { name: label(c), title: s.title })))
  }
  function reassign(s: SessionView, c: MateView) {
    say(bridge.api('POST', `/v1/sessions/${s.id}/reassign`, { mate_id: c.id }).then(() => t('Reassigned “{title}” to {name}.', { title: s.title, name: label(c) })))
  }
  function invite() {
    if (!state.mates.some((m) => canInvite(m, n))) return setNote({ text: t('No global mate to invite: make one global from its menu first.'), error: true })
    setPicker({ kind: 'invite' })
  }
  async function newMate() {
    await bridge.hideProject()
    bridge.setWorkspace(n)
    bridge.setTarget([{ kind: 'new', name: '' }])
  }

  /** What each key does, per column; `any` works in every column. */
  const acts: Record<Col | 'any', Partial<Record<SheetKey, Act>>> = {
    any: {
      'project-column': (i) => {
        const next = COLS[(COLS.indexOf(col) + (i === 0 ? 1 : COLS.length - 1)) % COLS.length]!
        // Focus moves inside the ⇥ press, so a key typed straight after it lands in the new column.
        inputs.current[next]?.focus()
        setCol(next)
        setNote(null)
      },
      'project-move': (i) => moveTo(col, Math.max(0, Math.min(ids[col].length - 1, cursor + (i === 1 ? 1 : -1)))),
      'project-invite': () => invite(),
      'project-new': () => void newMate(),
    },
    roster: {
      'project-enter': () => void (rosterRow && openMate(rosterRow.mate)),
      'project-lead': () => {
        if (!rosterRow) return
        if (rosterRow.lead) return setNote({ text: t('{name} already leads {project}.', { name: label(rosterRow.mate), project: model.name }) })
        say(roster.makeLead(rosterRow.mate, n))
      },
      'project-remove': () => {
        if (!rosterRow) return
        if (!rosterRow.guest) return setNote({ text: t('{name} is this project’s own mate: only a guest can be removed here.', { name: label(rosterRow.mate) }), error: true })
        say(roster.uninvite(rosterRow.mate, n))
      },
    },
    backlog: {
      'project-enter': () => void (session && setPicker({ kind: 'pickup', session })),
      'project-pick': (i) => {
        if (query.backlog) return false
        const c = mateOnKey(model.roster, i + 1)
        if (!session) return
        if (!c) return setNote({ text: t('No mate on {k} in {project}.', { k: i + 1, project: model.name }), error: true })
        give(session, c)
      },
    },
    sessions: {
      'project-enter': () => void (session && openSession(session)),
      'project-reassign': () => void (session && setPicker({ kind: 'reassign', session })),
    },
  }

  const onKeyDown = (e: React.KeyboardEvent) => {
    // The picker's field has the keyboard while it is open.
    if (picker) return
    if (keyIndex(e, 'project-routes') >= 0) {
      e.preventDefault()
      setRoutes((r) => !r)
      return
    }
    // The history keeps its own keys.
    if (routes) return
    for (const id of SHEET_KEYS) {
      const i = keyIndex(e, id)
      if (i < 0) continue
      const act = acts[col][id] ?? acts.any[id]
      if (!act || act(i) === false) return
      e.preventDefault()
      return
    }
  }

  /** The picker's rows: a roster by key, or the global mates that can join. */
  function pickerActions(p: Picker): PaletteAction[] {
    if (p.kind === 'pickup') return pickupActions(model.roster, give, p.session)
    if (p.kind === 'reassign')
      return model.roster
        .filter((r) => r.mate.id !== p.session.mate_id)
        .map((r) => ({
          id: `move:${r.mate.id}`,
          group: 'Mates' as const,
          label: label(r.mate),
          hint: r.mate.role ?? statusLabel(r.mate.status),
          keys: r.key ? hint('pick', r.key - 1) : undefined,
          run: () => reassign(p.session, r.mate),
        }))
    return state.mates
      .filter((m) => canInvite(m, n))
      .sort((a, b) => a.number - b.number)
      .map((m, i) => ({
        id: `invite:${m.id}`,
        group: 'Mates' as const,
        label: label(m),
        hint: m.role ?? statusLabel(m.status),
        keys: i < 9 ? hint('pick', i) : undefined,
        run: () => say(roster.invite(m, n)),
      }))
  }
  const pickerAt = (c: Col): boolean => !!picker && (picker.kind === 'invite' ? c === 'roster' : picker.kind === 'pickup' ? c === 'backlog' : c === 'sessions')
  const pickerView = picker && (
    <>
      <Palette
        key={picker.kind}
        actions={pickerActions(picker)}
        digits
        placeholder={
          picker.kind === 'invite'
            ? t('Invite which global mate? 1–9 or a name, then ⏎')
            : picker.kind === 'pickup'
              ? t('Who picks up “{title}”? 1–9 or a name, then ⏎', { title: picker.session.title })
              : t('Reassign “{title}” to… 1–9 or a name, then ⏎', { title: picker.session.title })
        }
        onClose={() => setPicker(null)}
      />
    </>
  )

  const sessionsCount = `${model.sessions.length}${others.more ? '+' : ''}`
  const heads: Record<Col, { title: string; count: number | string; empty: string }> = {
    roster: { title: t('Roster'), count: model.roster.length, empty: t('No mates here yet. {key} starts one.', { key: keyLabel('Mod+N') }) },
    backlog: { title: t('Backlog'), count: model.backlog.length, empty: t('Nothing in the backlog. {key} Import projects… brings sessions in.', { key: keyLabel('Mod+K') }) },
    sessions: { title: t('Sessions'), count: sessionsCount, empty: t('No sessions here yet.') },
  }
  const foot: Record<Col, string> = {
    roster: t('⏎ open · {key} make lead · {key2} invite · {key3} remove guest · {key4} new mate', { key: keyLabel('Mod+Shift+L'), key2: keyLabel('Mod+I'), key3: keyLabel('Mod+Backspace'), key4: keyLabel('Mod+N') }),
    backlog: t('⏎ pick up · 1–9 to that mate · {key} new mate', { key: keyLabel('Mod+N') }),
    sessions: t('⏎ open in its box · {key} reassign', { key: keyLabel('Mod+R') }),
  }

  /** The rows column `c` renders: its window, stretched to keep the cursor and the rows under it in. */
  const windowOf = (c: Col) => Math.max(shown[c], indexIn(c) + 20)
  const items: Record<Col, () => React.ReactNode[]> = {
    roster: () => rows.roster.slice(0, windowOf('roster')).map((r) => <RosterItem r={r} />),
    backlog: () => rows.backlog.slice(0, windowOf('backlog')).map((s) => <BacklogItem s={s} first={model.dirs[0]} now={now} />),
    sessions: () => rows.sessions.slice(0, windowOf('sessions')).map((s) => <SessionItem s={s} holder={holder(s)} now={now} />),
  }
  /** Near a column's foot: it renders more rows, then Sessions reads further back. */
  const onScroll = (c: Col) => (e: React.UIEvent<HTMLElement>) => {
    const el = e.currentTarget
    if (el.scrollTop + el.clientHeight < el.scrollHeight - 240) return
    if (windowOf(c) < ids[c].length) setShown((s) => ({ ...s, [c]: windowOf(c) + WINDOW }))
    else if (c === 'sessions') others.loadMore()
  }

  return (
    <div className="project-sheet glass" role="dialog" aria-label={t('Project {name}', { name: model.name })} onKeyDown={onKeyDown}>
      <header>
        <b className="project-name">{model.name}</b>
        {model.dirs.length > 0 && <span className="mono dim dirs">{model.dirs.join(' · ')}</span>}
        <span className="mono dim counts">
          {t('{mates} mates · {backlog} in backlog · {sessions} sessions', { mates: model.roster.length, backlog: model.backlog.length, sessions: sessionsCount })}
        </span>
        <button
          className={`chip routes-toggle${routes ? ' on' : ''}`}
          aria-pressed={routes}
          title={t('Routing history: each message sent to the project and who got it ({key})', { key: hint('project-routes')! })}
          onClick={() => (setPicker(null), setRoutes((r) => !r))}
        >
          {t('Routing')}
        </button>
        <button className="icon" aria-label={t('Close')} title={t('Close (Esc)')} onClick={() => void bridge.hideProject()}>
          ×
        </button>
      </header>
      {routes ? (
        <div className="project-cols routes">
          <RouteLog
            bridge={bridge}
            n={n}
            now={now}
            onOpen={(id) => {
              const c = mateById.get(id)
              if (c) void openMate(c)
            }}
            nameOf={(id) => (mateById.get(id) ? label(mateById.get(id)!) : id)} />
        </div>
      ) : (
      <div className="project-cols">
        {COLS.map((c) => {
          const list = items[c]()
          const here = indexIn(c)
          return (
            <section key={c} className={`project-col ${c}${c === col ? ' on' : ''}`} aria-label={heads[c].title}>
              <div className="project-head">
                <span>{heads[c].title}</span>
                <span className="mono">{heads[c].count}</span>
              </div>
              <input
                ref={(el) => void (inputs.current[c] = el)}
                className="project-find"
                value={query[c]}
                placeholder={t('Type to filter')}
                aria-label={t('Filter {column}', { column: heads[c].title })}
                aria-controls={`project-${c}`}
                aria-activedescendant={c === col && ids[c][here] ? rowId(c, ids[c][here]!) : undefined}
                onFocus={() => setCol(c)}
                onChange={(e) => {
                  const q = e.target.value
                  setQuery((x) => ({ ...x, [c]: q }))
                  setAt((a) => ({ ...a, [c]: { id: null, i: 0 } }))
                }}
              />
              <ul
                id={`project-${c}`}
                className="project-rows"
                role="listbox"
                aria-label={heads[c].title}
                onScroll={onScroll(c)}
              >
                {list.map((item, i) => [
                  <li
                    key={ids[c][i]}
                    id={rowId(c, ids[c][i]!)}
                    role="option"
                    aria-selected={c === col && i === here}
                    className={`project-row${i === here ? ' cursor' : ''}`}
                    onMouseDown={(e) => (e.preventDefault(), setCol(c), moveTo(c, i), inputs.current[c]?.focus())}
                    onDoubleClick={() => acts[c]['project-enter']?.(0)}
                  >
                    {item}
                  </li>,
                  i === here && pickerAt(c) && (
                    <li key="pick" className="project-pick" role="presentation">
                      {pickerView}
                    </li>
                  ),
                ])}
                {pickerAt(c) && !list.length && (
                  <li key="pick" className="project-pick" role="presentation">
                    {pickerView}
                  </li>
                )}
                {!list.length && <li className="project-empty dim">{query[c] ? t('Nothing matches.') : heads[c].empty}</li>}
              </ul>
            </section>
          )
        })}
      </div>
      )}
      <footer className="project-foot">
        {note ? (
          <span className={note.error ? 'error' : 'note'} role="status">
            {note.text}
          </span>
        ) : (
          <span className="dim keys">{routes ? '' : foot[col]}</span>
        )}
        <span className="dim keys">
          {routes ? t('↑↓ move · ⏎ opens the mate · type to filter · {key} columns · Esc closes', { key: keyLabel('Mod+Y') }) : t('⇥ columns · ↑↓ move · type to filter · {key} routing · Esc closes', { key: keyLabel('Mod+Y') })}
        </span>
      </footer>
    </div>
  )
}

const rowId = (c: Col, id: string) => `project-${c}-${id.replace(/[^\w-]/g, '_')}`

// Each row redraws only when what it shows changes, so a keystroke in one
// column leaves the others' rows alone.

const RosterItem = memo(function RosterItem({ r }: { r: RosterRow }) {
  const m = r.mate
  return (
    <>
      <span className="k mono">{r.key ?? ''}</span>
      <Glyph slot={m.slot} size={18} />
      <span className="tx">
        <span className="line1">
          <b>
            <span className="mono dim">#{m.number}</span> {m.name ?? t('unnamed')}
          </b>
          {r.lead && <LeadMark />}
          {r.guest && <span className="tag">{t('guest')}</span>}
        </span>
        <small>{[m.role, r.session?.title ?? statusLabel(m.status)].filter(Boolean).join(' · ')}</small>
      </span>
      <AgentIcon agent={agentOf(m.model).id} size={13} />
    </>
  )
})

/** The agent as a text chip, as the sketch draws it: an SVG mark per row would parse again on every filter keystroke. */
const BacklogItem = memo(function BacklogItem({ s, first, now }: { s: SessionView; first: string | undefined; now: number }) {
  const from = s.imported
  const folder = from && !sameFolder(from.folder, first) ? from.folder : null
  const agent = sessionAgent(s)
  // Whether a pickup could carry the agent's own conversation on (#1080):
  // an older ttyld says only that the folder is gone.
  const badge = resumeBadge(from)
  return (
    <>
      <span className="ag mono" title={agentName(agent)}>
        {agent}
      </span>
      <span className="tx">
        <b>{s.title}</b>
        <small>
          {folder && <span className="mono">{folder} · </span>}
          {badge && <span className={badge.native ? 'resumes' : 'gone'}>{badge.label} · </span>}
          {ago(lastActive(s), now)}
        </small>
      </span>
    </>
  )
})

const SessionItem = memo(function SessionItem({ s, holder, now }: { s: SessionView; holder: MateView | undefined; now: number }) {
  return (
    <>
      {holder ? <Glyph slot={holder.slot} size={16} /> : <span className="glyph-gap" />}
      <span className="tx">
        <b>{s.title}</b>
        <small>{[holder ? label(holder) : null, stateLabel(s.state), ago(s.updated_at, now)].filter(Boolean).join(' · ')}</small>
      </span>
      {holder?.session === s.id && <span className="cur">{t('current')}</span>}
    </>
  )
})

/** The project's lead's mark beside its name: a crown. */
function LeadMark() {
  return (
    <span className="lead-badge" title={t('Lead')} aria-hidden>
      <svg viewBox="0 0 12 12" fill="currentColor">
        <path d="M1.5 4 3.8 6.2 6 2.5l2.2 3.7L10.5 4l-.9 5H2.4z" />
      </svg>
    </span>
  )
}
