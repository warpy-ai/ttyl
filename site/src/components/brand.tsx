// The ttyl mark: a smoked-glass chat bubble (the same tile and wallpaper as the
// app's dock) with three tinted dots, a mate typing back. public/favicon.svg is
// the same drawing.
import { useId } from 'react'
import { cn } from '@/lib/utils.ts'

const BUBBLE = 'M18 4h28a14 14 0 0 1 14 14v22a14 14 0 0 1-14 14H22l-11 8v-9.6A14 14 0 0 1 4 40V18A14 14 0 0 1 18 4z'
const EDGE =
  'M18 4.75h28A13.25 13.25 0 0 1 59.25 18v22A13.25 13.25 0 0 1 46 53.25H21.75L11.75 60.5v-8.5A13.25 13.25 0 0 1 4.75 40V18A13.25 13.25 0 0 1 18 4.75z'
export const DOTS = ['#6cb4ff', '#5fd3a7', '#f27ba3'] as const

export function Mark({ size = 28, typing = false, className }: { size?: number; typing?: boolean; className?: string }) {
  const id = useId().replace(/:/g, '')
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden className={cn('shrink-0', className)}>
      <defs>
        <radialGradient id={`${id}a`} cx="0.9" cy="0" r="1">
          <stop offset="0" stopColor="#2b4a7a" />
          <stop offset="1" stopColor="#2b4a7a" stopOpacity="0" />
        </radialGradient>
        <radialGradient id={`${id}b`} cx="0.05" cy="1" r="0.9">
          <stop offset="0" stopColor="#7a4580" />
          <stop offset="1" stopColor="#7a4580" stopOpacity="0" />
        </radialGradient>
        <linearGradient id={`${id}e`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#fff" stopOpacity=".24" />
          <stop offset="1" stopColor="#fff" stopOpacity=".05" />
        </linearGradient>
      </defs>
      <path d={BUBBLE} fill="#14161f" />
      <path d={BUBBLE} fill={`url(#${id}a)`} />
      <path d={BUBBLE} fill={`url(#${id}b)`} />
      <path d={EDGE} fill="none" stroke={`url(#${id}e)`} strokeWidth="1.5" />
      {DOTS.map((c, i) => (
        <circle key={c} cx={20 + i * 12} cy={29} r={5} fill={c} className={typing ? 'typing-dot' : undefined} style={{ animationDelay: `${i * 160}ms` }} />
      ))}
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
