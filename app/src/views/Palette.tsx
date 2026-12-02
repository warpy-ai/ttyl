import { useEffect, useMemo, useRef, useState } from 'react'
import { groupLabel, matchPalette, type PaletteAction } from '../lib/palette.ts'
import { t } from '../lib/i18n/index.ts'

/**
 * The command palette over the input bar (⌘K). With `digits`, 1–9 on an
 * empty field runs the action whose key is that digit (the reassign
 * roster).
 */
export function Palette({
  actions,
  onClose,
  placeholder = t('Type an action, a mate or a /command…'),
  digits = false,
}: {
  actions: PaletteAction[]
  onClose(ran: boolean): void
  placeholder?: string
  digits?: boolean
}) {
  const [q, setQ] = useState('')
  const [active, setActive] = useState(0)
  const field = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const shown = useMemo(() => matchPalette(actions, q), [actions, q])
  useEffect(() => field.current?.focus(), [])
  useEffect(() => setActive(0), [q])
  useEffect(() => {
    list.current?.querySelector('.row.active')?.scrollIntoView({ block: 'nearest' })
  }, [active])

  function run(a: PaletteAction | undefined) {
    if (!a) return
    onClose(true)
    void a.run()
  }

  return (
    <div className="palette glass" role="dialog" aria-label={t('Command palette')}>
      <input
        ref={field}
        className="palette-field"
        placeholder={placeholder}
        value={q}
        onChange={(e) => setQ(e.target.value)}
        onBlur={() => onClose(false)}
        onKeyDown={(e) => {
          const digit = digits && !q && !e.metaKey && !e.altKey && !e.ctrlKey && /^[1-9]$/.test(e.key) ? actions.find((a) => a.keys === e.key) : undefined
          if (digit) {
            e.preventDefault()
            run(digit)
          } else if (e.key === 'ArrowDown') {
            e.preventDefault()
            setActive((i) => Math.min(i + 1, shown.length - 1))
          } else if (e.key === 'ArrowUp') {
            e.preventDefault()
            setActive((i) => Math.max(i - 1, 0))
          } else if (e.key === 'Enter') {
            e.preventDefault()
            run(shown[active])
          } else if (e.key === 'Escape') {
            e.preventDefault()
            onClose(false)
          }
        }}
      />
      <div className="palette-list" role="listbox" ref={list}>
        {shown.map((a, i) => (
          <div
            key={a.id}
            className={`row${i === active ? ' active' : ''}`}
            role="option"
            aria-selected={i === active}
            onMouseEnter={() => setActive(i)}
            onMouseDown={(e) => {
              e.preventDefault()
              run(a)
            }}
          >
            <span className="palette-group dim">{groupLabel(a.group)}</span>
            <span className="palette-label">{a.label}</span>
            {a.hint && <span className="dim palette-hint">{a.hint}</span>}
            {a.keys && <kbd className="key">{a.keys}</kbd>}
          </div>
        ))}
        {!shown.length && <div className="row dim">{t('Nothing matches.')}</div>}
      </div>
    </div>
  )
}
