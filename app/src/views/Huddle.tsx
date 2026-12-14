// The huddle: one panel for a message sent to several mates, with a row
// per recipient instead of every box popping open (docs/BEHAVIOR.md). It
// also holds the team stand-up: the latest run of handoffs between mates,
// with its merge card (docs/DESIGN.md, "Team stand-up").

import { useEffect, useRef, useState } from 'react'
import type { Bridge } from '../lib/bridge.ts'
import { Glyph } from '../lib/glyphs.tsx'
import { ago, label, type DaemonState } from '../lib/store.ts'
import { phaseText, roleOf, runPhase, runTitle, useRuns } from '../lib/team.ts'
import type { RunView } from '../lib/types.ts'
import { matches } from '../lib/keys.ts'
import { MergeCard } from '../components/MergeCard.tsx'
import { t } from '../lib/i18n/index.ts'

interface Row {
  mateId: string
  msgId: string
  reply?: string
  passed?: boolean
}

interface Group {
  id: string
  text: string
  rows: Row[]
}

export type HuddleView = { kind: 'group'; group: Group } | { kind: 'run'; run: RunView | null } | null

/** What the huddle shows: whichever changed last, a group message or a run of workspace `workspace`'s. */
export function useHuddle(bridge: Bridge, workspace?: number, standup = false): HuddleView {
  const [group, setGroup] = useState<Group | null>(null)
  const runs = useRuns(bridge, workspace)
  const [latest, setLatest] = useState<'group' | 'run'>('run')
  useEffect(
    () =>
      bridge.onEvent((ev) => {
        if (ev.type === 'handoff') {
          setLatest('run')
        } else if (ev.type === 'merge') {
          if (ev.merge.run) setLatest('run')
        } else if (ev.type === 'message') {
          const m = ev.message
          if (m.role === 'user' && m.group) {
            setLatest('group')
            setGroup((g) => {
              const base = g && g.id === m.group ? g : { id: m.group!, text: m.text, rows: [] }
              if (base.rows.some((r) => r.msgId === m.id)) return base
              return { ...base, rows: [...base.rows, { mateId: m.mate_id, msgId: m.id }] }
            })
          } else if (m.role === 'mate' && m.reply_to) {
            setGroup((g) =>
              g && g.rows.some((r) => r.msgId === m.reply_to)
                ? { ...g, rows: g.rows.map((r) => (r.msgId === m.reply_to ? { ...r, reply: m.text } : r)) }
                : g,
            )
          }
        } else if (ev.type === 'passed') {
          setGroup((g) =>
            g ? { ...g, rows: g.rows.map((r) => (r.msgId === ev.msg_id ? { ...r, passed: true } : r)) } : g,
          )
        }
      }),
    [bridge],
  )
  if (standup) return { kind: 'run', run: runs[0] ?? null }
  if (latest === 'group' && group) return { kind: 'group', group }
  if (runs[0]) return { kind: 'run', run: runs[0] }
  return group ? { kind: 'group', group } : null
}

export function Huddle({ bridge, state, view }: { bridge: Bridge; state: DaemonState; view: HuddleView }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => matches(e, 'huddle-close') && bridge.hideHuddle()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [bridge])

  const root = useRef<HTMLDivElement>(null)
  if (!view) return null
  // The stand-up is a centred dialog over a dimmed backdrop: Esc or a click outside closes it (#753).
  if (view.kind === 'run')
    return (
      <div className="standup-scrim" onMouseDown={(e) => e.target === e.currentTarget && bridge.hideHuddle()}>
        <Standup bridge={bridge} state={state} run={view.run} root={root} />
      </div>
    )
  const group = view.group
  const replied = group.rows.filter((r) => r.reply).length
  const passed = group.rows.filter((r) => r.passed).length
  return (
    <div className="huddle glass" role="dialog" aria-label={t('Group replies')} ref={root}>
      <div className="original">
        <span className="dim">You to {group.rows.length} mates:</span> {group.text}
      </div>
      {group.rows.map((r) => {
        const c = state.mates.find((x) => x.id === r.mateId)
        if (!c) return null
        return (
          <button
            key={r.msgId}
            className="row"
            onClick={() => {
              bridge.openBox(c.id, { focus: true })
              bridge.hideHuddle()
            }}
          >
            <Glyph slot={c.slot} size={20} />
            <div style={{ minWidth: 0 }}>
              <div className="who">{label(c)}</div>
              {r.reply ? (
                <div className="text">{r.reply}</div>
              ) : r.passed ? (
                <div className="text dim">{t('passed')}</div>
              ) : (
                <div className="text dim">{c.status === 'ask' ? t('waiting on an approval…') : t('working…')}</div>
              )}
            </div>
          </button>
        )
      })}
      <div className="dim" style={{ fontSize: 12, padding: '0 4px' }}>
        {passed
          ? t('{replied} replied, {passed} passed', { replied, passed })
          : t('{replied} replied', { replied })}
      </div>
    </div>
  )
}

