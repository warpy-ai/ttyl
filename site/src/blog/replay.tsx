// A scripted replay of a few moments in ttyl, for blog posts: you type in the
// input bar, mates change status, answer and ask. It plays once when it scrolls
// into view, and the button steps to the next scene. With reduced motion every
// scene shows its end state at once.

import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { useEffect, useRef, useState } from 'react'
import { t } from '@/i18n.ts'

type Status = 'waiting' | 'running' | 'ask' | 'stalled' | 'error'
type Mate = { n: number; name: string; tint: string }

type Step =
  | { kind: 'type'; text: string } // you type in the input bar, then send
  | { kind: 'say'; mate: number; text: string }
  | { kind: 'status'; mate: number; status: Status }
  | { kind: 'ask'; mate: number; title: string; detail: string }
  | { kind: 'allow' } // you approve the last ask with ⌘⏎
  | { kind: 'note'; text: string }
  | { kind: 'pause'; ms: number }

export type Scene = { title: string; mates: Mate[]; steps: Step[] }

type Line =
  | { kind: 'you'; text: string }
  | { kind: 'say'; mate: number; text: string }
  | { kind: 'ask'; mate: number; title: string; detail: string; allowed: boolean }
  | { kind: 'note'; text: string }

type State = { lines: Line[]; status: Record<number, Status>; draft: string }

const STATUS_COLOR: Record<Status, string> = {
  waiting: 'var(--text-faint)',
  running: 'var(--tint-2)',
  ask: 'var(--ask)',
  stalled: 'var(--text-faint)',
  error: 'var(--error)',
}

function statusLabel(s: Status): string {
  return { waiting: t('waiting'), running: t('running'), ask: t('ask'), stalled: t('stalled'), error: t('error') }[s]
}

function apply(s: State, step: Step): State {
  switch (step.kind) {
    case 'type':
      return { ...s, draft: '', lines: [...s.lines, { kind: 'you', text: step.text }] }
    case 'say':
      return { ...s, lines: [...s.lines, { kind: 'say', mate: step.mate, text: step.text }] }
    case 'status':
      return { ...s, status: { ...s.status, [step.mate]: step.status } }
    case 'ask':
      return { ...s, lines: [...s.lines, { kind: 'ask', mate: step.mate, title: step.title, detail: step.detail, allowed: false }] }
    case 'allow': {
      const lines = s.lines.map((l) => (l.kind === 'ask' ? { ...l, allowed: true } : l))
      return { ...s, lines }
    }
    case 'note':
      return { ...s, lines: [...s.lines, { kind: 'note', text: step.text }] }
    case 'pause':
      return s
  }
}

function fresh(scene: Scene): State {
  return { lines: [], status: Object.fromEntries(scene.mates.map((m) => [m.n, 'waiting' as Status])), draft: '' }
}

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const id = setTimeout(resolve, ms)
    signal.addEventListener('abort', () => {
      clearTimeout(id)
      reject(new Error('aborted'))
    })
  })

