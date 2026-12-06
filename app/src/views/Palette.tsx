import { useEffect, useMemo, useRef, useState } from 'react'
import { hint, keyIndex, matches } from '../lib/keys.ts'
import { groupLabel, matchPalette, type PaletteAction } from '../lib/palette.ts'
import { t } from '../lib/i18n/index.ts'

/**
 * The command palette over the input bar (Mod+K). With `digits`, 1–9 on an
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
          const pick = digits && !q ? keyIndex(e, 'pick') : -1
          const digit = pick >= 0 ? actions.find((a) => a.keys === hint('pick', pick)) : undefined
          const move = keyIndex(e, 'palette-move')
          if (digit) {
            e.preventDefault()
            run(digit)
          } else if (move === 1) {
            e.preventDefault()
            setActive((i) => Math.min(i + 1, shown.length - 1))
          } else if (move === 0) {
            e.preventDefault()
            setActive((i) => Math.max(i - 1, 0))
          } else if (matches(e, 'palette-run')) {
            e.preventDefault()
            run(shown[active])
          } else if (matches(e, 'palette-close')) {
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
