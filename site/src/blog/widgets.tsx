// Shared pieces for the blog's animated widgets (the import, the offers, the
// router). Each widget is a pure function of one number, `p`, from 0 to 1, that
// a timeline advances: scrolling it into view plays it once, the button plays
// it again, and with reduced motion it shows its end state and never moves.

import { useReducedMotion } from 'motion/react'
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { t } from '@/i18n.ts'

export const clamp = (n: number, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, n))
/** How far `p` is through the window [a, b], from 0 to 1. */
export const seg = (p: number, a: number, b: number) => clamp((p - a) / (b - a))
export const ease = (x: number) => 1 - (1 - x) ** 3
export const lerp = (a: number, b: number, x: number) => a + (b - a) * x

export type Timeline = {
  ref: React.RefObject<HTMLDivElement | null>
  p: number
  phase: 'idle' | 'playing' | 'done'
  play: () => void
}

/** Plays 0 → 1 over `ms` once the box is mostly on screen; `play` runs it again. */
export function useTimeline(ms: number): Timeline {
  const reduced = useReducedMotion()
  const ref = useRef<HTMLDivElement>(null)
  const [p, setP] = useState(reduced ? 1 : 0)
  const [phase, setPhase] = useState<Timeline['phase']>(reduced ? 'done' : 'idle')
  const raf = useRef(0)
  const started = useRef(false)

  const play = useCallback(() => {
    cancelAnimationFrame(raf.current)
    if (reduced) {
      setP(1)
      setPhase('done')
      return
    }
    const t0 = performance.now()
    setPhase('playing')
    const tick = (now: number) => {
      const x = clamp((now - t0) / ms)
      setP(x)
      if (x < 1) raf.current = requestAnimationFrame(tick)
      else setPhase('done')
    }
    setP(0)
    raf.current = requestAnimationFrame(tick)
  }, [ms, reduced])

  useEffect(() => {
    const el = ref.current
    if (!el) return
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting) && !started.current) {
          started.current = true
          play()
        }
      },
      { threshold: 0.45 },
    )
    io.observe(el)
    return () => {
      io.disconnect()
      cancelAnimationFrame(raf.current)
    }
  }, [play])

  return { ref, p, phase, play }
}

/** The frame every widget shares: a pill, a label, a replay button. */
export function Panel({
  tl,
  label,
  stamp,
  button,
  onButton,
  caption,
  children,
}: {
  tl: Timeline
  label: string
  stamp?: string
  button?: string
  onButton?: () => void
  caption?: string
  children: ReactNode
}) {
  const text = button ?? (tl.phase === 'playing' ? t('↺ restart') : tl.phase === 'idle' ? t('▶ play') : t('↺ replay'))
  return (
    <div ref={tl.ref} className="not-prose overflow-hidden rounded-2xl border border-line bg-[var(--solid)] font-mono text-[12.5px] leading-[1.5] shadow-sm">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-line px-4 py-3">
        <span className="rounded-full border border-[var(--tint-1)]/50 px-2 py-0.5 text-[10.5px] font-semibold tracking-[0.08em] text-[var(--tint-1)] uppercase">ttyl</span>
        <span className="text-[11px] tracking-[0.12em] text-faint uppercase">{label}</span>
        {stamp && <span className="text-[11px] text-faint">{stamp}</span>}
        <button
          type="button"
          onClick={onButton ?? tl.play}
          className="ml-auto cursor-pointer rounded-lg border border-line bg-fill/50 px-3 py-1.5 text-[12.5px] text-ink transition-colors hover:border-edge hover:bg-fill"
        >
          {text}
        </button>
      </div>
      {children}
      {caption && <p className="border-t border-line px-4 py-3 text-[11.5px] leading-[1.6] text-faint">{caption}</p>}
    </div>
  )
}

/** A number that counts up with the timeline. */
export function Big({ value, label, tint }: { value: number; label: string; tint?: string }) {
  return (
    <div className="flex items-baseline gap-2">
      <span className="font-display text-[40px] leading-none font-semibold tracking-[-0.03em] tabular-nums sm:text-[52px]" style={{ color: tint ?? 'var(--text)' }}>
        {Math.round(value)}
      </span>
      <span className="text-[12px] text-faint">{label}</span>
    </div>
  )
}
