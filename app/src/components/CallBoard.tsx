// The call's whiteboard (views/Call.tsx): a dotted board you draw on, put
// notes on and point arrows across, shared with the call's mates through
// ttyld (core/call.rs). They read it with call_look, add notes and arrows
// with call_draw and leave their cursor with call_point, each in its own
// colour. Marks are kept in board fractions so a resized call keeps them in
// place; ttyld keeps the board for the next call until it restarts.

import { useEffect, useMemo, useRef, useState } from 'react'
import type { Bridge } from '../lib/bridge.ts'
import { tintVar } from '../lib/glyphs.tsx'
import { t } from '../lib/i18n/index.ts'
import { label } from '../lib/store.ts'
import type { CallMark, CallPointer, CallPt, CallShape, CallView, MateView } from '../lib/types.ts'

type Tool = 'select' | 'draw' | 'note' | 'arrow'

/** A pointer drag in progress: drawing a stroke or arrow, or moving a note. */
type Drag = { kind: 'mark'; id: string } | { kind: 'move'; id: string; dx: number; dy: number } | null

/** Your marks as you change them, ahead of ttyld's answer; null is one you removed. */
type Edits = Record<string, CallMark | null>

/** An arrow shorter than this (in board fractions) was a click, not a drag. */
const MIN_ARROW = 0.01
/** A drawing's most points, as ttyld takes them (core/call.rs). */
const MAX_POINTS = 4000
/** A pointer move shorter than this (in board fractions) adds no point to a drawing. */
const MIN_STEP = 0.002

let nextId = 0
const newId = () => `m${Date.now().toString(36)}${(nextId++).toString(36)}`

interface Props {
  bridge: Bridge
  workspace: number
  /** The board as ttyld has it. */
  marks: CallMark[]
  /** Where mates point on the board. */
  pointers: CallPointer[]
  /** The call's mates, for each one's colour and name. */
  mates: MateView[]
  onRoom(v: CallView): void
}

