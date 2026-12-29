// The settings window's parts (settings.css): a page with its title, a
// section with its heading, rows grouped in a rounded card, and the
// switches, segmented controls, menus and pill buttons the rows end in.

import type { ReactNode } from 'react'

export function Page({ title, actions, children }: { title: ReactNode; actions?: ReactNode; children: ReactNode }) {
  return (
    <div className="set-page">
      <div className="set-head" data-tauri-drag-region>
        <h1 data-tauri-drag-region>{title}</h1>
        {actions}
      </div>
      {children}
    </div>
  )
}

/** `native` off: the Mac's own window leaves it out (lib/nativeSettings.ts). */
export function Section({ title, children, native = true }: { title: ReactNode; children: ReactNode; native?: boolean }) {
  return (
    <section className="set-sec" data-native={native ? undefined : 'skip'}>
      <h2>{title}</h2>
      {children}
    </section>
  )
}

export function Card({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <div className={`set-card ${className}`}>{children}</div>
}

/** One setting: its name and hint on the left, its control on the right. */
export function Row({ title, hint, children, className = '' }: { title?: ReactNode; hint?: ReactNode; children?: ReactNode; className?: string }) {
  return (
    <div className={`set-row ${className}`}>
      {(title || hint) && (
        <span className="set-l">
          {title && <b>{title}</b>}
          {hint && <span className="dim">{hint}</span>}
        </span>
      )}
      {children}
    </div>
  )
}

export function Switch({ on, onChange, label, disabled }: { on: boolean; onChange(on: boolean): void; label: string; disabled?: boolean }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      disabled={disabled}
      className={`set-sw${on ? ' on' : ''}`}
      onClick={() => onChange(!on)}
    />
  )
}

export function Seg<T extends string>({
  value,
  options,
  onChange,
  label,
}: {
  value: T
  options: readonly { value: T; label: ReactNode; title?: string }[]
  onChange(v: T): void
  label: string
}) {
  return (
    <span className="set-seg" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={o.value === value}
          className={o.value === value ? 'on' : ''}
          title={o.title}
          onClick={() => o.value !== value && onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </span>
  )
}

const chevron = (
  <svg aria-hidden width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <path d="M6 9l6 6 6-6" />
  </svg>
)

/** A menu drawn as a field with a chevron (the native select under it). */
export function Menu<T extends string>({
  value,
  options,
  onChange,
  label,
  mono,
  disabled,
}: {
  value: T
  options: readonly { value: T; label: string }[]
  onChange(v: T): void
  label: string
  mono?: boolean
  disabled?: boolean
}) {
  return (
    <span className={`set-fld set-menu${mono ? ' mono' : ''}`}>
      <select value={value} aria-label={label} disabled={disabled} onChange={(e) => onChange(e.target.value as T)}>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
      {chevron}
    </span>
  )
}

/** A label column and its field, for forms in a card (a workspace, a routine). */
export function Field({ label, hint, children, className = '' }: { label: ReactNode; hint?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <div className={`set-field ${className}`}>
      <span className="set-lbl">{label}</span>
      <div className="set-field-body">
        {children}
        {hint && <span className="dim">{hint}</span>}
      </div>
    </div>
  )
}
