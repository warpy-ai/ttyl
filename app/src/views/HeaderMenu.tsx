// A box header's button with a short menu under it: the session switch and
// the box's other actions, so the header keeps to two controls and a close.

import { useEffect, useRef, type ReactNode } from 'react'

interface Props {
  open: boolean
  setOpen: (open: boolean) => void
  /** The button's accessible name. */
  label: string
  title: string
  button: ReactNode
  className?: string
  children: ReactNode
}

export function HeaderMenu({ open, setOpen, label, title, button, className, children }: Props) {
  const root = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    if (!open) return
    const away = (e: PointerEvent) => !root.current?.contains(e.target as Node) && setOpen(false)
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && (e.stopPropagation(), setOpen(false))
    window.addEventListener('pointerdown', away, true)
    window.addEventListener('keydown', esc, true)
    return () => {
      window.removeEventListener('pointerdown', away, true)
      window.removeEventListener('keydown', esc, true)
    }
  }, [open, setOpen])
  return (
    <span ref={root} className={`header-menu${className ? ` ${className}` : ''}`}>
      <button className={`icon-btn${open ? ' on' : ''}`} aria-label={label} title={title} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
        {button}
      </button>
      {open && (
        <div className="menu glass" role="menu">
          {children}
        </div>
      )}
    </span>
  )
}