export function CallBoard({ bridge, workspace, marks, pointers, mates, onRoom }: Props) {
  const [edits, setEditsState] = useState<Edits>({})
  // The edits as of the last pointer event, which a drag's end reads before React renders them.
  const latest = useRef<Edits>({})
  const setEdits = (f: (e: Edits) => Edits) => setEditsState((latest.current = f(latest.current)))
  const [tool, setTool] = useState<Tool>('select')
  const [picked, setPicked] = useState<string | null>(null)
  const [editing, setEditing] = useState<string | null>(null)
  const [size, setSize] = useState({ w: 0, h: 0 })
  const board = useRef<HTMLDivElement>(null)
  const drag = useRef<Drag>(null)

  const shown = useMemo(() => {
    const out = marks.flatMap((m) => (m.id in edits ? (edits[m.id] ? [edits[m.id]!] : []) : [m]))
    for (const [id, m] of Object.entries(edits)) if (m && !marks.some((x) => x.id === id)) out.push(m)
    return out
  }, [marks, edits])
  const find = (id: string) => shown.find((m) => m.id === id)
  /** Changes a mark you are editing; one you removed, or a mate took away, stays gone. */
  const edit = (id: string, f: (m: CallMark) => CallMark) =>
    setEdits((e) => {
      const m = e[id] === null ? undefined : (e[id] ?? find(id))
      return m ? { ...e, [id]: f(m) } : e
    })

  /** Sends a mark (or its removal) to ttyld; the edit goes once ttyld answers with it. */
  const commit = (id: string, m: CallMark | null) => {
    setEdits((e) => ({ ...e, [id]: m }))
    const path = `/v1/workspaces/${workspace}/call/marks/${encodeURIComponent(id)}`
    const req = m ? bridge.api<CallView>('PUT', path, shapeOf(m)) : bridge.api<CallView>('DELETE', path)
    const settle = () =>
      setEdits((e) => {
        if (e[id] !== m) return e
        const { [id]: _, ...rest } = e
        return rest
      })
    req.then((v) => (onRoom(v), settle()), settle)
  }

  useEffect(() => {
    const el = board.current
    if (!el) return
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const at = (e: React.PointerEvent): CallPt => {
    const r = board.current!.getBoundingClientRect()
    if (!(r.width > 0 && r.height > 0)) return { x: 0, y: 0 }
    return { x: clamp((e.clientX - r.left) / r.width), y: clamp((e.clientY - r.top) / r.height) }
  }

  const down = (e: React.PointerEvent) => {
    if (e.button !== 0 || e.target !== e.currentTarget) return
    const p = at(e)
    setPicked(null)
    if (tool === 'select') return
    e.currentTarget.setPointerCapture(e.pointerId)
    const id = newId()
    if (tool === 'note') {
      setEdits((x) => ({ ...x, [id]: { id, kind: 'note', at: p, text: '' } }))
      setEditing(id)
      setTool('select')
      return
    }
    drag.current = { kind: 'mark', id }
    setEdits((x) => ({ ...x, [id]: tool === 'draw' ? { id, kind: 'stroke', points: [p] } : { id, kind: 'arrow', from: p, to: p } }))
  }

  const move = (e: React.PointerEvent) => {
    const d = drag.current
    if (!d) return
    const p = at(e)
    edit(d.id, (m) => {
      if (d.kind === 'move' && m.kind === 'note') return { ...m, at: { x: clamp(p.x - d.dx), y: clamp(p.y - d.dy) } }
      if (m.kind === 'stroke') {
        const last = m.points[m.points.length - 1]!
        return m.points.length >= MAX_POINTS || Math.hypot(p.x - last.x, p.y - last.y) < MIN_STEP ? m : { ...m, points: [...m.points, p] }
      }
      if (m.kind === 'arrow') return { ...m, to: p }
      return m
    })
  }

  const up = () => {
    const d = drag.current
    drag.current = null
    if (!d) return
    const m = latest.current[d.id]
    if (!m) return
    if (m.kind === 'arrow' && Math.hypot(m.to.x - m.from.x, m.to.y - m.from.y) < MIN_ARROW) {
      setEdits(({ [d.id]: _, ...rest }) => rest)
      return
    }
    commit(d.id, m)
  }

  const grabNote = (e: React.PointerEvent, m: Extract<CallMark, { kind: 'note' }>) => {
    if (e.button !== 0 || editing === m.id) return
    e.stopPropagation()
    setPicked(m.id)
    board.current!.focus()
    board.current!.setPointerCapture(e.pointerId)
    const p = at(e)
    drag.current = { kind: 'move', id: m.id, dx: p.x - m.at.x, dy: p.y - m.at.y }
  }

  const remove = (id: string) => {
    commit(id, null)
    setPicked(null)
  }

  const onKey = (e: React.KeyboardEvent) => {
    if (!picked || editing || (e.key !== 'Backspace' && e.key !== 'Delete')) return
    e.preventDefault()
    e.stopPropagation()
    remove(picked)
  }

  const mateOf = (id?: string) => (id ? mates.find((c) => c.id === id) : undefined)
  const px = (p: CallPt) => [p.x * size.w, p.y * size.h] as const

  return (
    <div
      ref={board}
      className={`call-board tool-${tool}`}
      tabIndex={-1}
      role="application"
      aria-label={t('Whiteboard')}
      onPointerDown={down}
      // A new note's field takes the keyboard; the click must not hand it to the board.
      onMouseDown={(e) => e.target === e.currentTarget && e.preventDefault()}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={up}
      onKeyDown={onKey}
    >
      <svg className="call-board-ink" width="100%" height="100%" aria-hidden>
        <defs>
          <marker id="call-board-head" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M1 1l8 4-8 4" fill="none" stroke="context-stroke" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
          </marker>
        </defs>
        {shown.map((m) => {
          if (m.kind === 'note') return null
          const d = m.kind === 'stroke' ? m.points.map((p, i) => `${i ? 'L' : 'M'}${px(p).join(' ')}`).join('') : `M${px(m.from).join(' ')}L${px(m.to).join(' ')}`
          const mate = mateOf(m.by)
          const pick = (e: React.PointerEvent) => {
            if (tool !== 'select') return
            e.stopPropagation()
            setPicked(m.id)
            board.current?.focus()
          }
          return (
            <g key={m.id} className={`${picked === m.id ? 'picked' : ''}${mate ? ' by-mate' : ''}`} style={mate ? { stroke: tintVar(mate.slot) } : undefined}>
              <path className="hit" d={d} onPointerDown={pick} />
              <path d={d} markerEnd={m.kind === 'arrow' ? 'url(#call-board-head)' : undefined} />
            </g>
          )
        })}
      </svg>
      {shown.map((m) => {
        if (m.kind !== 'note') return null
        const mate = mateOf(m.by)
        const own = !m.by
        const look = mate ? (m.title ? ' mate titled' : ' mate') : ''
        return (
          <div
            key={m.id}
            className={`call-note${look}${picked === m.id ? ' picked' : ''}`}
            style={{ left: `${m.at.x * 100}%`, top: `${m.at.y * 100}%`, ...(mate ? { '--t': tintVar(mate.slot) } : {}) } as React.CSSProperties}
            onPointerDown={(e) => grabNote(e, m)}
            onDoubleClick={() => own && setEditing(m.id)}
          >
            <b>{m.title ?? (mate ? (mate.name ?? label(mate)) : m.by ? t('A mate') : t('You'))}</b>
            {editing === m.id ? (
              <textarea
                autoFocus
                rows={2}
                value={m.text}
                placeholder={t('Write a note…')}
                aria-label={t('Note')}
                onChange={(e) => edit(m.id, (x) => (x.kind === 'note' ? { ...x, text: e.target.value } : x))}
                onBlur={() => {
                  setEditing(null)
                  const now = find(m.id)
                  if (now?.kind !== 'note' || !now.text.trim()) remove(m.id)
                  else commit(m.id, now)
                }}
                onKeyDown={(e) => {
                  e.stopPropagation()
                  if (e.key === 'Escape' || (e.key === 'Enter' && !e.shiftKey)) (e.preventDefault(), e.currentTarget.blur())
                }}
              />
            ) : (
              <span>{m.text}</span>
            )}
          </div>
        )
      })}
      {pointers.map((p) => {
        const mate = mateOf(p.mate_id)
        if (!mate) return null
        return (
          <span key={p.mate_id} className="call-cursor" style={{ left: `${p.at.x * 100}%`, top: `${p.at.y * 100}%`, '--t': tintVar(mate.slot) } as React.CSSProperties}>
            {mate.name ?? label(mate)}
            {p.label && <span className="call-cursor-at">{p.label}</span>}
          </span>
        )
      })}
      <div className="call-board-tools" role="toolbar" aria-label={t('Whiteboard tools')} onPointerDown={(e) => e.stopPropagation()}>
        {tools().map(([id, name, icon]) => (
          <button key={id} type="button" className={`call-ctl${tool === id ? ' on' : ''}`} aria-label={name} title={name} aria-pressed={tool === id} onClick={() => setTool(id)}>
            <svg viewBox="0 0 24 24" aria-hidden>
              <path d={icon} />
            </svg>
          </button>
        ))}
      </div>
      {!shown.length && <p className="call-board-hint">{t('Draw, add notes or point arrows. Mates in the call can too.')}</p>}
    </div>
  )
}

/** A mark as ttyld takes it: its shape, without its id or writer. */
function shapeOf(m: CallMark): CallShape {
  const { id: _, by: __, ...shape } = m
  return shape as CallShape
}

const tools = (): [Tool, string, string][] => [
  ['select', t('Select'), 'M5 3l14 7-6 2-2 6L5 3z'],
  ['draw', t('Draw'), 'M4 20l4-1L19 8l-3-3L5 16l-1 4z'],
  ['note', t('Note'), 'M5 4h14v10l-5 6H5zM14 20v-6h5'],
  ['arrow', t('Arrow'), 'M5 19L19 5M9 5h10v10'],
]

const clamp = (v: number) => Math.min(1, Math.max(0, v))
