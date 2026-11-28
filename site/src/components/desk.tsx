// Small replicas of the app's surfaces (docs/DESIGN.md), drawn for the site.
import type { ReactNode } from 'react'
import { Glyph, tintVar } from '@/lib/glyphs.tsx'
import { cn } from '@/lib/utils.ts'
import { t } from '@/i18n.ts'

export type Status = 'running' | 'waiting' | 'ask' | 'stalled' | 'error'

export type Clippy = { slot: number; name: string; status: Status; unread?: boolean; note?: string }

export const CREW: Clippy[] = [
  { slot: 0, name: 'research', status: 'waiting', unread: true, note: t('read 4 pages') },
  { slot: 1, name: 'code', status: 'running', note: t('running 212 tests') },
  { slot: 2, name: 'inbox', status: 'ask', note: t('wants to push a branch') },
  { slot: 3, name: 'deploy', status: 'stalled', note: t('no output for 6 min') },
  { slot: 4, name: 'notes', status: 'error', note: 'git: permission denied' },
]

/** A status in the page's language. */
export function statusWord(s: Status): string {
  switch (s) {
    case 'running':
      return t('running')
    case 'waiting':
      return t('waiting')
    case 'ask':
      return t('ask')
    case 'stalled':
      return t('stalled')
    case 'error':
      return t('error')
  }
}

/** The icon's rounded square, 3 px outside it, from the top centre clockwise
 * (the app's StatusRing). */
const OUTLINE = 'M23 1H31A14 14 0 0 1 45 15V31A14 14 0 0 1 31 45H15A14 14 0 0 1 1 31V15A14 14 0 0 1 15 1Z'

export function StatusRing({ status, size = 46 }: { status: Status; size?: number }) {
  const common = { d: OUTLINE, fill: 'none', strokeWidth: 2 } as const
  let ring: ReactNode = null
  if (status === 'running')
    ring = (
      <path {...common} pathLength={100} className="ring-running" stroke="var(--ring)" strokeDasharray="100 100" strokeLinecap="round" />
    )
  else if (status === 'ask') ring = <path {...common} className="ring-ask" stroke="var(--ask)" />
  else if (status === 'stalled') ring = <path {...common} stroke="var(--text-dim)" strokeDasharray="4 4" />
  if (!ring) return null
  return (
    <svg className="pointer-events-none absolute -inset-[3px]" width={size} height={size} viewBox="0 0 46 46" aria-hidden>
      {ring}
    </svg>
  )
}

export function DockIcon({
  clippy,
  number,
  active,
  onClick,
  onHover,
}: {
  clippy: Clippy
  number: number
  active?: boolean
  onClick?: () => void
  onHover?: (on: boolean) => void
}) {
  const { slot, status, unread, name } = clippy
  return (
    <button
      type="button"
      onClick={onClick}
      onMouseEnter={() => onHover?.(true)}
      onMouseLeave={() => onHover?.(false)}
      onFocus={() => onHover?.(true)}
      onBlur={() => onHover?.(false)}
      aria-label={`ttyl ${number}, ${name}, ${statusWord(status)}`}
      className={cn(
        'glass relative grid size-10 shrink-0 cursor-pointer place-items-center rounded-xl transition-transform duration-150 hover:-translate-y-px',
        active && 'outline-2 outline-offset-2 outline-[var(--ring)]/30',
      )}
    >
      <Glyph slot={slot} size={20} />
      <span className="absolute bottom-0.5 left-1 font-mono text-[9px] leading-none text-dim">{number}</span>
      <StatusRing status={status} />
      {status === 'waiting' && unread && (
        <span className="absolute right-0.5 bottom-0.5 size-1.5 rounded-full" style={{ background: tintVar(slot) }} />
      )}
      {status === 'ask' && (
        <span className="absolute -top-1 -right-1 grid size-4 place-items-center rounded-full bg-ask text-[10px] font-bold text-black">?</span>
      )}
      {status === 'error' && (
        <span className="badge-error absolute -top-1 -right-1 grid size-4 place-items-center rounded-full bg-err text-[10px] font-bold text-white">!</span>
      )}
    </button>
  )
}

