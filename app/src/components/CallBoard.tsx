// The call's whiteboard (views/Call.tsx): a dotted board you draw on, put
// notes on and point arrows across. Marks are kept in board fractions so a
// resized call keeps them in place, and per workspace for as long as the app
// runs, so leaving the board or the call and coming back finds them.

import { useEffect, useRef, useState } from 'react'
import { t } from '../lib/i18n/index.ts'

/** A point on the board, as fractions of its width and height. */
interface Pt {
  x: number
  y: number
}

export type Mark =
  | { id: string; kind: 'stroke'; points: Pt[] }
  | { id: string; kind: 'arrow'; from: Pt; to: Pt }
  | { id: string; kind: 'note'; at: Pt; text: string }

type Tool = 'select' | 'draw' | 'note' | 'arrow'

/** A pointer drag in progress: drawing a stroke or arrow, or moving a note. */
type Drag = { kind: 'mark'; id: string } | { kind: 'move'; id: string; dx: number; dy: number } | null

const boards = new Map<number, Mark[]>()

/** An arrow shorter than this (in board fractions) was a click, not a drag. */
const MIN_ARROW = 0.01

let nextId = 0
const newId = () => `m${Date.now().toString(36)}${(nextId++).toString(36)}`

export function CallBoard({ workspace }: { workspace: number }) {
  const [marks, setMarksState] = useState<Mark[]>(() => boards.get(workspace) ?? [])
  const [tool, setTool] = useState<Tool>('select')
  const [picked, setPicked] = useState<string | null>(null)
  const [editing, setEditing] = useState<string | null>(null)
  const [size, setSize] = useState({ w: 0, h: 0 })
  const board = useRef<HTMLDivElement>(null)
  const drag = useRef<Drag>(null)

  const setMarks = (f: (ms: Mark[]) => Mark[]) =>
    setMarksState((ms) => {
      const next = f(ms)
      boards.set(workspace, next)
      return next
    })

  useEffect(() => {
    const el = board.current
    if (!el) return
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const at = (e: React.PointerEvent): Pt => {
    const r = board.current!.getBoundingClientRect()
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
      setMarks((ms) => [...ms, { id, kind: 'note', at: p, text: '' }])
      setEditing(id)
      setTool('select')
      return
    }
    drag.current = { kind: 'mark', id }
    setMarks((ms) => [...ms, tool === 'draw' ? { id, kind: 'stroke', points: [p] } : { id, kind: 'arrow', from: p, to: p }])
  }

  const move = (e: React.PointerEvent) => {
    const d = drag.current
    if (!d) return
    const p = at(e)
    setMarks((ms) =>
      ms.map((m) => {
        if (m.id !== d.id) return m
        if (d.kind === 'move' && m.kind === 'note') return { ...m, at: { x: clamp(p.x - d.dx), y: clamp(p.y - d.dy) } }
        if (m.kind === 'stroke') return { ...m, points: [...m.points, p] }
        if (m.kind === 'arrow') return { ...m, to: p }
        return m
      }),
    )
  }

  const up = () => {
    const d = drag.current
    drag.current = null
    if (d?.kind !== 'mark') return
    setMarks((ms) => ms.filter((m) => m.id !== d.id || m.kind !== 'arrow' || Math.hypot(m.to.x - m.from.x, m.to.y - m.from.y) >= MIN_ARROW))
  }

  const grabNote = (e: React.PointerEvent, m: Extract<Mark, { kind: 'note' }>) => {
    if (e.button !== 0 || editing === m.id) return
    e.stopPropagation()
    setPicked(m.id)
    board.current!.focus()
    board.current!.setPointerCapture(e.pointerId)
    const p = at(e)
    drag.current = { kind: 'move', id: m.id, dx: p.x - m.at.x, dy: p.y - m.at.y }
  }

  const remove = (id: string) => {
    setMarks((ms) => ms.filter((m) => m.id !== id))
    setPicked(null)
  }

  const onKey = (e: React.KeyboardEvent) => {
    if (!picked || editing || (e.key !== 'Backspace' && e.key !== 'Delete')) return
    e.preventDefault()
    e.stopPropagation()
    remove(picked)
  }

  const px = (p: Pt) => [p.x * size.w, p.y * size.h] as const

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
        {marks.map((m) => {
          if (m.kind === 'note') return null
          const d = m.kind === 'stroke' ? m.points.map((p, i) => `${i ? 'L' : 'M'}${px(p).join(' ')}`).join('') : `M${px(m.from).join(' ')}L${px(m.to).join(' ')}`
          const pick = (e: React.PointerEvent) => {
            if (tool !== 'select') return
            e.stopPropagation()
            setPicked(m.id)
            board.current?.focus()
          }
          return (
            <g key={m.id} className={picked === m.id ? 'picked' : undefined}>
              <path className="hit" d={d} onPointerDown={pick} />
              <path d={d} markerEnd={m.kind === 'arrow' ? 'url(#call-board-head)' : undefined} />
            </g>
          )
        })}
      </svg>
      {marks.map((m) =>
        m.kind !== 'note' ? null : (
          <div
            key={m.id}
            className={`call-note${picked === m.id ? ' picked' : ''}`}
            style={{ left: `${m.at.x * 100}%`, top: `${m.at.y * 100}%` }}
            onPointerDown={(e) => grabNote(e, m)}
            onDoubleClick={() => setEditing(m.id)}
          >
            <b>{t('You')}</b>
            {editing === m.id ? (
              <textarea
                autoFocus
                rows={2}
                value={m.text}
                placeholder={t('Write a note…')}
                aria-label={t('Note')}
                onChange={(e) => setMarks((ms) => ms.map((x) => (x.id === m.id && x.kind === 'note' ? { ...x, text: e.target.value } : x)))}
                onBlur={() => {
                  setEditing(null)
                  if (!m.text.trim()) remove(m.id)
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
        ),
      )}
      <div className="call-board-tools" role="toolbar" aria-label={t('Whiteboard tools')} onPointerDown={(e) => e.stopPropagation()}>
        {tools().map(([id, name, icon]) => (
          <button key={id} type="button" className={`call-ctl${tool === id ? ' on' : ''}`} aria-label={name} title={name} aria-pressed={tool === id} onClick={() => setTool(id)}>
            <svg viewBox="0 0 24 24" aria-hidden>
              <path d={icon} />
            </svg>
          </button>
        ))}
      </div>
      {!marks.length && <p className="call-board-hint">{t('Draw, add notes or point arrows.')}</p>}
    </div>
  )
}

const tools = (): [Tool, string, string][] => [
  ['select', t('Select'), 'M5 3l14 7-6 2-2 6L5 3z'],
  ['draw', t('Draw'), 'M4 20l4-1L19 8l-3-3L5 16l-1 4z'],
  ['note', t('Note'), 'M5 4h14v10l-5 6H5zM14 20v-6h5'],
  ['arrow', t('Arrow'), 'M5 19L19 5M9 5h10v10'],
]

const clamp = (v: number) => Math.min(1, Math.max(0, v))