function Standup({
  bridge,
  state,
  run,
  root,
}: {
  bridge: Bridge
  state: DaemonState
  run: RunView | null
  root: React.RefObject<HTMLDivElement | null>
}) {
  const glyph = (id: string) => {
    const c = state.mates.find((x) => x.id === id)
    return c ? <Glyph slot={c.slot} size={18} /> : <span className="gone-dot" aria-hidden />
  }
  const open = (id: string) => {
    if (!state.mates.some((c) => c.id === id)) return
    bridge.openBox(id, { focus: true })
    bridge.hideHuddle()
  }
  if (!run)
    return (
      <div className="huddle glass standup" role="dialog" aria-modal="true" aria-label={t('Team stand-up')} ref={root}>
        <div className="original">{t('No team run yet.')}</div>
      </div>
    )
  const phase = runPhase(run)
  // The live merge state comes from the store, which also has cards the
  // huddle's own fetch missed.
  const merges = run.merges.map((m) => state.merges.find((x) => x.id === m.id) ?? m)
  // Its active step, and the mate that has it when the owner moved it off the last handoff's.
  const active = run.active
  const holder = active?.mate_id ? state.mates.find((c) => c.id === active.mate_id) : undefined
  const moved = holder && holder.id !== run.steps.at(-1)?.to_id
  return (
    <div className="huddle glass standup" role="dialog" aria-modal="true" aria-label={t('Team stand-up')} ref={root}>
      <div className="original run-row">
        <span className="run-title">
          <span className="dim">{t('Team ·')}</span> {runTitle(run)}
          {moved && <span className="dim"> · {t('now with {name}', { name: label(holder) })}</span>}
        </span>
        {active && phase !== 'shipped' && (
          <button
            className="chip answer"
            title={t("Give its current step, {name}'s session, to another mate", { name: holder ? label(holder) : t('a closed mate') })}
            onClick={() => (bridge.hideHuddle(), bridge.askReassign(active))}
          >
            {t('Reassign…')}
          </button>
        )}
      </div>
      {run.steps.map((s) => (
        <button key={s.id} className="row step" onClick={() => open(s.to_id)} title={`Open ${s.to_label}`}>
          <span className="pair">
            {glyph(s.from_id)}
            <span className="dim" aria-hidden>
              →
            </span>
            {glyph(s.to_id)}
          </span>
          <div style={{ minWidth: 0, flex: 1 }}>
            <div className="who">
              {roleOf(s.from_label)} <span className="dim">{t('to')}</span> {roleOf(s.to_label)}
              <span className="dim when"> · {ago(s.created_at)}</span>
            </div>
            <div className="text">{s.task}</div>
          </div>
        </button>
      ))}
      {merges.map((m) => {
        const c = state.mates.find((x) => x.id === m.mate_id)
        return <MergeCard key={m.id} bridge={bridge} merge={m} name={c ? label(c) : 'review'} compact />
      })}
      <div className={`dim footer phase-${phase}`}>{phaseText({ ...run, merges })}</div>
    </div>
  )
}
