// The huddle: one panel for a message sent to several clippys, with a row
// per recipient instead of every box popping open (docs/BEHAVIOR.md).

import { useEffect, useRef, useState } from 'react'
import { useHitRegions } from '../lib/hit.ts'
import type { Bridge } from '../lib/bridge.ts'
import { Glyph } from '../lib/glyphs.tsx'
import { label, type DaemonState } from '../lib/store.ts'

interface Row {
  clippyId: string
  msgId: string
  reply?: string
  passed?: boolean
}

interface Group {
  id: string
  text: string
  rows: Row[]
}

export function useHuddle(bridge: Bridge): Group | null {
  const [group, setGroup] = useState<Group | null>(null)
  useEffect(
    () =>
      bridge.onEvent((ev) => {
        if (ev.type === 'message') {
          const m = ev.message
          if (m.role === 'user' && m.group) {
            setGroup((g) => {
              const base = g && g.id === m.group ? g : { id: m.group!, text: m.text, rows: [] }
              if (base.rows.some((r) => r.msgId === m.id)) return base
              return { ...base, rows: [...base.rows, { clippyId: m.clippy_id, msgId: m.id }] }
            })
          } else if (m.role === 'clippy' && m.reply_to) {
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
  return group
}

export function Huddle({ bridge, state, group }: { bridge: Bridge; state: DaemonState; group: Group | null }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && bridge.hideHuddle()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [bridge])

  const root = useRef<HTMLDivElement>(null)
  useHitRegions(bridge, root, '.huddle')
  if (!group) return null
  const replied = group.rows.filter((r) => r.reply).length
  const passed = group.rows.filter((r) => r.passed).length
  return (
    <div className="huddle glass" role="dialog" aria-label="Group replies" ref={root}>
      <div className="original">
        <span className="dim">You to {group.rows.length} clippys:</span> {group.text}
      </div>
      {group.rows.map((r) => {
        const c = state.clippys.find((x) => x.id === r.clippyId)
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
                <div className="text dim">passed</div>
              ) : (
                <div className="text dim">{c.status === 'ask' ? 'waiting on an approval…' : 'working…'}</div>
              )}
            </div>
          </button>
        )
      })}
      <div className="dim" style={{ fontSize: 12, padding: '0 4px' }}>
        {replied} replied{passed ? `, ${passed} passed` : ''}
      </div>
    </div>
  )
}
