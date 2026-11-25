// The ttyl mark: a crescent moon (the "later" in ttyl) with a mate tucked in
// its curve, someone still up working. It sits on the app's wallpaper tile.
// public/favicon.svg is the same drawing; the menu bar uses the bare crescent.
import { useId } from 'react'
import { cn } from '@/lib/utils.ts'

export const MOON = 'M36 11a21 21 0 1 0 17 33A17 17 0 0 1 36 11z'
export const DOTS = ['#6cb4ff', '#5fd3a7', '#f27ba3'] as const

export function Mark({ size = 28, className }: { size?: number; className?: string }) {
  const id = useId().replace(/:/g, '')
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden className={cn('shrink-0', className)}>
      <defs>
        <radialGradient id={`${id}a`} cx="0.9" cy="0" r="1">
          <stop offset="0" stopColor="#2f5288" />
          <stop offset="1" stopColor="#2f5288" stopOpacity="0" />
        </radialGradient>
        <radialGradient id={`${id}b`} cx="0.05" cy="1" r="0.9">
          <stop offset="0" stopColor="#7a4580" />
          <stop offset="1" stopColor="#7a4580" stopOpacity="0" />
        </radialGradient>
        <linearGradient id={`${id}m`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#fff3d6" />
          <stop offset="1" stopColor="#d9bf86" />
        </linearGradient>
        <radialGradient id={`${id}d`} cx=".35" cy=".3" r=".8">
          <stop offset="0" stopColor="#a9d3ff" />
          <stop offset="1" stopColor="#3f8fe6" />
        </radialGradient>
      </defs>
      <rect width="64" height="64" rx="15" fill="#14161f" />
      <rect width="64" height="64" rx="15" fill={`url(#${id}a)`} />
      <rect width="64" height="64" rx="15" fill={`url(#${id}b)`} />
      <rect x=".6" y=".6" width="62.8" height="62.8" rx="14.4" fill="none" stroke="#fff" strokeOpacity=".14" strokeWidth="1.2" />
      <path d={MOON} fill={`url(#${id}m)`} />
      <circle cx="41" cy="31" r="6.2" fill={`url(#${id}d)`} />
    </svg>
  )
}

/** "ttyl" set in the display face, followed by the three typing dots. */
export function Wordmark({ className, dots = true, typing = false }: { className?: string; dots?: boolean; typing?: boolean }) {
  return (
    <span className={cn('font-display inline-flex items-baseline font-bold tracking-[-0.045em]', className)}>
      ttyl
      {dots && (
        <span className="ml-[0.08em] inline-flex gap-[0.07em]" aria-hidden>
          {DOTS.map((c, i) => (
            <span
              key={c}
              className={cn('inline-block size-[0.15em] rounded-full', typing && 'typing-dot')}
              style={{ background: c, animationDelay: `${i * 160}ms` }}
            />
          ))}
        </span>
      )}
    </span>
  )
}