export function Replay({ label, scenes }: { label: string; scenes: Scene[] }) {
  const reduced = useReducedMotion()
  const [index, setIndex] = useState(0)
  const scene = scenes[index]!
  const [state, setState] = useState<State>(() => fresh(scene))
  const [phase, setPhase] = useState<'idle' | 'playing' | 'done'>('idle')
  const box = useRef<HTMLDivElement>(null)
  const run = useRef<AbortController | null>(null)
  const started = useRef(false)

  async function play(i: number) {
    run.current?.abort()
    const ctl = new AbortController()
    run.current = ctl
    const sc = scenes[i]!
    setIndex(i)
    if (reduced) {
      setState(sc.steps.reduce(apply, fresh(sc)))
      setPhase('done')
      return
    }
    let s = fresh(sc)
    setState(s)
    setPhase('playing')
    try {
      for (const step of sc.steps) {
        if (step.kind === 'type') {
          for (let k = 1; k <= step.text.length; k++) {
            s = { ...s, draft: step.text.slice(0, k) }
            setState(s)
            await sleep(28 + Math.random() * 30, ctl.signal)
          }
          await sleep(350, ctl.signal)
        } else if (step.kind === 'pause') {
          await sleep(step.ms, ctl.signal)
          continue
        }
        s = apply(s, step)
        setState(s)
        await sleep(step.kind === 'status' ? 450 : step.kind === 'ask' ? 1400 : 1100, ctl.signal)
      }
      setPhase('done')
    } catch {
      /* a newer run took over */
    }
  }

  // Play the first scene once, when most of the box is on screen.
  useEffect(() => {
    const el = box.current
    if (!el) return
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting) && !started.current) {
          started.current = true
          void play(0)
        }
      },
      { threshold: 0.45 },
    )
    io.observe(el)
    return () => {
      io.disconnect()
      run.current?.abort()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const next = (index + 1) % scenes.length
  const button =
    phase === 'idle'
      ? t('▶ play')
      : phase === 'playing'
        ? t('↺ restart')
        : index + 1 < scenes.length
          ? t('▶ next · {title}', { title: scenes[next]!.title })
          : t('↺ play again')
  const onButton = () => void play(phase === 'done' ? next : index)

  const mate = (n: number) => scene.mates.find((m) => m.n === n)!

  return (
    <div ref={box} className="not-prose overflow-hidden rounded-2xl border border-line bg-[var(--solid)] font-mono text-[13px] leading-[1.55] shadow-sm">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-line px-4 py-3">
        <span className="rounded-full border border-[var(--tint-1)]/50 px-2 py-0.5 text-[10.5px] font-semibold tracking-[0.08em] text-[var(--tint-1)] uppercase">
          ttyl · {t('replay')}
        </span>
        <span className="text-[11px] tracking-[0.12em] text-faint uppercase">{label}</span>
        <button
          type="button"
          onClick={onButton}
          className="ml-auto cursor-pointer rounded-lg border border-line bg-fill/50 px-3 py-1.5 text-[12.5px] text-ink transition-colors hover:border-edge hover:bg-fill"
        >
          {button}
        </button>
      </div>

      <div className="flex items-center gap-2 px-4 pt-3 text-[12px] text-faint">
        <span>
          {t('scene {n} of {total}', { n: index + 1, total: scenes.length })} · <span className="text-dim">{scene.title}</span>
        </span>
      </div>

      {/* The title bar's mates, with live status. */}
      <div className="flex flex-wrap gap-2 px-4 pt-3">
        {scene.mates.map((m) => {
          const st = state.status[m.n] ?? 'waiting'
          return (
            <div key={m.n} className="flex items-center gap-2 rounded-full border border-line px-2.5 py-1 text-[12px]">
              <span className="relative flex size-2.5 items-center justify-center">
                {st === 'running' || st === 'ask' ? (
                  <span className="absolute inset-0 animate-ping rounded-full opacity-60" style={{ background: STATUS_COLOR[st] }} />
                ) : null}
                <span className="relative size-2.5 rounded-full" style={{ background: STATUS_COLOR[st] }} />
              </span>
              <span className="text-faint">#{m.n}</span>
              <span style={{ color: m.tint }}>{m.name}</span>
              <span className="text-faint">{statusLabel(st)}</span>
            </div>
          )
        })}
      </div>

      {/* The conversation. */}
      <div className="flex min-h-[300px] flex-col justify-end gap-2.5 px-4 py-4">
        <AnimatePresence initial={false}>
          {state.lines.map((l, i) => {
            const enter = reduced ? undefined : { opacity: 0, y: 8 }
            if (l.kind === 'you')
              return (
                <motion.div key={`${index}-${i}`} initial={enter} animate={{ opacity: 1, y: 0 }} className="flex justify-end">
                  <div className="max-w-[85%] rounded-xl rounded-br-sm bg-fill px-3 py-2 text-ink">{l.text}</div>
                </motion.div>
              )
            if (l.kind === 'note')
              return (
                <motion.div key={`${index}-${i}`} initial={enter} animate={{ opacity: 1, y: 0 }} className="py-1 text-center text-[11.5px] text-faint italic">
                  {l.text}
                </motion.div>
              )
            const m = mate(l.mate)
            if (l.kind === 'say')
              return (
                <motion.div key={`${index}-${i}`} initial={enter} animate={{ opacity: 1, y: 0 }} className="flex items-start gap-2">
                  <span className="mt-1 size-2.5 shrink-0 rounded-full" style={{ background: m.tint }} />
                  <div className="max-w-[85%]">
                    <div className="text-[11.5px]" style={{ color: m.tint }}>
                      #{m.n} {m.name}
                    </div>
                    <div className="mt-0.5 text-dim">{l.text}</div>
                  </div>
                </motion.div>
              )
            return (
              <motion.div
                key={`${index}-${i}`}
                initial={enter}
                animate={{ opacity: 1, y: 0 }}
                className="ml-4.5 max-w-[90%] rounded-xl border px-3 py-2.5"
                style={{ borderColor: 'color-mix(in srgb, var(--ask) 55%, transparent)', background: 'color-mix(in srgb, var(--ask) 7%, transparent)' }}
              >
                <div className="text-ink">
                  <span style={{ color: m.tint }}>{m.name}</span> {l.title}
                </div>
                <div className="mt-1 truncate text-[12px] text-faint">{l.detail}</div>
                <div className="mt-2.5 flex gap-2 text-[12px]">
                  <span className={`rounded-md bg-fill px-2.5 py-1 ${l.allowed ? 'opacity-40' : 'text-dim'}`}>{t('Deny')}</span>
                  <motion.span
                    animate={l.allowed && !reduced ? { scale: [1, 0.92, 1] } : undefined}
                    transition={{ duration: 0.25 }}
                    className={`rounded-md px-2.5 py-1 ${l.allowed ? 'bg-[var(--tint-2)] text-[var(--solid)]' : 'bg-cta text-cta-text'}`}
                  >
                    {l.allowed ? t('Allowed') : t('Allow')} <span className="opacity-60">⌘⏎</span>
                  </motion.span>
                </div>
              </motion.div>
            )
          })}
        </AnimatePresence>
      </div>

      {/* The input bar. */}
      <div className="border-t border-line px-4 py-3">
        <div className="flex items-center gap-2 rounded-xl border border-line bg-fill/40 px-3 py-2">
          <span className={state.draft ? 'text-ink' : 'text-faint'}>{state.draft || t('Talk to a mate, @all, or ⌘1–9…')}</span>
          {phase === 'playing' && <span className="-ml-1.5 h-4 w-[2px] animate-pulse bg-[var(--tint-1)]" aria-hidden />}
        </div>
      </div>
    </div>
  )
}