export function Chip({ slot, label, className }: { slot?: number; label: string; className?: string }) {
  return (
    <span
      className={cn(
        'inline-flex h-6 shrink-0 items-center gap-1 rounded-md bg-fill px-1.5 text-[12px] whitespace-nowrap text-ink',
        className,
      )}
    >
      {slot !== undefined && <Glyph slot={slot} size={13} />}
      <span className="font-medium">{label}</span>
    </span>
  )
}

export function MicIcon({ live }: { live?: boolean }) {
  return (
    <span
      className={cn(
        'grid size-8 shrink-0 place-items-center rounded-lg transition-colors',
        live ? 'bg-err text-white' : 'bg-fill text-dim',
      )}
    >
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden>
        <rect x="9" y="3" width="6" height="11" rx="3" />
        <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
      </svg>
    </span>
  )
}

export function InputBar({
  chips,
  text,
  placeholder = t('Ask a new mate anything…  (@ to pick one)'),
  typing,
  live,
  className,
}: {
  chips?: ReactNode
  text?: ReactNode
  placeholder?: string
  typing?: boolean
  live?: boolean
  className?: string
}) {
  return (
    <div className={cn('glass glass-shadow flex h-[52px] w-full items-center gap-2 rounded-[14px] px-2.5', className)}>
      {chips ?? <Chip label="new" className="text-dim" />}
      <div className="min-w-0 flex-1 truncate text-[14px]">
        {text ? (
          <span className="text-ink">{text}</span>
        ) : (
          <span className="text-dim">{placeholder}</span>
        )}
        {typing && <span className="caret ml-px inline-block h-4 w-px translate-y-0.5 bg-ink" />}
      </div>
      <MicIcon live={live} />
    </div>
  )
}

export function BoxHeader({ clippy, number, statusText }: { clippy: Clippy; number: number; statusText: string }) {
  return (
    <div className="flex h-9 items-center gap-2 px-3">
      <Glyph slot={clippy.slot} size={16} />
      <span className="font-mono text-[13px] font-medium text-ink">#{number}</span>
      <span className="text-[13px] font-semibold text-ink">{clippy.name}</span>
      <span className="truncate text-[12px] text-dim">{statusText}</span>
      <span className="ml-auto flex gap-2.5 text-faint" aria-hidden>
        <svg width="11" height="11" viewBox="0 0 12 12"><path d="M2 6h8" stroke="currentColor" strokeWidth="1.4" /></svg>
        <svg width="11" height="11" viewBox="0 0 12 12"><path d="M7 2h3v3M5 10H2V7" stroke="currentColor" strokeWidth="1.4" fill="none" /></svg>
        <svg width="11" height="11" viewBox="0 0 12 12"><path d="m3 3 6 6M9 3 3 9" stroke="currentColor" strokeWidth="1.4" /></svg>
      </span>
    </div>
  )
}

export function Box({
  clippy,
  number,
  statusText,
  children,
  footer,
  className,
  idle,
  solid,
}: {
  clippy: Clippy
  number: number
  statusText: string
  children: ReactNode
  footer?: ReactNode
  className?: string
  idle?: boolean
  /** Opaque, like the app's tiled boxes. */
  solid?: boolean
}) {
  return (
    <div
      className={cn('flex flex-col overflow-hidden rounded-2xl transition-[background] duration-300', idle ? 'glass' : 'glass glass-shadow', className)}
      style={{
        borderTop: `2px solid ${tintVar(clippy.slot)}`,
        background: solid ? 'var(--solid)' : idle ? 'var(--glass-idle)' : undefined,
      }}
    >
      <BoxHeader clippy={clippy} number={number} statusText={statusText} />
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-hidden px-3.5 pt-1 pb-3 text-[13.5px] leading-5">{children}</div>
      {footer}
    </div>
  )
}

export function You({ children, to }: { children: ReactNode; to?: string }) {
  return (
    <div className="max-w-[85%] self-end rounded-xl bg-fill px-3 py-1.5 text-ink">
      {to && <div className="mb-0.5 text-[11px] text-dim">{to}</div>}
      {children}
    </div>
  )
}

export function Reply({ children }: { children: ReactNode }) {
  return <div className="text-ink">{children}</div>
}

export function Kbd({ children }: { children: ReactNode }) {
  return (
    <kbd className="inline-flex h-5 min-w-5 items-center justify-center rounded-[5px] bg-fill-strong px-1 font-mono text-[11px] text-ink">
      {children}
    </kbd>
  )
}
