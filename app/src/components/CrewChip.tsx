// The crew views' chip filter (C4, C5): a pill that names the choice and
// opens a short list, in place of a native select. Shared by Stream and Feed.

import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'

export interface ChipOption {
  value: string
  /** What the chip and the list show. */
  label: ReactNode
  /** The same as plain text, for the chip's tooltip. */
  text: string
}

/**
 * One chip filter. `options` lists every choice, the unfiltered one included
 * (value `''` by convention); the chip reads `on` once another is picked.
 * `label` names the filter for assistive tech and the tooltip. `chip` replaces
 * what the chip itself shows (the Feed's picker adds "2 lanes"), and `plain`
 * keeps it from reading `on`: a choice that is never "no filter".
 */
export function ChipSelect({ value, options, label, onChange, chip, plain }: { value: string; options: ChipOption[]; label: string; onChange(value: string): void; chip?: ReactNode; plain?: boolean }) {
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const current = options.find((o) => o.value === value) ?? options[0]
  useEffect(() => {
    if (!open) return
    const away = (e: PointerEvent) => !root.current?.contains(e.target as Node) && setOpen(false)
    window.addEventListener('pointerdown', away)
    return () => window.removeEventListener('pointerdown', away)
  }, [open])
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 'Escape') return
    e.preventDefault()
    e.stopPropagation()
    setOpen(false)
    root.current?.querySelector<HTMLButtonElement>('.crew-chip-btn')?.focus()
  }
  return (
    <div className="crew-pick" ref={root} onKeyDown={onKey}>
      <button
        type="button"
        className={`crew-chip-btn${value !== '' && !plain ? ' on' : ''}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={label}
        title={`${label}: ${current?.text ?? ''}`}
        onClick={() => setOpen(!open)}
      >
        <span className="crew-chip-val">{chip ?? current?.label}</span>
        <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
          <path d="M2 3.5 5 6.5 8 3.5" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      {open && (
        <div className="crew-pick-list" role="listbox" aria-label={label}>
          {options.map((o) => (
            <button
              key={o.value}
              type="button"
              role="option"
              aria-selected={o.value === current?.value}
              className={o.value === current?.value ? 'on' : ''}
              onClick={() => (setOpen(false), onChange(o.value))}
            >
              {o.label}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