/** The first post's replay: hand it off, the @all huddle, the ask. */
export function CrewReplay() {
  const mates: Mate[] = [
    { n: 1, name: 'research', tint: 'var(--tint-5)' },
    { n: 2, name: 'code', tint: 'var(--tint-1)' },
    { n: 3, name: 'review', tint: 'var(--tint-4)' },
  ]
  const scenes: Scene[] = [
    {
      title: t('hand it off'),
      mates,
      steps: [
        { kind: 'type', text: t('@code the date picker test is flaky, fix it') },
        { kind: 'status', mate: 2, status: 'running' },
        { kind: 'say', mate: 2, text: t('On it. Running it 50 times to catch it in the act.') },
        { kind: 'type', text: t('@research what changed in the Stripe API this month?') },
        { kind: 'status', mate: 1, status: 'running' },
        { kind: 'say', mate: 1, text: t('Reading the changelog. Summary in a bit.') },
        { kind: 'note', text: t('you go for lunch') },
        { kind: 'pause', ms: 600 },
        { kind: 'status', mate: 2, status: 'waiting' },
        { kind: 'say', mate: 2, text: t('Found it: the test used the real clock. Pinned it, and all 212 tests pass.') },
        { kind: 'status', mate: 1, status: 'waiting' },
        { kind: 'say', mate: 1, text: t('Two breaking changes. Notes are in stripe.md.') },
      ],
    },
    {
      title: t('the @all huddle'),
      mates,
      steps: [
        { kind: 'type', text: t('@all how is everyone doing?') },
        { kind: 'status', mate: 1, status: 'running' },
        { kind: 'status', mate: 2, status: 'running' },
        { kind: 'status', mate: 3, status: 'running' },
        { kind: 'status', mate: 1, status: 'waiting' },
        { kind: 'say', mate: 1, text: t('Done with Stripe. Want me to draft the migration?') },
        { kind: 'status', mate: 3, status: 'waiting' },
        { kind: 'say', mate: 3, text: t('Reviewing the clock fix. One nit so far.') },
        { kind: 'status', mate: 2, status: 'waiting' },
        { kind: 'say', mate: 2, text: t('Waiting on review, then I push.') },
      ],
    },
    {
      title: t('the ask'),
      mates,
      steps: [
        { kind: 'status', mate: 2, status: 'ask' },
        { kind: 'ask', mate: 2, title: t('wants to push'), detail: 'git push origin fix/date-picker-clock' },
        { kind: 'note', text: t('pushing leaves your Mac, so it waits for you') },
        { kind: 'allow' },
        { kind: 'status', mate: 2, status: 'running' },
        { kind: 'say', mate: 2, text: t('Pushed. CI is running; I’ll tell you when it’s green.') },
        { kind: 'pause', ms: 900 },
        { kind: 'status', mate: 2, status: 'waiting' },
        { kind: 'say', mate: 2, text: t('Green. Talk to you later.') },
      ],
    },
  ]
  return <Replay label={t('a crew at work')} scenes={scenes} />
}
